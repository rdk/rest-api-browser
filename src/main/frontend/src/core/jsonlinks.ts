import type { Matcher, RouteMatch } from './routes';

export interface RestLinkHit {
  start: number;
  end: number;
  rawUrl: string;
  match: RouteMatch;
}

const HTTP_RE = /^https?:\/\//i;

function normalizeOrigin(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const defaultPort = (u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80');
    const port = u.port && !defaultPort ? `:${u.port}` : '';
    return `${u.protocol}//${u.hostname.toLowerCase()}${port}`;
  } catch {
    return null;
  }
}

function skipWs(text: string, pos: number): number {
  let i = pos;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) i++;
    else break;
  }
  return i;
}

function readJsonStringToken(text: string, pos: number): { start: number; end: number } | null {
  if (text[pos] !== '"') return null;
  let i = pos + 1;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 34) return { start: pos, end: i + 1 };
    if (c < 32) return null;
    if (c === 92) {
      i += 2;
    } else {
      i++;
    }
  }
  return null;
}

function unescapeJsonContent(inner: string): string | null {
  if (!inner.includes('\\')) return inner;
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= inner.length) return null;
    const esc = inner[++i];
    if (esc === '"' || esc === '\\' || esc === '/') out += esc;
    else if (esc === 'b') out += '\b';
    else if (esc === 'f') out += '\f';
    else if (esc === 'n') out += '\n';
    else if (esc === 'r') out += '\r';
    else if (esc === 't') out += '\t';
    else if (esc === 'u') {
      const hex = inner.slice(i + 1, i + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else {
      return null;
    }
  }
  return out;
}

/**
 * Extracts a single clickable same-origin `/rest/...` HATEOAS link from a pretty JSON line
 * (`"key": "/rest/..."` or array element `"/rest/..."`) and matches it against the catalog router.
 */
export function extractRestLink(
  lineText: string,
  matcher: Matcher | undefined,
  baseUrl?: string,
  currentOrigin?: string,
): RestLinkHit | null {
  if (!matcher || (!lineText.includes('/rest/') && !lineText.includes('\\/rest\\/'))) return null;

  let i = skipWs(lineText, 0);
  const first = readJsonStringToken(lineText, i);
  if (!first) return null;
  i = skipWs(lineText, first.end);

  let token = first;
  if (lineText[i] === ':') {
    i = skipWs(lineText, i + 1);
    const second = readJsonStringToken(lineText, i);
    if (!second) return null;
    token = second;
    i = skipWs(lineText, second.end);
  }

  if (lineText[i] === ',') i = skipWs(lineText, i + 1);
  if (i !== lineText.length) return null;

  const rawUrl = unescapeJsonContent(lineText.slice(token.start + 1, token.end - 1));
  if (!rawUrl || !rawUrl.includes('/rest/')) return null;

  let candidate: string;
  if (HTTP_RE.test(rawUrl)) {
    const linkOrigin = normalizeOrigin(rawUrl);
    if (!linkOrigin) return null;
    if (currentOrigin) {
      const expected = normalizeOrigin(currentOrigin);
      if (!expected || linkOrigin !== expected) return null;
    }
    try {
      const u = new URL(rawUrl);
      candidate = u.pathname + u.search;
    } catch {
      return null;
    }
  } else {
    if (!rawUrl.startsWith('/')) return null;
    candidate = rawUrl;
  }

  let match = matcher.match(candidate);
  if (!match && baseUrl && candidate.startsWith('/rest/')) {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    if (cleanBase && cleanBase.startsWith('/')) {
      match = matcher.match(cleanBase + candidate);
    }
  }
  if (!match) return null;

  return {
    start: token.start + 1,
    end: token.end - 1,
    rawUrl,
    match,
  };
}
