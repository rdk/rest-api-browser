import type { LineModel } from '../lib/json-lines';

/**
 * The response panel's tabs: Stats sums the exchange up, Reply shows the body formatted, Raw as received, Request
 * what was sent, Log the node's log lines of the request (system administrators), Export the whole exchange.
 */
export type ResponseViewKind = 'stats' | 'reply' | 'raw' | 'request' | 'log' | 'export';

/** Reply formats bodies up to this size: the read cap, now that formatting runs in slices. */
export const PRETTY_MAX = 20 * 1024 * 1024;

/** Headers that proxies add on the way, told apart from the browser's. */
export const PROXY = /^(x-forwarded-|forwarded$|via$|x-real-ip$|x-request-id$|x-amzn-|x-b3-|traceparent$|true-client-ip$|cf-)/i;

/** The header that tags a request so the server can find its log lines (sent for system administrators only). */
export const REQUEST_ID_HEADER = 'X-RAB-Request-Id';

export const EXTENSIONS: Record<string, string> = { json: '.json', xml: '.xml', html: '.html', text: '.txt' };

export type ResultKind = 'json' | 'xml' | 'html' | 'text' | 'binary' | 'empty';

/** Where the time went, in milliseconds, from the browser's Resource Timing entry of the request. */
export interface TimingFacts {
  /** From fetch() to the request leaving: the browser's queue, a stalled connection. */
  queued: number;
  redirect: number;
  dns: number;
  /** Connecting, TLS included. */
  connect: number;
  tls: number;
  /** From the request sent to the answer's first byte (TTFB): mostly the server's own time. */
  waiting: number;
  /** The body arriving. */
  download: number;
  /** The connection was already open (keep-alive). */
  reused: boolean;
  protocol?: string;
  /** Bytes on the wire: headers and the body as sent (compressed), 0 when served from the browser's cache. */
  transferSize?: number;
  encodedBodySize?: number;
  decodedBodySize?: number;
  serverTiming?: ServerTiming[];
}

export interface ServerTiming {
  name: string;
  dur?: number;
  desc?: string;
}

/** A part of a multipart body: a field's value, or a file's name, type and size (never its contents). */
export interface RequestPart {
  name: string;
  value?: string;
  fileName?: string;
  type?: string;
  size?: number;
}

/** What was sent, kept with its answer: the form may change afterwards. */
export interface RequestSnapshot {
  /** The path parameters as filled in (their values are in the URL, encoded). */
  pathParams: [string, string][];
  /**
   * The URL with the values of credential path parameters as HIDDEN, built from the template when the request was
   * sent (urlMaskingPathSecrets); absent when it has none. What shows and exports the URL starts from it.
   */
  maskedUrl?: string;
  contentType?: string;
  bodyKind: 'none' | 'text' | 'form' | 'multipart';
  /** A text or form body, up to REQUEST_BODY_CAP characters. */
  body?: string;
  bodyTruncated?: boolean;
  parts?: RequestPart[];
}

/** How much of a request body is kept with its answer. */
export const REQUEST_BODY_CAP = 1024 * 1024;

export interface ResponseData {
  method: string;
  url: string;
  status: number;
  statusText: string;
  headers: [string, string][];
  requestHeaders: [string, string][];
  requestBodyBytes?: number;
  contentType: string;
  size: number;
  truncated: boolean;
  kind: ResultKind;
  text?: string;
  blob?: Blob;
  /** When the request started (epoch ms). */
  startedAt?: number;
  timing?: TimingFacts;
  /** The browser followed a redirect: finalUrl is where the answer came from. */
  redirected?: boolean;
  finalUrl?: string;
  request?: RequestSnapshot;
  /** The tag sent in REQUEST_ID_HEADER, when the request was tagged for its log lines. */
  requestId?: string;
}

export interface RunResult extends ResponseData {
  ok: boolean;
  durationMs: number;
  sessionExpired: boolean;
  error?: string;
}

export type EchoFetcher<T extends ResponseData = ResponseData> = (baseUrl: string, result: T) => Promise<[string, string][]>;

/**
 * The headers the browser and proxies added, from the echo: those the app did not set itself, with the real body's
 * Content-Length (the echo's copy of the request has no body).
 */
export function addedHeaders(result: Pick<ResponseData, 'requestHeaders' | 'requestBodyBytes'>, echo: [string, string][]): [string, string][] {
  const ownNames = new Set((result.requestHeaders ?? []).map(([k]) => k.toLowerCase()));
  const added = echo
    .filter(([k]) => !ownNames.has(k.toLowerCase()))
    .map(([k, v]): [string, string] =>
      k.toLowerCase() === 'content-length' && result.requestBodyBytes ? [k, String(result.requestBodyBytes)] : [k, v]);
  if (result.requestBodyBytes && !ownNames.has('content-length') && !added.some(([k]) => k.toLowerCase() === 'content-length')) {
    added.push(['content-length', String(result.requestBodyBytes)]);
  }
  return added;
}

/** The browser's headers from the echo, or a comment line saying why they could not be read. */
export async function echoLines<T extends ResponseData>(result: T, baseUrl: string, fetchEchoFn?: EchoFetcher<T>): Promise<string> {
  try {
    const echo = fetchEchoFn ? await fetchEchoFn(baseUrl, result) : [];
    return headerLines(addedHeaders(result, echo));
  } catch (e) {
    return `# The headers the browser added could not be read: ${e instanceof Error ? e.message : String(e)}\n`;
  }
}

/** Headers as "name: value" lines. */
export const headerLines = (pairs: [string, string][]) => pairs.map(([k, v]) => `${k}: ${v}\n`).join('');

/** How a tab turns into text: the Reply view's line model when it has one, the Request tab's choice to show secrets. */
export interface TextOptions {
  model?: LineModel | null;
  reveal?: boolean;
}

/** The raw download Blob of a response result, without converting pretty JSON. */
export function responseBlob(result: Pick<ResponseData, 'blob' | 'text' | 'contentType'>): Blob | null {
  if (result.blob) return result.blob;
  if (result.text !== undefined) return new Blob([result.text], { type: result.contentType });
  return null;
}

/** Index of value in a sorted array, or -1. */
export function indexIn(sorted: number[], value: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] === value) return mid;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Extracts the trimmed line text and optional JSON property name without round-tripping through JSON.parse. */
export function extractPrettyLineMeta(rawLineText: string): { key?: string; text: string } {
  const trimmed = rawLineText.trimStart();
  const match = /^"((?:[^"\\]|\\.)*)"\s*:/.exec(trimmed);
  if (!match) return { text: trimmed };
  let key = match[1];
  if (key.includes('\\')) {
    try {
      key = JSON.parse(`"${key}"`) as string;
    } catch {
      // Keep raw key slice if escape sequence is malformed
    }
  }
  return { key, text: trimmed };
}
