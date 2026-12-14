import { charsetUse } from './httpbody';
import { formatBytes } from './bytes';
import { lineCount, lineEndings } from './responsestats';
import type { ResponseData } from './responsetext';

/** The Raw view shows the first bytes of a binary answer: this many. */
export const HEX_MAX = 64 * 1024;
export const HEX_WIDTH = 16;

/** The byte order mark a body starts with, if any (the text decoder drops it, so it is read from the bytes). */
export function bomOf(bytes: Uint8Array): 'UTF-8' | 'UTF-16 LE' | 'UTF-16 BE' | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'UTF-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'UTF-16 LE';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'UTF-16 BE';
  return null;
}

/** One row of a hex dump: the offset, the bytes in hex (a gap after eight), and the printable ASCII of them. */
export function hexRow(bytes: Uint8Array, row: number, width = HEX_WIDTH): { offset: string; hex: string; ascii: string } {
  const from = row * width;
  const to = Math.min(bytes.length, from + width);
  let hex = '';
  let ascii = '';
  for (let i = from; i < from + width; i++) {
    if (i > from) hex += i - from === width / 2 ? '  ' : ' ';
    if (i < to) {
      const b = bytes[i];
      hex += b.toString(16).padStart(2, '0');
      ascii += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
    } else {
      hex += '  ';
    }
  }
  return { offset: from.toString(16).padStart(8, '0'), hex, ascii };
}

/** A hex dump as text, as the Raw view shows it. */
export function hexText(bytes: Uint8Array, width = HEX_WIDTH): string {
  let out = '';
  for (let row = 0; row * width < bytes.length; row++) {
    const r = hexRow(bytes, row, width);
    out += `${r.offset}  ${r.hex}  |${r.ascii}|\n`;
  }
  return out;
}

/**
 * What the line above the Raw view says about the body: what is needed to trust it as received. `bom` is undefined
 * while the first bytes are still being read: that fact is left out until then.
 */
export function rawFacts(r: Pick<ResponseData, 'contentType' | 'size' | 'text' | 'truncated'>, bom: string | null | undefined): string[] {
  const charset = charsetUse(r.contentType);
  const facts = [formatBytes(r.size) + (r.truncated ? ' (cut at the read limit)' : '')];
  if (r.text !== undefined) {
    facts.push(!charset.named ? 'UTF-8 (no charset named)'
      : charset.known ? `charset ${charset.named}` : `UTF-8 (charset ${charset.named} is unknown to the browser)`);
    const lines = lineCount(r.text);
    facts.push(`${r.text.length.toLocaleString()} character${r.text.length === 1 ? '' : 's'}`);
    facts.push(`${lines.toLocaleString()} line${lines === 1 ? '' : 's'}`);
    const endings = lineEndings(r.text);
    if (endings !== 'none') facts.push(endings === 'mixed' ? 'mixed line endings' : `${endings} line endings`);
  }
  if (bom !== undefined) facts.push(bom ? `${bom} byte order mark` : 'no byte order mark');
  return facts;
}
