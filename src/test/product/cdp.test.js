// Offline test of cdp.js (node --test src/test/product/cdp.test.js): open() loads a page cut off in transit once more,
// against a local server that cuts its chunked answer short as a reverse proxy did in front of a test Jira (Edge or
// Chrome required); stop() ends a browser that does not end when asked.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { launch, stop, sendsCredential } = require('./cdp');

const BROWSER = [process.env.RAB_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/microsoft-edge', '/usr/bin/google-chrome',
    '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find(p => fs.existsSync(p));
const READY = '!!document.getElementById("ready")';
const WHOLE = '<!DOCTYPE html><html><body><p>' + 'x'.repeat(4000) + '</p><div id="ready">ready</div></body></html>';

test('open() loads a page again when it arrived cut off, and only once', { skip: !BROWSER && 'no Edge or Chrome', timeout: 180000 }, async t => {
    const hits = {};
    const server = http.createServer((req, res) => {
        const p = new URL(req.url, 'http://x').pathname;
        hits[p] = (hits[p] || 0) + 1;
        const cut = p === '/always-cut' || (p === '/cut-once' && hits[p] === 1);
        if (p === '/favicon.ico') { res.writeHead(404).end(); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        if (!cut) { res.end(WHOLE); return; }
        res.write('<!DOCTYPE html><html><body><p>' + 'x'.repeat(4000)); // no terminating chunk: the socket closes instead
        setTimeout(() => res.socket.destroy(), 100);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    // where the time goes, and what the browser saw when a check fails: a CI runner's browser starts far slower than a desktop's
    let b, since = Date.now();
    const took = what => { t.diagnostic(`${what}: ${Date.now() - since} ms`); since = Date.now(); };
    const seen = () => ' ' + JSON.stringify({ hits, pageFailures: b.pageFailures, failedRequests: b.failedRequests, exceptions: b.exceptions });
    try {
        b = await launch({ user: 'u', password: 'p' });
        took('browser started');
        assert.strictEqual(await b.open(base + '/whole', READY, 30000), true, 'a whole page gets ready' + seen());
        took('whole page');
        assert.deepStrictEqual(b.retried, [], 'a whole page is not loaded again');

        assert.strictEqual(await b.open(base + '/cut-once', READY, 30000), true, 'cut off once, then whole: ready' + seen());
        took('cut off once');
        assert.strictEqual(hits['/cut-once'], 2, 'loaded twice');
        assert.strictEqual(b.retried.length, 1, JSON.stringify(b.retried));
        assert.match(b.retried[0], /ERR_INCOMPLETE_CHUNKED_ENCODING .*\/cut-once$/);
        assert.ok(b.failedRequests.includes(b.retried[0]), 'the cut-off load stays among the failed requests');

        assert.strictEqual(await b.open(base + '/always-cut', READY, 30000), false, 'cut off every time: not ready' + seen());
        took('cut off every time');
        assert.strictEqual(hits['/always-cut'], 2, 'loaded once more, not again and again');
    } finally {
        // the server is closed even when the browser did not start: a listening server keeps the test running for good
        if (b) await b.close();
        server.closeAllConnections();
        server.close();
    }
});

test('the Basic credential goes to the instance\'s own pages and calls only', () => {
    const origin = 'http://localhost:2992/jira';
    assert.strictEqual(sendsCredential('http://localhost:2992/jira/rest/api/2/myself', 'XHR', origin), true);
    assert.strictEqual(sendsCredential('http://localhost:2992/jira/plugins/servlet/restbrowser', 'Document', origin), true);
    assert.strictEqual(sendsCredential('http://localhost:2992/jira/s/x/batch.js', 'Script', origin), false, 'static resources are public');
    assert.strictEqual(sendsCredential('https://idp.example.invalid/login', 'Document', origin), false, 'another host');
    assert.strictEqual(sendsCredential('http://localhost:1992/x', 'Fetch', origin), false, 'another port');
    assert.strictEqual(sendsCredential('https://localhost:2992/jira/x', 'Fetch', origin), false, 'another scheme');
    assert.strictEqual(sendsCredential('http://localhost:2992/jira/x', 'Fetch', undefined), false, 'no origin, no credential');
});

test('stop() kills a browser that does not end when asked, and never waits for it for good', async () => {
    // a process that ends 10 ms after one of the signals in endsOn
    const fake = endsOn => {
        const p = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, signals: [], unrefd: false });
        p.kill = (sig = 'SIGTERM') => {
            p.signals.push(sig);
            if (endsOn.includes(sig)) setTimeout(() => { p.signalCode = sig; p.emit('exit', null, sig); }, 10);
        };
        p.unref = () => { p.unrefd = true; };
        return p;
    };
    const ends = fake(['SIGTERM']);
    await stop(ends, 200, 200);
    assert.deepStrictEqual([ends.signals, ends.unrefd], [['SIGTERM'], false], 'asked once');
    const hangs = fake(['SIGKILL']);
    await stop(hangs, 200, 200);
    assert.deepStrictEqual([hangs.signals, hangs.unrefd], [['SIGTERM', 'SIGKILL'], false], 'killed when it does not end');
    const stuck = fake([]);
    await stop(stuck, 200, 200);
    assert.deepStrictEqual([stuck.signals, stuck.unrefd], [['SIGTERM', 'SIGKILL'], true], 'no longer keeps Node running');
    const ended = fake(['SIGTERM']);
    ended.exitCode = 0;
    await stop(ended);
    assert.deepStrictEqual(ended.signals, [], 'an ended browser is left alone');
});
