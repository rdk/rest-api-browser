// Small text helpers that several places need the same: decoding URL parts, quoting for a shell, origins, maps.

/** A URL component decoded, or as written when it is not valid percent-encoding; `+` as a space in a form or query. */
export function safeDecode(s: string, plusAsSpace = false): string {
  const input = plusAsSpace ? s.replace(/\+/g, ' ') : s;
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

/** A POSIX shell word: single quotes, with the single quotes inside escaped. */
export const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** A map without a prototype, for names from a URL or a server: "constructor" or "__proto__" is a name like any other. */
export const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

/** An http(s) URL's origin as a browser compares it (host in lower case, no default port), or null for any other. */
export function normalizeOrigin(rawUrl: string | undefined): string | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed || trimmed.startsWith('/')) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const defaultPort = (u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80');
    const port = u.port && !defaultPort ? `:${u.port}` : '';
    return `${u.protocol}//${u.hostname.toLowerCase()}${port}`;
  } catch {
    return null;
  }
}

/** A link target that is safe to open: http(s) only, never javascript: or data: (plugin descriptors are not trusted). */
export const safeHref = (url?: string): string | undefined => (url && /^https?:\/\//i.test(url.trim()) ? url.trim() : undefined);
