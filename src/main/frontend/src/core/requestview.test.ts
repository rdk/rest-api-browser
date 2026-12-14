import { describe, expect, it } from 'vitest';
import { runResult } from '../testfixtures';
import { cleanRequestUrl, HIDDEN, hasHidden, hideUrlSecrets, requestSections, requestText, shownUrl, snapshotOf, type RequestSection } from './requestview';
import { REQUEST_BODY_CAP } from './responsetext';

type Of<K> = K extends 'line' | 'body' ? Extract<RequestSection, { id: K }> : Extract<RequestSection, { rows: unknown }>;
const section = <K extends RequestSection['id']>(sections: RequestSection[], id: K) =>
  sections.find((s) => s.id === id) as Of<K> | undefined;

describe('requestview', () => {
  it('keeps a snapshot of the body: text up to the cap, a form, multipart parts without file contents', () => {
    expect(snapshotOf({ method: 'GET', url: '/x', headers: {} }, [['key', 'ABC-1']])).toEqual({ pathParams: [['key', 'ABC-1']], bodyKind: 'none' });
    const json = snapshotOf({ method: 'POST', url: '/x', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' });
    expect(json).toMatchObject({ bodyKind: 'text', body: '{"a":1}', contentType: 'application/json' });
    const big = snapshotOf({ method: 'POST', url: '/x', headers: {}, body: 'x'.repeat(REQUEST_BODY_CAP + 1) });
    expect(big.body).toHaveLength(REQUEST_BODY_CAP);
    expect(big.bodyTruncated).toBe(true);
    const form = snapshotOf({ method: 'POST', url: '/x', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1&b=2' });
    expect(form.bodyKind).toBe('form');
    const fd = new FormData();
    fd.append('comment', 'hi');
    fd.append('file', new Blob(['12345'], { type: 'text/plain' }), 'a.txt');
    const multi = snapshotOf({ method: 'POST', url: '/x', headers: {}, body: fd });
    expect(multi).toMatchObject({ bodyKind: 'multipart', contentType: 'multipart/form-data' });
    expect(multi.parts).toEqual([{ name: 'comment', value: 'hi' }, { name: 'file', fileName: 'a.txt', type: 'text/plain', size: 5 }]);
  });

  it('hides credential parameters in a URL, query and matrix, keeping their names', () => {
    expect(hideUrlSecrets('/rest/x;jsessionid=abc/y?token=t1&q=a%20b&api_key=#frag'))
      .toBe(`/rest/x;jsessionid=${encodeURIComponent(HIDDEN)}/y?token=${encodeURIComponent(HIDDEN)}&q=a%20b&api_key=#frag`);
  });

  it('hides a credential path value in the URL from the URL built with it masked, unless revealed', () => {
    const r = runResult({
      url: '/jira/rest/x/s3cret/y?q=1&token=t',
      request: { pathParams: [['token', 's3cret']], bodyKind: 'none', maskedUrl: '/jira/rest/x/(hidden)/y?q=1&token=t' },
    });
    expect(shownUrl(r)).toBe('/jira/rest/x/(hidden)/y?q=1&token=(hidden)');
    expect(shownUrl(r, true)).toBe(r.url);
    expect(cleanRequestUrl(r, true)).toEqual({ url: '/jira/rest/x/(hidden)/y?q=1', redacted: true });
    expect(section(requestSections(r), 'line')?.url).toBe('/jira/rest/x/(hidden)/y?q=1&token=(hidden)');
    expect(requestText(r, '')).not.toContain('s3cret');
    // a snapshot keeps the masked URL only when it differs
    expect(snapshotOf({ method: 'GET', url: '/x', headers: {} }, [], '/x').maskedUrl).toBeUndefined();
    expect(snapshotOf({ method: 'GET', url: '/x/a', headers: {} }, [['token', 'a']], '/x/(hidden)').maskedUrl).toBe('/x/(hidden)');
  });

  it('shows a GET with path and query parameters, and the app\'s headers with secrets hidden', () => {
    const r = runResult({
      url: '/jira/rest/api/2/search?jql=project%20%3D%20ABC&os_authType=basic&token=s3cret',
      requestHeaders: [['Accept', 'application/json'], ['Authorization', 'Bearer abc']],
      request: { pathParams: [['key', 'ABC-1']], bodyKind: 'none' },
    });
    const sections = requestSections(r);
    expect(sections.map((s) => s.id)).toEqual(['line', 'path', 'query', 'headers']);
    expect(section(sections, 'line')?.url).toContain('token=' + encodeURIComponent(HIDDEN));
    expect(section(sections, 'query')?.rows).toEqual([
      { name: 'jql', value: 'project = ABC' }, { name: 'os_authType', value: 'basic' }, { name: 'token', value: HIDDEN, hidden: true },
    ]);
    expect(section(sections, 'headers')?.rows[1]).toEqual({ name: 'Authorization', value: HIDDEN, hidden: true });
    expect(hasHidden(sections)).toBe(true);
    const shown = requestSections(r, true);
    expect(section(shown, 'headers')?.rows[1].value).toBe('Bearer abc');
    expect(section(shown, 'line')?.url).toBe(r.url);
  });

  it('shows a form, multipart parts and a JSON body with secret members hidden', () => {
    const form = requestSections(runResult({ method: 'POST', request: { pathParams: [], bodyKind: 'form', body: 'user=me&password=pw+1' } }));
    expect(section(form, 'form')?.rows).toEqual([{ name: 'user', value: 'me' }, { name: 'password', value: HIDDEN, hidden: true }]);

    const multi = requestSections(runResult({
      method: 'POST',
      request: { pathParams: [], bodyKind: 'multipart', parts: [{ name: 'file', fileName: 'a.png', type: 'image/png', size: 2048 }, { name: 'note', value: 'x' }] },
    }));
    expect(section(multi, 'parts')?.rows).toEqual([{ name: 'file', value: 'a.png', note: 'image/png, 2.0 KB' }, { name: 'note', value: 'x' }]);

    const json = requestSections(runResult({
      method: 'POST',
      request: { pathParams: [], bodyKind: 'text', contentType: 'application/json', body: '{"name":"n","password":"pw"}' },
    }));
    const body = section(json, 'body');
    expect(body?.text).not.toContain('"pw"');
    expect(body?.note).toBe('Secret values are hidden.');
    const secret = runResult({ request: { pathParams: [], bodyKind: 'text', contentType: 'application/json', body: '{"password":"pw"}' } });
    expect(section(requestSections(secret, true), 'body')?.text).toBe('{"password":"pw"}');
  });

  it('writes the request as HTTP text: line, headers, the browser\'s headers, body, then parameters', () => {
    const r = runResult({
      method: 'POST',
      url: '/jira/rest/api/2/issue?notify=false',
      requestHeaders: [['Content-Type', 'application/json']],
      request: { pathParams: [['id', '7']], bodyKind: 'text', contentType: 'application/json', body: '{"a":1}' },
    });
    expect(requestText(r, 'host: example\n')).toBe(
      'POST /jira/rest/api/2/issue?notify=false\nContent-Type: application/json\nhost: example\n\n{"a":1}\n'
      + '\n# Path parameters\n#   id = 7\n# Query parameters\n#   notify = false\n');
  });
});
