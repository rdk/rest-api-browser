import { describe, expect, it } from 'vitest';
import { cleanValues, filled, storedValues } from './historyvalues';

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
