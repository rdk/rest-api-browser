import { describe, expect, it } from 'vitest';
import { dict, normalizeOrigin, safeDecode, safeHref, shellQuote } from '.';

describe('text helpers', () => {
  it('decodes URL components, keeping malformed ones as written', () => {
    expect(safeDecode('a%20b+c')).toBe('a b+c');
    expect(safeDecode('a%20b+c', true)).toBe('a b c');
    expect(safeDecode('100%')).toBe('100%');
    expect(safeDecode('x+%ZZ', true)).toBe('x %ZZ');
  });

  it('quotes a shell word, single quotes included', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote('$PAT')).toBe(`'$PAT'`);
  });

  it('makes maps without a prototype', () => {
    const d = dict<number>();
    expect(d.constructor).toBeUndefined();
    d.__proto__ = 1;
    expect(Object.keys(d)).toEqual(['__proto__']);
  });

  it('normalizes http(s) origins only', () => {
    expect(normalizeOrigin('HTTPS://Jira.Example.com:443/jira')).toBe('https://jira.example.com');
    expect(normalizeOrigin('http://h:8080/x')).toBe('http://h:8080');
    expect(normalizeOrigin('/jira')).toBeNull();
    expect(normalizeOrigin('ftp://h')).toBeNull();
    expect(normalizeOrigin(' ')).toBeNull();
    expect(normalizeOrigin(undefined)).toBeNull();
  });
});

describe('safeHref', () => {
  it('takes http(s) links only, trimmed', () => {
    expect(safeHref(' https://example.com/x ')).toBe('https://example.com/x');
    expect(safeHref('HTTP://example.com')).toBe('HTTP://example.com');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//example.com', 'example.com', '', undefined]) {
      expect(safeHref(bad), String(bad)).toBeUndefined();
    }
  });
});
