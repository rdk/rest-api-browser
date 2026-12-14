// A minimal headless Edge/Chrome driver over the DevTools protocol (no npm packages), for the browser checks.
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');

const BROWSERS = [
    process.env.RAB_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const EXTRA_ARGS = (process.env.RAB_BROWSER_ARGS || '').split(/\s+/).filter(Boolean);
const HEADED = /^(1|true|yes)$/i.test(process.env.RAB_HEADED || '');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PORT_WAIT_MS = 60000; // a CI runner's first browser start has taken close to 20 s

/**
 * Ends the browser and waits for it: asks it to end, kills it if it still runs after askMs, and stops waiting for it
 * killMs later. On Linux a browser that hangs while it shuts down ignores the first SIGTERM, and a child process that
 * never ends keeps Node running for good.
 */
async function stop(proc, askMs = 5000, killMs = 2000) {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    const exited = new Promise(r => proc.once('exit', r));
    const within = ms => new Promise(r => {
        const timer = setTimeout(() => r(false), ms);
        exited.then(() => { clearTimeout(timer); r(true); });
    });
    proc.kill();
    if (await within(askMs)) return;
    proc.kill('SIGKILL');
    if (!await within(killMs)) proc.unref();
}

/**
 * Whether a paused request gets the Basic credential: a page, XHR or fetch request to the instance's own origin only
 * (static web resources are public; Basic auth on all of them makes some decorators drop the session), never one to
 * another host such as a CDN or an identity provider.
 */
function sendsCredential(url, resourceType, origin) {
    if (!origin || !['Document', 'XHR', 'Fetch'].includes(resourceType)) return false;
    try {
        return new URL(url).origin === new URL(origin).origin;
    } catch (e) {
        return false;
    }
}

/**
 * Starts a headless (or headed when RAB_HEADED=1) browser that sends Basic credentials with the pages and the
 * XHR/fetch requests of origin (the instance's base URL); see sendsCredential.
 */
async function launch({ user, password, origin, width = 1500, height = 1000 }) {
    const exe = BROWSERS.find(p => fs.existsSync(p));
    if (!exe) throw new Error('no Edge or Chrome found (set RAB_BROWSER)');
    const port = 9400 + Math.floor(Math.random() * 500);
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rab-cdp-'));
    const spawnArgs = [
        ...(HEADED ? [] : ['--headless=new', '--disable-gpu']),
        '--no-first-run', '--user-data-dir=' + profile, '--remote-debugging-port=' + port,
        `--window-size=${width},${height}`, ...EXTRA_ARGS, 'about:blank',
    ];
    const proc = spawn(exe, spawnArgs, { stdio: 'ignore' });
    let target;
    for (const end = Date.now() + PORT_WAIT_MS; !target && Date.now() < end;) {
        try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch (e) { /* starting */ }
        if (!target) await sleep(250);
    }
    if (!target) {
        await stop(proc);
        try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* best effort */ }
        throw new Error(`the browser did not open its DevTools port within ${PORT_WAIT_MS / 1000} s`);
    }
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    try {
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    } catch (err) {
        await stop(proc);
        try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* best effort */ }
        throw err;
    }
    let id = 0;
    const pending = {};
    const rejectAllPending = err => {
        for (const k of Object.keys(pending)) {
            clearTimeout(pending[k].timer);
            pending[k].rej(err);
            delete pending[k];
        }
    };
    ws.onclose = () => rejectAllPending(new Error('DevTools WebSocket closed'));
    ws.onerror = () => rejectAllPending(new Error('DevTools WebSocket error'));
    // pageLoads: the navigations' own documents (a request whose id is its loader's), to tell when a page arrived cut off;
    // retried: the failedRequests entries of pages that open() loaded again
    const b = { exceptions: [], failedRequests: [], requests: {}, pageLoads: {}, pageFailures: [], retried: [] };
    const auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
    ws.onmessage = m => {
        const d = JSON.parse(m.data);
        if (d.id && pending[d.id]) {
            clearTimeout(pending[d.id].timer);
            pending[d.id].res(d);
            delete pending[d.id];
            return;
        }
        if (d.method === 'Runtime.exceptionThrown') {
            const ex = d.params.exceptionDetails;
            b.exceptions.push(((ex.exception && ex.exception.description) || ex.text || '').split('\n')[0] + ' @ ' + (ex.url || ''));
        } else if (d.method === 'Fetch.requestPaused') {
            const p = d.params;
            const headers = Object.entries(p.request.headers).map(([name, value]) => ({ name, value }));
            if (sendsCredential(p.request.url, p.resourceType, origin)) headers.push({ name: 'Authorization', value: auth });
            ws.send(JSON.stringify({ id: ++id, method: 'Fetch.continueRequest', params: { requestId: p.requestId, headers } }));
        } else if (d.method === 'Network.requestWillBeSent') {
            b.requests[d.params.requestId] = d.params.request.url;
            if (d.params.type === 'Document' && d.params.requestId === d.params.loaderId) b.pageLoads[d.params.requestId] = true;
        } else if (d.method === 'Network.responseReceived') {
            const r = d.params.response;
            if (r.status >= 400) b.failedRequests.push(r.status + ' ' + r.url);
        } else if (d.method === 'Network.loadingFailed' && !d.params.canceled) {
            const entry = d.params.errorText + ' ' + (b.requests[d.params.requestId] || '');
            b.failedRequests.push(entry);
            if (b.pageLoads[d.params.requestId]) b.pageFailures.push(entry);
        }
    };
    b.send = (method, params = {}, timeoutMs = 30000) => new Promise((res, rej) => {
        const i = ++id;
        const timer = setTimeout(() => {
            if (pending[i]) {
                delete pending[i];
                rej(new Error(`CDP timeout waiting for ${method}`));
            }
        }, timeoutMs);
        pending[i] = { res, rej, timer };
        try {
            ws.send(JSON.stringify({ id: i, method, params }));
        } catch (err) {
            clearTimeout(timer);
            delete pending[i];
            rej(err);
        }
    });
    b.evaluate = async expr => {
        const r = await b.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
        if (r.result && r.result.exceptionDetails) {
            const d = r.result.exceptionDetails;
            const msg = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'evaluate failed';
            throw new Error('CDP evaluate failed: ' + msg);
        }
        return r.result && r.result.result ? r.result.result.value : undefined;
    };
    b.evalFn = (fn, ...args) => b.evaluate('(' + fn.toString() + ')(' + args.map(a => JSON.stringify(a)).join(',') + ')');
    b.waitFor = async (expr, ms = 30000) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
            try {
                if (await b.evaluate(expr)) return true;
            } catch (e) { /* retry transient DOM/mount errors while polling */ }
            await sleep(200);
        }
        return false;
    };
    b.shot = async file => {
        const r = await b.send('Page.captureScreenshot', { format: 'png' });
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
    };
    b.navigate = url => b.send('Page.navigate', { url });
    /**
     * Navigates to url and waits up to ms for the page expression ready. A page that arrives cut off or not at all
     * (net::ERR_INCOMPLETE_CHUNKED_ENCODING, ERR_HTTP2_PROTOCOL_ERROR: seen from a reverse proxy, never from the plugin,
     * which renders its page whole before writing it) is loaded once more, with a WARN line, and its failed request is
     * kept in b.retried so a check of failed requests can leave it out. Returns whether the page got ready.
     */
    b.open = async (url, ready, ms = 60000, retries = 1) => {
        for (let attempt = 0; ; attempt++) {
            const before = b.pageFailures.length;
            const nav = await b.navigate(url);
            const navError = nav && nav.result && nav.result.errorText;
            const end = Date.now() + ms;
            let failedAt = navError ? Date.now() : 0;
            while (Date.now() < end) {
                try {
                    if (await b.evaluate(ready)) return true;
                } catch (e) { /* retry transient DOM/mount errors while polling */ }
                if (!failedAt && b.pageFailures.length > before) failedAt = Date.now();
                if (failedAt && Date.now() - failedAt > 2000) break; // a cut-off page may still render: give it 2 s
                await sleep(200);
            }
            if (!failedAt || attempt >= retries) return false;
            const failures = b.pageFailures.slice(before);
            b.retried.push(...failures);
            console.log('WARN the page arrived cut off (' + (navError || failures.map(f => f.split(' ')[0]).join(', ')) + '), loading it again: ' + url);
        }
    };
    b.close = async () => {
        try { ws.close(); } catch (e) { /* closed */ }
        await stop(proc);
        await sleep(500);
        try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* the browser may still hold it */ }
    };
    await b.send('Runtime.enable'); await b.send('Page.enable'); await b.send('Network.enable');
    await b.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    return b;
}

/** Collects PASS/FAIL lines like smoke.py; finish() prints the summary and returns the exit code. */
function checker() {
    const results = [];
    return {
        check(name, ok, detail) {
            results.push([name, !!ok]);
            console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + String(JSON.stringify(detail)).slice(0, 400)));
            return !!ok;
        },
        finish() {
            const failed = results.filter(r => !r[1]).length;
            console.log(`${results.length} checks, ${results.length - failed} passed, ${failed} failed`);
            return failed ? 1 : 0;
        },
    };
}

module.exports = { launch, stop, checker, sleep, sendsCredential };
