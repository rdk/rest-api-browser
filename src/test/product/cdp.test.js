// Offline test of cdp.js's open(): a page cut off in transit is loaded once more (node --test src/test/product/cdp.test.js).
// A local server cuts its chunked answer short, as a reverse proxy did in front of a test Jira; Edge or Chrome required.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const { launch } = require('./cdp');

const BROWSER = [process.env.RAB_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/microsoft-edge', '/usr/bin/google-chrome',
    '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find(p => fs.existsSync(p));
const READY = '!!document.getElementById("ready")';
const WHOLE = '<!DOCTYPE html><html><body><p>' + 'x'.repeat(4000) + '</p><div id="ready">ready</div></body></html>';

test('open() loads a page again when it arrived cut off, and only once', { skip: !BROWSER && 'no Edge or Chrome' }, async () => {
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
    const b = await launch({ user: 'u', password: 'p' });
    try {
        assert.strictEqual(await b.open(base + '/whole', READY, 10000), true, 'a whole page gets ready');
        assert.deepStrictEqual(b.retried, [], 'a whole page is not loaded again');

        assert.strictEqual(await b.open(base + '/cut-once', READY, 10000), true, 'cut off once, then whole: ready');
        assert.strictEqual(hits['/cut-once'], 2, 'loaded twice');
        assert.strictEqual(b.retried.length, 1, JSON.stringify(b.retried));
        assert.match(b.retried[0], /ERR_INCOMPLETE_CHUNKED_ENCODING .*\/cut-once$/);
        assert.ok(b.failedRequests.includes(b.retried[0]), 'the cut-off load stays among the failed requests');

        assert.strictEqual(await b.open(base + '/always-cut', READY, 10000), false, 'cut off every time: not ready');
        assert.strictEqual(hits['/always-cut'], 2, 'loaded once more, not again and again');
    } finally {
        await b.close();
        server.close();
    }
});
