import { describe, expect, it } from 'vitest';
import { findRows, rowEnd, wrapRows } from '.';

const texts = (t: string, cols: number) => {
  const rows = wrapRows(t, cols);
  return Array.from({ length: rows.count }, (_, i) => [rows.lines[i], t.slice(rows.starts[i], rowEnd(rows, i, t.length))]);
};

describe('wrapRows', () => {
  it('starts each line on a new row and wraps long ones at the width', () => {
    expect(texts('abcdefg\nhi\n\nxyz', 3)).toEqual([[0, 'abc'], [0, 'def'], [0, 'g'], [1, 'hi'], [2, ''], [3, 'xyz']]);
  });
  it('keeps an empty text and a final newline as rows, like the lines an editor shows', () => {
    expect(texts('', 10)).toEqual([[0, '']]);
    expect(texts('a\n', 10)).toEqual([[0, 'a'], [1, '']]);
  });
  it('splits a line of exactly the width into one row', () => {
    expect(texts('abcdef', 3)).toEqual([[0, 'abc'], [0, 'def']]);
  });
  it('never cuts an emoji (a surrogate pair) between two rows', () => {
    const t = 'ab\u{1F600}cd\u{1F600}';
    const rows = texts(t, 3);
    expect(rows.map((r) => r[1]).join('')).toBe(t);
    for (const [, part] of rows) expect(part as string).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
  });
  it('keeps an emoji whole on a row of one column', () => {
    expect(texts('a\u{1F600}b', 1)).toEqual([[0, 'a'], [0, '\u{1F600}'], [0, 'b']]);
  });
  it('handles a megabyte line without one string per row', () => {
    const rows = wrapRows('x'.repeat(1_000_000), 100);
    expect(rows.count).toBe(10_000);
    expect(rows.starts[9_999]).toBe(999_900);
  });
  it('guards NaN, non-positive, Infinity and fractional widths', () => {
    expect(texts('ab\ncd', Number.NaN)).toEqual([[0, 'a'], [0, 'b'], [1, 'c'], [1, 'd']]);
    expect(texts('ab', 0)).toEqual([[0, 'a'], [0, 'b']]);
    expect(texts('abcdef', 2.9)).toEqual([[0, 'ab'], [0, 'cd'], [0, 'ef']]);
    expect(texts('abcdef', Number.POSITIVE_INFINITY)).toEqual([[0, 'abcdef']]);
  });
});

describe('findRows', () => {
  it('finds a match that the end of a row cuts in two, on the row where it starts', () => {
    const t = 'aaaneedlebbb';
    expect(findRows(t, wrapRows(t, 5), 'needle')).toEqual([0]);
  });
  it('is case-insensitive, lists each row once and takes the needle literally', () => {
    const t = 'A.b a.B\nxa.bx\nnothing';
    expect(findRows(t, wrapRows(t, 100), 'a.b')).toEqual([0, 1]);
    expect(findRows(t, wrapRows(t, 100), '(')).toEqual([]);
    expect(findRows(t, wrapRows(t, 100), '')).toEqual([]);
  });

  it('reuses per-Rows lowercase cache across repeated searches and trims oversized buffers', () => {
    const t = 'Alpha Beta\nGamma alpha';
    const rows = wrapRows(t, 50);
    expect(findRows(t, rows, 'alpha')).toEqual([0, 1]);
    expect(findRows(t, rows, 'gamma')).toEqual([1]);

    const large = Array.from({ length: 1_500 }, (_, i) => `line-${i}`).join('\n');
    const wrapped = wrapRows(large, 20);
    expect(wrapped.lines.buffer.byteLength).toBe(wrapped.lines.byteLength);
    expect(wrapped.starts.buffer.byteLength).toBe(wrapped.starts.byteLength);
  });
});
