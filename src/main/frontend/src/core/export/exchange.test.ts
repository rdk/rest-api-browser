import { describe, expect, it } from 'vitest';
import { base64Of } from './exchange';

describe('base64Of', () => {
  const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) % 256);
  const whole = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(''));

  it('encodes in pieces that join into one valid base64 text, across the piece size', async () => {
    for (const n of [0, 1, 2, 3, 0x6000 - 1, 0x6000, 0x6000 + 1, 2 * 0x6000 + 2]) {
      const b = bytes(n);
      expect(await base64Of(new Blob([b]), n + 10), String(n)).toBe(whole(b));
    }
  });

  it('takes no more than max bytes', async () => {
    const b = bytes(100);
    expect(await base64Of(new Blob([b]), 10)).toBe(whole(b.subarray(0, 10)));
    expect(await base64Of(new Blob([b]), 0)).toBe('');
  });
});
