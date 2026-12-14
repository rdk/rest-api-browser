import type { ResultKind } from './responsetext';

/** What a body is, from its Content-Type: how the Reply view formats it, and whether it is text at all. */
export function kindOf(contentType: string, size: number): ResultKind {
  if (size === 0) return 'empty';
  const ct = contentType.toLowerCase().split(';')[0].trim();
  if (ct === 'application/json' || ct.endsWith('+json')) return 'json';
  // XML itself only: Office files (application/vnd.openxmlformats-...) have "xml" in their type but are zips
  if (ct === 'application/xml' || ct === 'text/xml' || ct.endsWith('+xml')) return 'xml';
  if (ct === 'text/html') return 'html';
  if (
    ct.startsWith('text/')
    || ct === 'application/javascript'
    || ct === 'application/ecmascript'
    || ct === 'application/x-www-form-urlencoded'
    || ct === 'application/yaml'
    || ct === 'application/x-yaml'
    || ct === 'application/graphql'
  ) return 'text';
  return 'binary';
}

/** The charset a Content-Type names ("text/plain; charset=ISO-8859-1"), if any. */
export function charsetOf(contentType: string): string | undefined {
  return /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1];
}

/** A decoder for the charset a Content-Type names, when the browser knows it; else null. */
function namedDecoder(contentType: string): TextDecoder | null {
  const named = charsetOf(contentType);
  if (!named) return null;
  try {
    return new TextDecoder(named);
  } catch {
    return null;
  }
}

/**
 * How a text body was read: the charset the server named (if any), and whether the browser knew it. A charset it
 * does not know is read as UTF-8, and what is shown says so.
 */
export function charsetUse(contentType: string): { named?: string; known: boolean } {
  const named = charsetOf(contentType);
  return named ? { named, known: namedDecoder(contentType) !== null } : { known: false };
}

/** A text body decoded in the charset of its Content-Type when the browser knows it, else UTF-8; one pass over the chunks. */
export function decodeBody(chunks: Uint8Array[], contentType: string): string {
  const decoder = namedDecoder(contentType) ?? new TextDecoder('utf-8');
  let out = '';
  for (const c of chunks) out += decoder.decode(c, { stream: true });
  return out + decoder.decode();
}

/**
 * A response's body, read up to `cap` bytes; past it the reading stops and `truncated` says so. The chunks are never
 * joined: a Blob takes them as parts and the text decoder streams over them.
 */
export async function readCapped(res: Response, cap: number): Promise<{ chunks: Uint8Array[]; size: number; truncated: boolean }> {
  if (!res.body) {
    const all = new Uint8Array(await res.arrayBuffer());
    const truncated = all.length > cap;
    return { chunks: [truncated ? all.slice(0, cap) : all], size: Math.min(all.length, cap), truncated };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > cap) {
        chunks.push(value.slice(0, cap - size));
        size = cap;
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  return { chunks, size, truncated };
}
