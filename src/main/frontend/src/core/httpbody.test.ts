import { describe, expect, it } from 'vitest';
import { charsetOf, charsetUse, decodeBody, kindOf, readCapped } from './httpbody';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('httpbody', () => {
  it('takes only XML types for XML, so Office files stay binary', () => {
    expect(kindOf('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 10)).toBe('binary');
    expect(kindOf('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 10)).toBe('binary');
    expect(kindOf('application/xml; charset=UTF-8', 10)).toBe('xml');
    expect(kindOf('text/xml', 10)).toBe('xml');
    expect(kindOf('application/atom+xml', 10)).toBe('xml');
    expect(kindOf('image/svg+xml', 10)).toBe('xml');
  });

  it('classifies JSON, HTML, YAML and form types, and an empty body', () => {
    expect(kindOf('application/vnd.api+json', 10)).toBe('json');
    expect(kindOf('TEXT/HTML; charset=utf-8', 10)).toBe('html');
    expect(kindOf('application/yaml', 10)).toBe('text');
    expect(kindOf('application/x-www-form-urlencoded', 10)).toBe('text');
    expect(kindOf('application/json', 0)).toBe('empty');
    expect(kindOf('', 3)).toBe('binary');
  });

  it('reads the charset a Content-Type names, quoted or not, and whether the browser knows it', () => {
    expect(charsetOf('text/plain; charset="ISO-8859-1"')).toBe('ISO-8859-1');
    expect(charsetOf('text/plain;CHARSET=utf-8')).toBe('utf-8');
    expect(charsetOf('text/plain')).toBeUndefined();
    expect(charsetUse('text/plain; charset=ISO-8859-1')).toEqual({ named: 'ISO-8859-1', known: true });
    expect(charsetUse('text/plain; charset=x-no-such-charset')).toEqual({ named: 'x-no-such-charset', known: false });
    expect(charsetUse('text/plain')).toEqual({ known: false });
  });

  it('decodes in the named charset, in UTF-8 when it is unknown, across chunk boundaries', () => {
    expect(decodeBody([new Uint8Array([0x63, 0x61, 0x66, 0xe9])], 'text/plain; charset=ISO-8859-1')).toBe('café');
    const e = bytes('é');
    expect(decodeBody([e.subarray(0, 1), e.subarray(1)], 'text/plain; charset=x-no-such-charset')).toBe('é');
  });

  it('reads up to the cap, says when it cut, and reads a body without a stream', async () => {
    const all = await readCapped(new Response('abcdef'), 4);
    expect(all.size).toBe(4);
    expect(all.truncated).toBe(true);
    expect(new TextDecoder().decode(all.chunks[0])).toBe('abcd');
    const whole = await readCapped(new Response('abc'), 10);
    expect(whole).toMatchObject({ size: 3, truncated: false });
    const noBody = { body: null, arrayBuffer: async () => bytes('xyz').buffer } as unknown as Response;
    expect(await readCapped(noBody, 2)).toMatchObject({ size: 2, truncated: true });
  });
});
