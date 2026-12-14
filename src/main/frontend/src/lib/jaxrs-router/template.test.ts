import { describe, expect, it } from 'vitest';
import { findTemplates, pathParts, splitSegments } from '.';

describe('templates', () => {
  it('parses pathological unclosed templates in linear time and matches Unicode search words', () => {
    const t0 = performance.now();
    const evil = '{a: ' + 'x '.repeat(2500);
    expect(findTemplates(evil)).toEqual([]);
    const nestedEvil = '{a:{a:'.repeat(2500);
    expect(findTemplates(nestedEvil)).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(25);
    expect(findTemplates('a/{id: [0-9]{1,3}}/{name}')).toHaveLength(2);
    expect(splitSegments('files/{p: a\\/b}/{name}')).toEqual(['files', '{p: a\\/b}', '{name}']);
    expect(pathParts('café/über', { words: ['über'] }).some((p) => p.hit && p.text === 'über')).toBe(true);
  });

  it('splits an empty path into no segments', () => {
    expect(splitSegments('')).toEqual([]);
  });
});
