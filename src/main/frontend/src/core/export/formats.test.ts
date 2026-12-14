import { describe, expect, it } from 'vitest';
import { runResult } from '../../testfixtures';
import { REQUEST_ID_HEADER, type RunResult } from '../responsetext';
import { shellQuote } from '../../lib/text';
import { absoluteUrl, exchangeOf, fence, psQuote, TEXT_CAP, type ExportOptions } from './exchange';
import { buildExport, EXPORT_FORMATS, httpieItem, previewOf, type ExportFormatId } from './formats';

const options: ExportOptions = { credentials: false, origin: 'https://example.test', baseUrl: '/jira' };
const text = async (id: ExportFormatId, r: RunResult, o: ExportOptions = options) => (await buildExport(id, r, o)).parts.join('');

const post = runResult({
  method: 'POST',
  url: '/jira/rest/api/2/issue?notify=false&token=s3cret',
  requestHeaders: [['Content-Type', 'application/json'], ['Authorization', 'Bearer abc'], [REQUEST_ID_HEADER, 'f'.repeat(32)]],
  headers: [['Content-Type', 'application/json'], ['Set-Cookie', 'JSESSIONID=x'], ['X-ANODEID', 'node1'], ['X-AREQUESTID', '1x2x3']],
  requestBodyBytes: 29,
  request: { pathParams: [], bodyKind: 'text', contentType: 'application/json', body: '{"summary":"s","password":"pw"}' },
  startedAt: Date.UTC(2026, 11, 10, 12, 0, 0),
  status: 201,
  statusText: 'Created',
});

describe('export', () => {
  it('lists every format once, in two groups', () => {
    expect(new Set(EXPORT_FORMATS.map((f) => f.id)).size).toBe(EXPORT_FORMATS.length);
    expect(EXPORT_FORMATS.filter((f) => f.group === 'command').map((f) => f.id)).toEqual(['curl', 'httpie', 'powershell', 'python', 'fetch', 'rab']);
  });

  it('leaves credentials and the log tag out unless asked, and says so', () => {
    const ex = exchangeOf(post, options);
    expect(ex.url).toBe('https://example.test/jira/rest/api/2/issue?notify=false');   // dropped, as Copy link does
    expect(ex.requestHeaders.map(([k]) => k)).toEqual(['Content-Type']);
    expect(ex.responseHeaders.map(([k]) => k)).toEqual(['Content-Type', 'X-ANODEID', 'X-AREQUESTID']);
    expect(ex.request.body).not.toContain('"pw"');
    expect(ex.notes.join(' ')).toContain('Credentials were left out');
    expect(ex).toMatchObject({ node: 'node1', requestId: '1x2x3' });

    const all = exchangeOf(post, { ...options, credentials: true });
    expect(all.url).toContain('token=s3cret');
    expect(all.requestHeaders.map(([k]) => k)).toEqual(['Content-Type', 'Authorization']);
    expect(all.request.body).toContain('"pw"');
    expect(all.notes).toEqual([]);
  });

  it('hides a credential path value in the URL and the path parameters, and says so', async () => {
    const pathSecret = runResult({
      url: '/jira/rest/x/s3cret/y',
      request: { pathParams: [['token', 's3cret'], ['id', '7']], bodyKind: 'none', maskedUrl: '/jira/rest/x/(hidden)/y' },
    });
    const ex = exchangeOf(pathSecret, options);
    expect(ex.url).toBe('https://example.test/jira/rest/x/(hidden)/y');
    expect(ex.request.pathParams).toEqual([['token', '(hidden)'], ['id', '7']]);
    expect(ex.notes.join(' ')).toContain('Credentials were left out');
    const bundle = await text('json', pathSecret);
    expect(bundle).not.toContain('s3cret');
    expect(JSON.parse(bundle).request.maskedUrl).toBeUndefined();
    const kept = exchangeOf(pathSecret, { ...options, credentials: true });
    expect(kept.url).toBe('https://example.test/jira/rest/x/s3cret/y');
    expect(kept.request.pathParams[0]).toEqual(['token', 's3cret']);
  });

  it('writes HAR 1.2 with the request, the answer and its body', async () => {
    const har = JSON.parse(await text('har', post));
    const e = har.log.entries[0];
    expect(har.log.version).toBe('1.2');
    expect(e.startedDateTime).toBe('2026-12-10T12:00:00.000Z');
    expect(e.request.queryString).toEqual([{ name: 'notify', value: 'false' }]);
    expect(e.request.postData.mimeType).toBe('application/json');
    expect(e.response.status).toBe(201);
    expect(e.response.content.text).toBe(post.text);
    expect(e.comment).toContain('Credentials were left out');
  });

  it('writes the HTTP message, Markdown and the JSON bundle', async () => {
    const http = await text('http', post);
    expect(http).toContain('POST /jira/rest/api/2/issue?notify=false HTTP/1.1\nHost: example.test\nContent-Type: application/json\n');
    expect(http).toContain('\nHTTP/1.1 201 Created\nContent-Type: application/json\n');
    expect(http.endsWith(post.text + '\n')).toBe(true);

    const md = await text('markdown', post);
    expect(md).toContain('## POST /jira/rest/api/2/issue?notify=false → 201 Created');
    expect(md).toContain('- Node: `node1`');
    expect(md).toContain('### Response body\n\n```json\n' + post.text + '\n```\n');

    const bundle = JSON.parse(await text('json', post));
    expect(bundle.request).toMatchObject({ method: 'POST', bodyKind: 'text', query: [['notify', 'false']] });
    expect(bundle.response).toMatchObject({ status: 201, body: post.text });
    expect(bundle.requestId).toBe('1x2x3');
  });

  it('writes the request as commands with a token from the environment', async () => {
    const get = runResult({ url: '/jira/rest/api/2/myself' });
    expect(await text('curl', get)).toContain('"Authorization: Bearer $PAT"');
    expect(await text('httpie', get)).toContain("http --ignore-stdin -A bearer -a \"$PAT\" GET 'https://example.test/jira/rest/api/2/myself'");
    expect(await text('powershell', get)).toContain('\'Authorization\' = "Bearer $env:PAT"');
    expect(await text('python', get)).toContain('"Authorization": "Bearer " + os.environ["PAT"],');
    const js = await text('fetch', get);
    expect(js).toContain('await fetch("/jira/rest/api/2/myself", {');
    expect(js).toContain('credentials: "same-origin"');
    expect(await text('rab', get)).toContain("python rab.py --url 'https://example.test/jira' context --url '/jira/rest/api/2/myself' --method GET");

    const withAuth = await text('python', post, { ...options, credentials: true });
    expect(withAuth).toContain('"Authorization": "Bearer abc",');
    expect(withAuth).not.toContain('os.environ["PAT"]');
    expect(withAuth).toContain('data="{\\"summary\\":\\"s\\",\\"password\\":\\"pw\\"}".encode("utf-8"),');
  });

  it('writes form and multipart requests, never with file contents', async () => {
    const form = runResult({
      method: 'POST',
      requestHeaders: [['Content-Type', 'application/x-www-form-urlencoded']],
      request: { pathParams: [], bodyKind: 'form', body: 'a=1+2&b=%E2%82%AC&bad=%E2' },
    });
    // a form body goes as sent, with its Content-Type
    expect(await text('httpie', form)).toContain("--raw 'a=1+2&b=%E2%82%AC&bad=%E2' POST 'https://example.test/jira/rest/api/2/issue/ABC-1' "
      + "'Content-Type:application/x-www-form-urlencoded'");
    const multi = runResult({
      method: 'POST',
      request: { pathParams: [], bodyKind: 'multipart', parts: [{ name: 'file', fileName: 'a.png', type: 'image/png', size: 10 }, { name: 'n', value: 'x' }] },
    });
    expect(await text('http', multi)).toContain('# part file: file a.png, image/png, 10 B (contents not kept)\n# part n: x');
    expect(await text('python', multi)).toContain('files={"file": open("a.png", "rb")},');
    expect(await text('curl', multi)).toContain('-F');
  });

  it('escapes HTTPie\'s item syntax, sends an empty header as "Name;", and quotes an odd method for rab.py', async () => {
    expect(httpieItem('X-Empty', ':', '')).toBe('X-Empty;');
    expect(httpieItem('a', '=', '=x')).toBe('a=\\=x');
    expect(httpieItem('x:y@z', '=', 'p;q\\r')).toBe('x\\:y\\@z=p\\;q\\\\r');
    expect(httpieItem('Accept', ':', 'application/json')).toBe('Accept:application/json');
    const multi = runResult({
      method: 'POST',
      requestHeaders: [['X-Empty', ''], ['Content-Type', 'multipart/form-data']],
      request: { pathParams: [], bodyKind: 'multipart', parts: [{ name: 'q', value: '=1' }, { name: 'f', fileName: 'my@file.txt' }] },
    });
    const cmd = await text('httpie', multi);
    expect(cmd).toContain("'X-Empty;'");
    expect(cmd).not.toContain('Content-Type');
    expect(cmd).toContain("'q=\\=1' 'f@my\\@file.txt'");
    expect(await text('rab', runResult({ method: 'GET; rm -rf x' }))).toContain("--method 'GET; rm -rf x'");
  });

  it('hides secret multipart fields unless credentials are asked for, as the Request tab does', async () => {
    const multi = runResult({
      method: 'POST',
      request: { pathParams: [], bodyKind: 'multipart', parts: [{ name: 'password', value: 'hunter2' }, { name: 'n', value: 'x' }, { name: 'token', fileName: 't.txt' }] },
    });
    const ex = exchangeOf(multi, options);
    expect(ex.request.parts).toEqual([{ name: 'password', value: '(hidden)' }, { name: 'n', value: 'x' }, { name: 'token', fileName: 't.txt' }]);
    expect(ex.notes.join(' ')).toContain('Credentials were left out');
    for (const id of ['har', 'curl', 'powershell'] as const) expect(await text(id, multi)).not.toContain('hunter2');
    expect(await text('har', multi, { ...options, credentials: true })).toContain('hunter2');
  });

  it('hides secret members of a JSON or form answer unless credentials are asked for', async () => {
    const created = runResult({
      method: 'POST', contentType: 'application/json', status: 201,
      text: '{"name":"ci","rawToken":"NjQ5ODk5MDc5","createdAt":"2026-12-11"}',
    });
    const ex = exchangeOf(created, options);
    expect(ex.responseText).toBe('{"name":"ci","rawToken":"(hidden)","createdAt":"2026-12-11"}');
    expect(ex.notes.join(' ')).toContain('Credentials were left out');
    for (const id of ['har', 'http', 'markdown', 'json'] as const) expect(await text(id, created)).not.toContain('NjQ5ODk5MDc5');
    expect(await text('markdown', created, { ...options, credentials: true })).toContain('NjQ5ODk5MDc5');
    const form = runResult({ contentType: 'application/x-www-form-urlencoded', text: 'oauth_token=abc123&name=x' });
    expect(exchangeOf(form, options).responseText).toBe('oauth_token=(hidden)&name=x');
    // other answers go as received, and a JSON answer without secrets is left as it is
    const html = runResult({ contentType: 'text/html', text: '<p>password: x</p>' });
    expect(exchangeOf(html, options).responseText).toBe('<p>password: x</p>');
    const plain = runResult({ contentType: 'application/json', text: '{ "a": 1 }' });
    expect(exchangeOf(plain, options).responseText).toBe('{ "a": 1 }');
    expect(exchangeOf(plain, options).notes.join(' ')).not.toContain('Credentials were left out');
  });

  it('carries a binary body as base64 in HAR and leaves it out of text formats', async () => {
    const png = runResult({ kind: 'binary', text: undefined, contentType: 'image/png', size: 3, blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) });
    const har = JSON.parse(await text('har', png));
    expect(har.log.entries[0].response.content).toMatchObject({ text: 'AQID', encoding: 'base64' });
    const http = await buildExport('http', png, options);
    expect(http.parts.join('')).toContain('# [binary body, 3 B, left out]');
    expect(http.notes.join(' ')).toContain('this format holds text only');
  });

  it('cuts a long body at the cap and says so', async () => {
    const big = runResult({ kind: 'text', text: 'x'.repeat(TEXT_CAP + 10), size: TEXT_CAP + 10 });
    const md = await buildExport('markdown', big, options);
    expect(md.notes.join(' ')).toContain('cut at 1.0 MB');
    expect(md.size).toBeLessThan(TEXT_CAP + 2000);
  });

  it('previews the start of an export', async () => {
    const out = await buildExport('json', post, options);
    const p = previewOf(out);
    expect(p.more).toBe(false);
    expect(p.text).toBe(out.parts.join(''));
    const long = previewOf({ parts: ['line\n'.repeat(1000)], size: 5000, mime: 'text/plain', name: 'x', notes: [] });
    expect(long.more).toBe(true);
    expect(long.text.split('\n').length).toBeLessThanOrEqual(201);
  });

  it('quotes for shells and fences Markdown safely', () => {
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(psQuote("it's")).toBe("'it''s'");
    // PowerShell ends a literal at a typographic quote too: each is doubled, so the text stays one string
    expect(psQuote('don\u2019t \u2018x\u2019 \u201Ay\u201B')).toBe("'don\u2019\u2019t \u2018\u2018x\u2019\u2019 \u201A\u201Ay\u201B\u201B'");
    expect(fence('a ``` b')).toBe('````');
    expect(fence('plain')).toBe('```');
    expect(absoluteUrl('https://x.test/a', 'https://y.test')).toBe('https://x.test/a');
    expect(absoluteUrl('/a', 'https://y.test/')).toBe('https://y.test/a');
  });
});
