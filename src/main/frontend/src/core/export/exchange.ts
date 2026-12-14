import { cleanRequestBody, isCredentialHeader, isCredentialParam, isSecretAny, isSecretMember } from '../../lib/http-redact';
import { maskJson } from '../../lib/json-lines';
import { cleanRequestUrl, HIDDEN } from '../requestview';
import { REQUEST_ID_HEADER, type RequestSnapshot, type RunResult, type TimingFacts } from '../responsetext';

/** Text formats (HTTP message, Markdown, commands) carry a body up to this many characters. */
export const TEXT_CAP = 1024 * 1024;
/** HAR and the JSON bundle carry a body up to this many characters (or bytes, for a binary body as base64). */
export const DATA_CAP = 5 * 1024 * 1024;
/** Above this size an export is offered as a download only: the clipboard is not meant for it. */
export const CLIPBOARD_MAX = 10 * 1024 * 1024;

export interface ExportOptions {
  /** Keep credentials: Authorization, cookies, tokens and credential parameters. Off by default, every time. */
  credentials: boolean;
  /** The page's origin, to make the request's URL absolute. */
  origin: string;
  /** The product's base URL (its context path included), for rab.py. */
  baseUrl: string;
}

/** The exchange as the formats write it, with credentials left out unless asked for. */
export interface Exchange {
  method: string;
  url: string;
  requestHeaders: [string, string][];
  request: RequestSnapshot;
  status: number;
  statusText: string;
  responseHeaders: [string, string][];
  /** The answer's text as exported: secret members of a JSON or form answer hidden unless credentials are kept. */
  responseText?: string;
  contentType: string;
  size: number;
  truncated: boolean;
  kind: RunResult['kind'];
  startedAt?: number;
  durationMs: number;
  timing?: TimingFacts;
  node?: string;
  requestId?: string;
  /** What was left out or cut, said in every format. */
  notes: string[];
}

const header = (headers: [string, string][], name: string) => headers.find(([k]) => k.toLowerCase() === name)?.[1];

export function absoluteUrl(url: string, origin: string): string {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : origin.replace(/\/+$/, '') + (url.startsWith('/') ? '' : '/') + url;
}

/**
 * The exchange of a result, ready to write. Without `credentials`: credential headers are left out of the request
 * and the answer (Set-Cookie among them), credential parameters out of the URL (a credential path value as HIDDEN:
 * a segment cannot be left out; cleanRequestUrl, as the page shows the URL), and secret members of a JSON or form
 * body hidden (a text body that looks secret is left out), the same rules as Copy link and the history. Secret
 * members of a JSON or form answer are hidden too (a token just created, say); other answers go as received. The
 * log tag header is always left out: it only means something to this page.
 */
export function exchangeOf(result: RunResult, options: ExportOptions): Exchange {
  const notes: string[] = [];
  let url = absoluteUrl(result.url, options.origin);
  let requestHeaders = result.requestHeaders.filter(([k]) => k.toLowerCase() !== REQUEST_ID_HEADER.toLowerCase());
  let responseHeaders = result.headers;
  let responseText = result.text;
  let request: RequestSnapshot = result.request ?? { pathParams: [], bodyKind: 'none' };
  if (!options.credentials) {
    const clean = cleanRequestUrl(result, true);
    url = absoluteUrl(clean.url, options.origin);
    if (request.pathParams.some(([k, v]) => isCredentialParam(k) && v.trim())) {
      request = { ...request, pathParams: request.pathParams.map(([k, v]) => [k, isCredentialParam(k) && v.trim() ? HIDDEN : v]) };
    }
    const before = requestHeaders.length + responseHeaders.length;
    requestHeaders = requestHeaders.filter(([k]) => !isCredentialHeader(k));
    responseHeaders = responseHeaders.filter(([k]) => !isCredentialHeader(k));
    let bodyCut = false;
    if ((request.bodyKind === 'text' || request.bodyKind === 'form') && request.body !== undefined) {
      const body = cleanRequestBody(request.body, request.contentType);
      if (body.redacted) {
        bodyCut = true;
        request = body.body === undefined ? { ...request, body: undefined } : { ...request, body: body.body };
      }
    } else if (request.bodyKind === 'multipart' && request.parts) {
      // the same fields the Request tab hides; a file part carries only its name
      const secret = (p: { name: string; fileName?: string }) => p.fileName === undefined && isSecretMember(p.name);
      if (request.parts.some(secret)) {
        bodyCut = true;
        request = { ...request, parts: request.parts.map((p) => (secret(p) ? { ...p, value: HIDDEN } : p)) };
      }
    }
    if (responseText !== undefined) {
      const answer = cleanAnswer(responseText, result.contentType);
      if (answer.redacted) {
        bodyCut = true;
        responseText = answer.text;
      } else if (answer.unchecked) {
        notes.push(`The answer's body is over ${DATA_CAP / 1024 / 1024} MB and was not searched for secrets: it goes as received.`);
      }
    }
    if (clean.redacted || bodyCut || requestHeaders.length + responseHeaders.length < before) {
      notes.push('Credentials were left out (switch on "Include credentials" to keep them).');
    }
  }
  if (request.maskedUrl !== undefined) {
    const { maskedUrl: _, ...rest } = request;
    request = rest;
  }
  if (!result.request) notes.push('The request\'s body was not kept with this answer.');
  if (request.bodyTruncated) notes.push('Only the first 1 MB of the request body was kept.');
  if (result.truncated) notes.push('The answer was larger than the read limit: only its start was read.');
  return {
    method: result.method,
    url,
    requestHeaders,
    request,
    status: result.status,
    statusText: result.statusText,
    responseHeaders,
    responseText,
    contentType: result.contentType,
    size: result.size,
    truncated: result.truncated,
    kind: result.kind,
    startedAt: result.startedAt,
    durationMs: result.durationMs,
    timing: result.timing,
    node: header(result.headers, 'x-anodeid') ?? header(result.headers, 'x-confluence-cluster-node'),
    requestId: header(result.headers, 'x-arequestid'),
    notes,
  };
}

/** An answer's text with the secret members of a JSON or form body hidden; any other text as it is. */
function cleanAnswer(text: string, contentType: string): { text: string; redacted: boolean; unchecked: boolean } {
  const start = text.trimStart()[0];
  const form = /x-www-form-urlencoded/i.test(contentType);
  if (!form && start !== '{' && start !== '[') return { text, redacted: false, unchecked: false };
  if (text.length > DATA_CAP) return { text, redacted: false, unchecked: true };
  if (form) {
    const clean = cleanRequestBody(text, contentType);
    return clean.redacted && clean.body !== undefined
      ? { text: clean.body, redacted: true, unchecked: false } : { text, redacted: false, unchecked: false };
  }
  const masked = maskJson(text, isSecretMember, JSON.stringify(HIDDEN), isSecretAny);
  return masked && masked.masked ? { text: masked.text, redacted: true, unchecked: false } : { text, redacted: false, unchecked: false };
}

/** A code fence that no run of backticks in `text` can close. */
export function fence(text: string): string {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

/** A PowerShell literal string: single quotes, doubled inside; PowerShell takes the typographic ones (‘ ’ ‚ ‛) as quotes too. */
export const psQuote = (s: string) => `'${s.replace(/['\u2018\u2019\u201A\u201B]/g, (c) => c + c)}'`;

/** The base64 of a Blob's first `max` bytes, read in pieces so a big body does not build one huge string at once. */
export async function base64Of(blob: Blob, max: number): Promise<string> {
  const bytes = new Uint8Array(await blob.slice(0, max).arrayBuffer());
  let out = '';
  const CHUNK = 0x6000;   // a multiple of 3: the pieces join into one valid base64 text
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += btoa(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return out;
}
