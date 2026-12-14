import { cleanRequestBody, isCredentialHeader, isCredentialParam, isSecretMember, redactUrl } from '../lib/http-redact';
import { safeDecode } from '../lib/text';
import type { BuiltRequest } from './request';
import { formatBytes } from './bytes';
import { headerLines, REQUEST_BODY_CAP, type RequestPart, type RequestSnapshot, type ResponseData } from './responsetext';

/** What a hidden value shows instead. */
export const HIDDEN = '(hidden)';

const headerOf = (headers: Record<string, string> | [string, string][], name: string) => {
  const pairs = Array.isArray(headers) ? headers : Object.entries(headers);
  return pairs.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
};

/**
 * What was sent, to keep with the answer: the path parameters as filled in (and the URL with the credential ones
 * masked, `maskedUrl`), the body (text or form up to
 * REQUEST_BODY_CAP characters; a multipart body as its fields and its files' names, types and sizes, never their
 * contents) and its content type.
 */
export function snapshotOf(req: BuiltRequest, pathParams: [string, string][] = [], maskedUrl?: string): RequestSnapshot {
  const contentType = headerOf(req.headers, 'content-type');
  const snap: RequestSnapshot = { pathParams, bodyKind: 'none' };
  if (maskedUrl !== undefined && maskedUrl !== req.url) snap.maskedUrl = maskedUrl;
  if (contentType) snap.contentType = contentType;
  if (typeof FormData !== 'undefined' && req.body instanceof FormData) {
    const parts: RequestPart[] = [];
    for (const [name, v] of req.body.entries()) {
      parts.push(typeof v === 'string' ? { name, value: v } : { name, fileName: v.name, type: v.type || undefined, size: v.size });
    }
    snap.bodyKind = 'multipart';
    snap.contentType = 'multipart/form-data';
    snap.parts = parts;
  } else if (typeof req.body === 'string') {
    snap.bodyKind = /x-www-form-urlencoded/i.test(contentType ?? '') ? 'form' : 'text';
    snap.body = req.body.length > REQUEST_BODY_CAP ? req.body.slice(0, REQUEST_BODY_CAP) : req.body;
    if (req.body.length > REQUEST_BODY_CAP) snap.bodyTruncated = true;
  }
  return snap;
}

/** A table row of the Request tab: a name, its value, and whether the value is hidden as a secret. */
export interface RequestRow {
  name: string;
  value: string;
  hidden?: boolean;
  note?: string;
}

export type RequestSection =
  | { id: 'line'; method: string; url: string; decoded: string }
  | { id: 'path' | 'matrix' | 'query' | 'form' | 'parts' | 'headers'; title: string; rows: RequestRow[] }
  | { id: 'body'; title: string; contentType?: string; text?: string; truncated?: boolean; note?: string };

const decode = safeDecode;

const row = (name: string, value: string, secret: boolean, reveal: boolean): RequestRow =>
  secret && !reveal && value.trim() ? { name, value: HIDDEN, hidden: true } : { name, value };

/** The URL with the values of credential query, matrix and fragment parameters and its user info as HIDDEN (the names stay). */
export const hideUrlSecrets = (url: string): string => redactUrl(url, encodeURIComponent(HIDDEN)).url;

/**
 * The request's URL without its credentials, the one function for every place that shows, copies or exports it: the
 * values of credential path parameters as HIDDEN (from the snapshot, built from the template), and the credential
 * query, matrix and fragment parameters and user info as HIDDEN, or left out with `leaveOut` (exports, as the
 * history does: a parameter can be left out, a path segment cannot). `redacted` says whether anything was.
 */
export function cleanRequestUrl(r: Pick<ResponseData, 'url' | 'request'>, leaveOut = false): { url: string; redacted: boolean } {
  const masked = r.request?.maskedUrl;
  const clean = redactUrl(masked ?? r.url, leaveOut ? undefined : encodeURIComponent(HIDDEN));
  return { url: clean.url, redacted: clean.redacted || masked !== undefined };
}

/** The request's URL as the page shows and copies it: credentials hidden (cleanRequestUrl) unless `reveal`. */
export const shownUrl = (r: Pick<ResponseData, 'url' | 'request'>, reveal = false): string =>
  (reveal ? r.url : cleanRequestUrl(r).url);

/**
 * The Request tab's sections, in the order a request is read: the request line, the path, matrix and query
 * parameters, the form fields or multipart parts, the body, and the headers the app set (the browser's own come from
 * the echo, separately). Secrets are hidden unless `reveal`: credential headers, credential parameters, and secret
 * members of a JSON or form body (the same rules as the history's).
 */
export function requestSections(r: Pick<ResponseData, 'method' | 'url' | 'requestHeaders' | 'request'>, reveal = false): RequestSection[] {
  const out: RequestSection[] = [];
  const q = r.url.indexOf('?');
  const path = q < 0 ? r.url : r.url.slice(0, q);
  const query = q < 0 ? '' : r.url.slice(q + 1).split('#')[0];
  const shown = shownUrl(r, reveal);
  out.push({ id: 'line', method: r.method, url: shown, decoded: decode(shown) });
  const snap = r.request;
  if (snap?.pathParams.length) {
    out.push({ id: 'path', title: 'Path parameters', rows: snap.pathParams.map(([k, v]) => row(k, v, isCredentialParam(k), reveal)) });
  }
  const matrix = [...path.matchAll(/;([^;/?#=]+)=([^;/?#]*)/g)].map(([, k, v]) => [decode(k), decode(v)] as const);
  if (matrix.length) out.push({ id: 'matrix', title: 'Matrix parameters', rows: matrix.map(([k, v]) => row(k, v, isCredentialParam(k), reveal)) });
  if (query) {
    const rows = query.split('&').filter(Boolean).map((pair) => {
      const eq = pair.indexOf('=');
      const k = decode(eq < 0 ? pair : pair.slice(0, eq), true);
      return row(k, eq < 0 ? '' : decode(pair.slice(eq + 1), true), isCredentialParam(k), reveal);
    });
    out.push({ id: 'query', title: 'Query parameters', rows });
  }
  if (snap?.bodyKind === 'form' && snap.body !== undefined) {
    const rows = snap.body.split('&').filter(Boolean).map((pair) => {
      const eq = pair.indexOf('=');
      const k = decode(eq < 0 ? pair : pair.slice(0, eq), true);
      return row(k, eq < 0 ? '' : decode(pair.slice(eq + 1), true), isSecretMember(k), reveal);
    });
    out.push({ id: 'form', title: 'Form fields', rows });
  } else if (snap?.bodyKind === 'multipart' && snap.parts) {
    out.push({
      id: 'parts',
      title: 'Multipart parts',
      rows: snap.parts.map((p) => (p.fileName !== undefined
        ? { name: p.name, value: p.fileName || '(no name)', note: [p.type, p.size !== undefined ? formatBytes(p.size) : ''].filter(Boolean).join(', ') }
        : row(p.name, p.value ?? '', isSecretMember(p.name), reveal))),
    });
  } else if (snap?.bodyKind === 'text' && snap.body !== undefined) {
    let text: string | undefined = snap.body;
    let note: string | undefined;
    if (!reveal) {
      const clean = cleanRequestBody(snap.body, snap.contentType);
      if (clean.body === undefined) {
        text = undefined;
        note = 'Hidden: the body looks like it holds a secret. Show hidden values to see it.';
      } else {
        text = clean.body;
        if (clean.redacted) note = 'Secret values are hidden.';
      }
    }
    out.push({ id: 'body', title: 'Body', contentType: snap.contentType, text, truncated: snap.bodyTruncated, note });
  }
  out.push({
    id: 'headers',
    title: 'Headers set by the app',
    rows: (r.requestHeaders ?? []).map(([k, v]) => row(k, v, isCredentialHeader(k), reveal)),
  });
  return out;
}

/** Whether anything in the request is hidden as a secret (so the tab offers to show it). */
export function hasHidden(sections: RequestSection[]): boolean {
  return sections.some((s) => ('rows' in s && s.rows.some((x) => x.hidden)) || (s.id === 'body' && !!s.note));
}

/** The Request tab as text: an HTTP request as written, then the parameters, then the headers the browser added. */
export function requestText(r: Pick<ResponseData, 'method' | 'url' | 'requestHeaders' | 'request'>, echo: string, reveal = false): string {
  const sections = requestSections(r, reveal);
  let head = '';
  let params = '';
  let body = '';
  for (const s of sections) {
    if (s.id === 'line') head = `${s.method} ${s.url}\n`;
    else if (s.id === 'headers') head += headerLines(s.rows.map((x) => [x.name, x.value]));
    else if (s.id === 'body') body = s.text !== undefined ? `\n${s.text}${s.truncated ? '\n# (cut: only the first 1 MB of the body was kept)' : ''}\n` : `\n# ${s.note}\n`;
    else if (s.id === 'parts') body = '\n' + s.rows.map((x) => `# part ${x.name}: ${x.value}${x.note ? ` (${x.note})` : ''}\n`).join('');
    else if (s.id === 'form') body = '\n' + s.rows.map((x) => `${encodeURIComponent(x.name)}=${x.hidden ? HIDDEN : encodeURIComponent(x.value)}`).join('&') + '\n';
    else params += `# ${s.title}\n` + s.rows.map((x) => `#   ${x.name} = ${x.value}\n`).join('');
  }
  return head + echo + body + (params ? '\n' + params : '');
}
