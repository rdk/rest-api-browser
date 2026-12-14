import { describe, expect, it } from 'vitest';
import { bomOf, hexRow, hexText, rawFacts } from './rawbytes';

const bytes = (...b: number[]) => new Uint8Array(b);

describe('rawbytes', () => {
  it('reads the byte order mark from the first bytes', () => {
    expect(bomOf(bytes(0xef, 0xbb, 0xbf, 0x7b))).toBe('UTF-8');
    expect(bomOf(bytes(0xff, 0xfe))).toBe('UTF-16 LE');
    expect(bomOf(bytes(0xfe, 0xff))).toBe('UTF-16 BE');
    expect(bomOf(bytes(0x7b))).toBeNull();
    expect(bomOf(bytes())).toBeNull();
  });

  it('dumps bytes in rows of sixteen with a gap after eight and the printable ones as ASCII', () => {
    const b = new TextEncoder().encode('Hello, world!\n\u0000ABCDEFG');
    expect(hexRow(b, 0)).toEqual({
      offset: '00000000',
      hex: '48 65 6c 6c 6f 2c 20 77  6f 72 6c 64 21 0a 00 41',
      ascii: 'Hello, world!..A',
    });
    expect(hexRow(b, 1).hex).toBe('42 43 44 45 46 47'.padEnd(16 * 3));   // every row as wide as a full one
    expect(hexText(b).split('\n')).toHaveLength(3);
    expect(hexText(b)).toContain('00000010  42 43 44 45 46 47');
    expect(hexText(bytes())).toBe('');
  });

  it('states size, charset, characters, lines, line endings and the byte order mark once known', () => {
    const r = { contentType: 'text/plain; charset=ISO-8859-1', size: 2048, text: 'a\r\nb', truncated: false };
    expect(rawFacts(r, undefined)).toEqual(['2.0 KB', 'charset ISO-8859-1', '4 characters', '2 lines', 'CRLF line endings']);
    expect(rawFacts({ ...r, contentType: 'application/json' }, null)).toContain('UTF-8 (no charset named)');
    expect(rawFacts({ ...r, contentType: 'text/plain; charset=x-no-such-charset' }, null))
      .toContain('UTF-8 (charset x-no-such-charset is unknown to the browser)');
    expect(rawFacts(r, null).at(-1)).toBe('no byte order mark');
    expect(rawFacts(r, 'UTF-8').at(-1)).toBe('UTF-8 byte order mark');
    expect(rawFacts({ ...r, text: undefined, truncated: true }, undefined)).toEqual(['2.0 KB (cut at the read limit)']);
    expect(rawFacts({ ...r, text: 'x' }, undefined).slice(2, 4)).toEqual(['1 character', '1 line']);
  });
});
