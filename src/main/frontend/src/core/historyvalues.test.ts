import { describe, expect, it } from 'vitest';
import { cleanValues, filled, leftOutNote, restoredForm, stillLeftOut, storedLeftOut, storedValues } from './historyvalues';
import type { RequestValues } from './request';

const values = (extra: Partial<RequestValues> = {}): RequestValues => ({ path: {}, query: {}, header: {}, matrix: {}, ...extra });

describe('storedValues', () => {
  it('takes stored values as the form can use them, whatever another version or a hand edit left', () => {
    expect(storedValues(null)).toBeNull();
    expect(storedValues('x')).toBeNull();
    expect(storedValues([])).toBeNull();
    // missing maps become empty, wrong kinds are left out: the page reads values.matrix and values.query without a check
    expect(storedValues({})).toEqual({ path: {}, query: {}, header: {}, matrix: {} });
    expect(storedValues({ path: { id: '1', bad: 2 }, query: { q: ['a', 3], one: 'not a list' }, header: [], matrix: null }))
      .toEqual({ path: { id: '1' }, query: { q: ['a'] }, header: {}, matrix: {} });
    expect(storedValues({ form: { f: ['v'] }, body: '{}', contentType: 'application/json', accept: 7, files: { f: [{}] } }))
      .toEqual({ path: {}, query: {}, header: {}, matrix: {}, form: { f: ['v'] }, body: '{}', contentType: 'application/json' });
  });
});

describe('cleanValues', () => {
  it('leaves out credentials and says so; an empty credential is not a redaction', () => {
    const { values, redacted } = cleanValues({ path: {}, query: { os_password: ['x'], q: ['a'] }, header: { Authorization: 'Basic x' }, matrix: {} });
    expect(values.query).toEqual({ q: ['a'] });
    expect(values.header).toEqual({});
    expect(redacted).toBe(true);
    expect(cleanValues({ path: {}, query: { os_password: [' '] }, header: {}, matrix: {} }).redacted).toBe(false);
    expect(filled([' ', 'a'])).toBe(true);
    expect(filled(3)).toBe(false);
  });
});

describe('what history left out', () => {
  it('cleanValues names what it left out, by place: parameters, headers, form fields, body members', () => {
    const { values: kept, redacted, leftOut } = cleanValues(values({
      path: { token: 'tok', id: '7' },
      query: { os_password: ['x'], q: ['a'], secret: [' '] },
      header: { Authorization: 'Basic x', Accept: 'text/plain' },
      matrix: { jsessionid: 'abc' },
      form: { clientSecret: ['s'], name: ['n'] },
      contentType: 'application/json',
      body: '{"name":"fred","password":"pw","nested":{"apiToken":"t"},"requirePassword":true}',
    }));
    expect(redacted).toBe(true);
    // an empty credential was not left out: there was nothing to leave out
    expect(leftOut).toEqual({
      path: ['token'], query: ['os_password'], header: ['Authorization'], matrix: ['jsessionid'], form: ['clientSecret'],
      body: ['password', 'apiToken', 'requirePassword'],
    });
    expect(kept.body).toBe('{"name":"fred","password":"(hidden)","nested":{"apiToken":"(hidden)"},"requirePassword":"(hidden)"}');
    expect(cleanValues(values({ body: 'Authorization: Bearer x' })).leftOut).toEqual({ wholeBody: true });
    expect(cleanValues(values({ query: { q: ['a'] }, body: '{"a":1}' }))).toMatchObject({ redacted: false, leftOut: {} });
  });

  it('reads the stored names as lists of strings, and nothing from anything else', () => {
    expect(storedLeftOut(undefined)).toBeUndefined();
    expect(storedLeftOut('x')).toBeUndefined();
    expect(storedLeftOut([])).toBeUndefined();
    expect(storedLeftOut({ header: ['A', 3], body: 'password', query: [], wholeBody: true, unnamed: true, other: ['x'] }))
      .toEqual({ header: ['A'], wholeBody: true });
  });

  it('a restored form says what its entry left out; an entry of an earlier version has its body to say it', () => {
    const body = '{"name":"fred","password":"(hidden)"}';
    const named = restoredForm({ values: values({ body }), redacted: true, leftOut: { body: ['password'], header: ['Authorization'] } });
    expect(named).toEqual({ values: values({ body }), custom: [], noXsrfHeader: false, leftOut: { body: ['password'], header: ['Authorization'] } });
    // earlier versions stored the flag only
    expect(restoredForm({ values: values({ body }), redacted: true }).leftOut).toEqual({ unnamed: true, body: ['password'] });
    expect(restoredForm({ values: values({ body: 'os_username=fred&os_password=(hidden)' }), redacted: true }).leftOut)
      .toEqual({ unnamed: true, body: ['os_password'] });
    expect(restoredForm({ values: values(), redacted: true }).leftOut).toEqual({ unnamed: true });
    // nothing was left out: the form is as any other, whatever its body says
    const plain = restoredForm({ values: values({ body: '{"note":"(hidden)"}' }), custom: [{ name: 'X', value: 'y' }], noXsrfHeader: true });
    expect(plain).toEqual({ values: values({ body: '{"note":"(hidden)"}' }), custom: [{ name: 'X', value: 'y' }], noXsrfHeader: true, leftOut: undefined });
    expect('leftOut' in plain).toBe(true);   // a restore replaces the mark of an earlier one
  });

  it('stillLeftOut names what is not filled in yet, and nothing for a form that was not restored', () => {
    const body = '{"name":"fred","password":"(hidden)","apiToken":"(hidden)","note":"(hidden)"}';
    const leftOut = { body: ['password', 'apiToken'], header: ['Authorization', 'X-Api-Key'], query: ['os_password'], path: ['token'], form: ['clientSecret'] };
    const form = { values: values({ body }), custom: [], noXsrfHeader: false, leftOut };
    expect(stillLeftOut(form)).toEqual(leftOut);
    // typed by hand, the same text is a value like any other
    expect(stillLeftOut({ ...form, leftOut: undefined })).toBeNull();
    const filledIn = {
      ...form,
      values: values({
        body: '{"name":"fred","password":"new","apiToken":"(hidden)","note":"(hidden)"}',
        header: { authorization: 'Basic x' }, query: { os_password: ['', 'pw'] }, path: { token: ' ' }, form: { clientSecret: ['s'] },
      }),
      custom: [{ name: ' x-api-key ', value: 'k' }],
    };
    expect(stillLeftOut(filledIn)).toEqual({ body: ['apiToken'], path: ['token'] });
    const done = { ...filledIn, values: { ...filledIn.values, path: { token: 't' }, body: '{"name":"fred"}' } };
    expect(stillLeftOut(done)).toBeNull();
    // the whole body was left out: missing until there is one
    expect(stillLeftOut({ ...form, values: values(), leftOut: { wholeBody: true } })).toEqual({ wholeBody: true });
    expect(stillLeftOut({ ...form, values: values({ body: 'x' }), leftOut: { wholeBody: true } })).toBeNull();
    // an entry of an earlier version: every member that holds the placeholder, and the mark stays (it cannot say what else)
    expect(stillLeftOut({ ...form, leftOut: { unnamed: true, body: ['password'] } })).toEqual({ unnamed: true, body: ['password', 'apiToken', 'note'] });
    expect(stillLeftOut({ ...form, values: values(), leftOut: { unnamed: true } })).toEqual({ unnamed: true });
  });

  it('words the notice: the names by place, what an earlier entry cannot say, and that Send waits for the body', () => {
    expect(leftOutNote({ header: ['Authorization'], query: ['os_password', 'secret'] }))
      .toBe('History left out what looked like secrets: query os_password, secret; header Authorization.');
    expect(leftOutNote({ body: ['password'], wholeBody: true }))
      .toBe('History left out what looked like secrets: body password; the whole body. Send waits until the body values are filled in.');
    expect(leftOutNote({ unnamed: true }))
      .toBe('History left out what looked like secrets. This entry does not say which: check the parameters, headers and body.');
    expect(leftOutNote({ unnamed: true, body: ['password'] }))
      .toBe('History left out what looked like secrets: body password. This entry does not say what else: check the parameters and headers.'
        + ' Send waits until the body values are filled in.');
  });
});
