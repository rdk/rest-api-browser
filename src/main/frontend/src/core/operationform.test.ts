import { describe, expect, it } from 'vitest';
import {
  CANCEL_GRACE_MS, checkAt, countFormWarnings, emptyDraft, isRepeatClick, isSendGestureClick, regexOf, templateRegexes, tryBuild, valuesOf,
  withTemplateParams,
} from './operationform';
import { cleanValues, restoredForm } from './historyvalues';
import type { Operation, Summary } from './types';

const summary: Summary = {
  format: 1,
  product: { name: 'Jira', version: '10', build: '1' },
  baseUrl: '/jira',
  hash: 'h1',
  complete: true,
  progress: { done: 1, total: 1 },
  admin: true,
  sysadmin: true,
  modules: [{ id: 'mod', path: 'api/2', origin: 'product', stability: 'supported', state: 'ok', opCount: 1, plugin: { key: 'k', name: 'n' } }],
};

const op: Operation = {
  key: 'mod:POST:issue/{key}/{mode}',
  module: 'mod',
  method: 'POST',
  path: 'issue/{key}/{mode: view|edit}',
  consumes: ['application/json'],
  produces: ['application/json'],
  params: [
    { name: 'key', in: 'path', type: 'string', required: true },
    { name: 'filter', in: 'query', type: 'int', required: false, repeating: true },
    { name: 'file', in: 'form', type: 'File', required: true },
  ],
};

describe('operationform', () => {
  it('adds missing template params, extracts template regexes, and counts warnings', () => {
    const params = withTemplateParams(op);
    expect(params.map((p) => p.name)).toContain('mode');
    const regexes = templateRegexes(op.path);
    expect(regexes).toEqual({ mode: 'view|edit' });
    expect(regexOf({ name: 'mode', in: 'query', type: 'string', required: false }, regexes)).toBeUndefined();

    const draft = emptyDraft(op);
    expect(countFormWarnings(params, draft.values, regexes)).toBe(3); // key, mode, file

    draft.values.path.key = 'PROJ-1';
    draft.values.path.mode = 'invalid';
    draft.values.form = { file: ['text-part'] };
    expect(countFormWarnings(params, draft.values, regexes)).toBe(1); // mode fails regex

    draft.values.path.mode = 'view';
    draft.values.query.filter = ['42', ''];
    expect(checkAt(params[1], '', 1, ['42', ''])).toBeNull();
    expect(valuesOf(params[0], draft.values)).toEqual(['PROJ-1']);
    expect(countFormWarnings(params, draft.values, regexes)).toBe(0);
  });

  it('builds requests or reports missing path params while keeping urlParts intact', () => {
    const draft = emptyDraft(op);
    const missing = tryBuild(summary, op, draft);
    expect(missing.request).toBeUndefined();
    expect(missing.error).toContain('Missing required path parameter');
    expect(missing.url).toContain('/jira/rest/api/2/issue/');

    draft.values.path = { key: 'ABC-1', mode: 'edit' };
    draft.custom = [{ name: 'X-Extra', value: 'yes' }];
    const ok = tryBuild(summary, op, draft);
    expect(ok.request?.headers['X-Extra']).toBe('yes');
  });

  it('refuses to build a restored request while its body holds the placeholder history wrote for a secret', () => {
    const post: Operation = { ...op, key: 'mod:POST:user/password', path: 'user/password', params: [{ name: 'os_password', in: 'form', type: 'string', required: false }] };
    const sent = { ...emptyDraft(post).values, body: '{"name":"fred","password":"s3cret","nested":{"apiToken":"t"},"requirePassword":true}' };
    const stored = cleanValues(sent);
    expect(stored.values.body).toBe('{"name":"fred","password":"(hidden)","nested":{"apiToken":"(hidden)"},"requirePassword":"(hidden)"}');
    const entry = { values: stored.values, redacted: true, leftOut: stored.leftOut };

    const restored = { ...emptyDraft(post), ...restoredForm(entry) };
    const refused = tryBuild(summary, post, restored);
    expect(refused.request).toBeUndefined();
    expect(refused.error).toBe('Fill in what history left out of the body: password, apiToken, requirePassword');
    expect(refused.url).toBe('/jira/rest/api/2/user/password');

    // each member filled in leaves the list; with the last one the request is built, as typed
    const body = '{"name":"fred","password":"new","nested":{"apiToken":"t2"},"requirePassword":"(hidden)"}';
    expect(tryBuild(summary, post, { ...restored, values: { ...restored.values, body } }).error)
      .toBe('Fill in what history left out of the body: requirePassword');
    const ready = tryBuild(summary, post, { ...restored, values: { ...restored.values, body: body.replace('"(hidden)"', 'true') } });
    expect(ready.error).toBeUndefined();
    expect(ready.request?.body).toBe('{"name":"fred","password":"new","nested":{"apiToken":"t2"},"requirePassword":true}');

    // an entry of an earlier version has the flag and the placeholder only: the same refusal
    const old = { ...emptyDraft(post), ...restoredForm({ values: stored.values, redacted: true }) };
    expect(tryBuild(summary, post, old)).toEqual({ ...refused });
    const form = { ...emptyDraft(post).values, contentType: 'application/x-www-form-urlencoded', body: 'os_username=fred&os_password=(hidden)' };
    expect(tryBuild(summary, post, { ...emptyDraft(post), ...restoredForm({ values: form, redacted: true }) }))
      .toEqual({ ...refused, error: 'Fill in what history left out of the body: os_password' });

    // the same text typed by hand into a request that was not restored is a value: it is sent
    const typed = tryBuild(summary, post, { ...emptyDraft(post), values: { ...sent, body: stored.values.body } });
    expect(typed.error).toBeUndefined();
    expect(typed.request?.body).toBe(stored.values.body);

    // a body that is not sent (the form fields make the body) holds nothing back
    const fields = tryBuild(summary, post, { ...restored, values: { ...restored.values, form: { os_password: ['pw'] } } });
    expect(fields.error).toBeUndefined();
    expect(fields.request?.body).toBe('os_password=pw');
  });

  it('counts a click on Cancel as part of the gesture that sent: a second click, or one right after Cancel showed', () => {
    expect(isSendGestureClick(2, 1000)).toBe(true);
    expect(isSendGestureClick(1, 10)).toBe(true);
    expect(isSendGestureClick(1, CANCEL_GRACE_MS)).toBe(false);
    // a click from the keyboard has detail 0
    expect(isSendGestureClick(0, 1000)).toBe(false);
  });

  it('counts a second or third click on Send as the same gesture, and a keyboard click as a gesture of its own', () => {
    expect([0, 1, 2, 3].map(isRepeatClick)).toEqual([false, false, true, true]);
  });
});
