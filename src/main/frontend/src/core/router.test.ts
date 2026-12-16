import { describe, expect, it } from 'vitest';
import { emptyDraft } from './operationform';
import { op, module } from '../testfixtures';
import {
  buildOperationShareUrl, buildScalpelTraceUrl, buildSourceShareUrl, formatState, parseState, withoutCredentials,
} from './router';

describe('router', () => {
  it('parses op, path, q (repeated, ordered) and h', () => {
    const s = parseState('?op=jira%3AGET%3Aissue%2F%7B%7D&path.issueIdOrKey=A-1&q.expand=a&q.expand=b&q.fields=x%20y&h.X-A=1');
    expect(s).toEqual({
      op: 'jira:GET:issue/{}',
      path: { issueIdOrKey: 'A-1' },
      q: { expand: ['a', 'b'], fields: ['x y'] },
      h: { 'X-A': '1' },
    });
  });

  it('round-trips awkward characters', () => {
    const state = { op: 'm:POST:a/{}#json', path: { 'a.b': 'x&y=z/ü' }, q: { e: ['1', '', '2'] }, h: { 'X-A': '%' } };
    expect(parseState(formatState(state))).toEqual(state);
  });

  it('formats empty state as an empty string and keeps repeated order', () => {
    expect(formatState({ path: {}, q: {}, h: {} })).toBe('');
    expect(formatState({ op: 'k', path: {}, q: { e: ['b', 'a'] }, h: {} })).toBe('?op=k&q.e=b&q.e=a');
  });

  it('ignores unknown keys and tolerates no leading ?', () => {
    expect(parseState('foo=1&op=k')).toEqual({ op: 'k', path: {}, q: {}, h: {} });
    expect(parseState('')).toEqual({ path: {}, q: {}, h: {} });
  });

  it('takes parameter names that Object.prototype also has', () => {
    const s = parseState('?q.toString=x&q.constructor=1&q.__proto__=y&path.hasOwnProperty=p&h.__proto__=h&q.toString=z');
    expect(Object.entries(s.q)).toEqual([['toString', ['x', 'z']], ['constructor', ['1']], ['__proto__', ['y']]]);
    expect(Object.entries(s.path)).toEqual([['hasOwnProperty', 'p']]);
    expect(Object.entries(s.h)).toEqual([['__proto__', 'h']]);
    expect(parseState(formatState(s))).toEqual(s);
  });

  it('parses and formats form.* parameters safely, including Object.prototype names', () => {
    const s = parseState('?op=m%3APOST%3Ax&form.a=1&form.a=2&form.__proto__=p&form.toString=t');
    expect(Object.entries(s.form!)).toEqual([['a', ['1', '2']], ['__proto__', ['p']], ['toString', ['t']]]);
    expect(parseState(formatState(s))).toEqual(s);
  });

  it('parses decompiler class/method/line/bundle deep links and supportedOnly flag', () => {
    const s = parseState('?class=com.example.Ctrl&method=handle&line=42&fromBundle=19&supportedOnly=1');
    expect(s).toEqual({
      path: {},
      q: {},
      h: {},
      className: 'com.example.Ctrl',
      method: 'handle',
      line: 42,
      fromBundle: 19,
      supportedOnly: true,
    });
    expect(parseState(formatState(s))).toEqual(s);
    expect(parseState('?line=-1&fromBundle=nope&supportedOnly=maybe')).toEqual({ path: {}, q: {}, h: {} });
  });

  it('leaves the credentials out of a state for the address bar, by the names Copy link leaves out', () => {
    const state = parseState('?op=k&path.token=tok123&path.id=7&q.password=pw&q.expand=a&q.expand=b&h.Authorization=Basic+x&h.X-Trace=1'
      + '&form.clientSecret=s&form.title=t&class=com.example.A&line=3&supportedOnly=1');
    expect(formatState(withoutCredentials(state)))
      .toBe('?op=k&class=com.example.A&line=3&supportedOnly=1&path.id=7&q.expand=a&q.expand=b&h.X-Trace=1&form.title=t');
    // the state given is not changed: the form is filled from it
    expect(state.path.token).toBe('tok123');
    expect(state.q.password).toEqual(['pw']);
    // names Object.prototype has are names like any other, and a state without form values gets none
    const plain = withoutCredentials(parseState('?op=k&path.constructor=c&q.__proto__=p'));
    expect(formatState(plain)).toBe('?op=k&path.constructor=c&q.__proto__=p');
    expect(plain.form).toBeUndefined();
  });

  it('builds secret-redacted operation share URLs, source URLs with lineMode, and Scalpel trace URLs', () => {
    const operation = op('jira:api2', 'GET', 'issue/{id}', {
      params: [
        { name: 'id', in: 'path', type: 'string', required: true },
        { name: 'fields', in: 'query', type: 'string', required: false },
        { name: 'apiToken', in: 'query', type: 'string', required: false },
      ],
    });
    const draft = emptyDraft(operation);
    draft.values.path = { id: 'ABC-12', password: 'secret' };
    draft.values.query = { fields: ['summary', ''], apiToken: ['top-secret'] };
    draft.values.form = { comment: ['ok'], passwordConfirm: ['hunter2'] };
    draft.values.header = { 'X-Custom': 'val', Authorization: 'Bearer xyz' };
    draft.custom = [{ name: 'Cookie', value: 'JSESSIONID=1' }, { name: 'X-Trace', value: 'yes' }];

    const shareUrl = buildOperationShareUrl('https://jira.example', '/jira/plugins/servlet/rest-api-browser', operation, draft);
    expect(shareUrl).toContain('op=');
    expect(shareUrl).toContain('path.id=ABC-12');
    expect(shareUrl).toContain('q.fields=summary');
    expect(shareUrl).toContain('form.comment=ok');
    expect(shareUrl).toContain('h.X-Custom=val');
    expect(shareUrl).toContain('h.X-Trace=yes');
    expect(shareUrl).not.toContain('top-secret');
    expect(shareUrl).not.toContain('hunter2');
    expect(shareUrl).not.toContain('xyz');
    expect(shareUrl).not.toContain('JSESSIONID');

    const srcUrl = buildSourceShareUrl('https://jira.example', '/jira/plugins/servlet/rest-api-browser', {
      className: 'com.example.Demo',
      method: 'getIssue',
      line: 58,
      lineMode: 'decompiled',
      fromBundle: 42,
    });
    expect(parseState(srcUrl.slice(srcUrl.indexOf('?')))).toMatchObject({
      className: 'com.example.Demo',
      method: 'getIssue',
      line: 58,
      lineMode: 'decompiled',
      fromBundle: 42,
    });

    const mod = module('jira:api2', 'api/2');
    expect(buildScalpelTraceUrl('/jira', operation, mod, '/jira/rest/api/2/issue/ABC-12?fields=summary')).toBe(
      '/jira/plugins/servlet/live-scalpel?path=%2Frest%2Fapi%2F2%2Fissue%2FABC-12&method=GET#traces',
    );
    expect(buildScalpelTraceUrl('/jira', operation, mod, '/jira/rest/api/2/issue/{id}')).toBe(
      '/jira/plugins/servlet/live-scalpel?path=%2Frest%2Fapi%2F2%2Fissue%2F&method=GET#traces',
    );
  });
});
