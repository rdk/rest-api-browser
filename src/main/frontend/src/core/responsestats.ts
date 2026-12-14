import { statusInfo, statusTone } from './explain';
import { formatBytes } from './bytes';
import { charsetUse } from './httpbody';
import { hideUrlSecrets, shownUrl } from './requestview';
import { headerLines, type RunResult, type ServerTiming, type TimingFacts } from './responsetext';

export type StatTone = 'ok' | 'info' | 'warn' | 'err';

/** One fact of the Stats tab: a label, its value, and a sentence that explains it when that helps. */
export interface StatFact {
  label: string;
  value: string;
  detail?: string;
  tone?: StatTone;
  /** A value to read character by character (an id, a URL, a header value). */
  mono?: boolean;
}

export interface StatCard {
  id: 'status' | 'time' | 'size' | 'server' | 'caching' | 'body';
  title: string;
  facts: StatFact[];
}

/** A phase of the request's time, for the bar under the Time card. */
export interface TimingBar {
  id: 'queued' | 'redirect' | 'dns' | 'connect' | 'waiting' | 'download';
  label: string;
  ms: number;
}

/** The fields of a PerformanceResourceTiming entry this file reads. */
export interface ResourceTimingLike {
  startTime: number;
  redirectStart: number;
  redirectEnd: number;
  fetchStart: number;
  domainLookupStart: number;
  domainLookupEnd: number;
  connectStart: number;
  connectEnd: number;
  secureConnectionStart: number;
  requestStart: number;
  responseStart: number;
  responseEnd: number;
  nextHopProtocol?: string;
  transferSize?: number;
  encodedBodySize?: number;
  decodedBodySize?: number;
  serverTiming?: readonly { name: string; duration: number; description: string }[];
}

export { formatBytes };

export function formatMs(ms: number): string {
  if (ms < 1) return ms > 0 ? '<1 ms' : '0 ms';
  if (ms < 1000) return Math.round(ms) + ' ms';
  return (ms / 1000).toFixed(ms < 10_000 ? 2 : 1) + ' s';
}

const span = (from: number, to: number) => (from > 0 && to > from ? Math.round((to - from) * 10) / 10 : 0);

/** Where the time of a request went, from its Resource Timing entry. */
export function timingFacts(e: ResourceTimingLike): TimingFacts {
  const redirect = span(e.redirectStart, e.redirectEnd);
  const dns = span(e.domainLookupStart, e.domainLookupEnd);
  const connect = span(e.connectStart, e.connectEnd);
  const tls = e.secureConnectionStart > 0 ? span(e.secureConnectionStart, e.connectEnd) : 0;
  const sent = e.requestStart || e.fetchStart;
  const queued = Math.max(0, Math.round((sent - e.startTime - redirect - dns - connect) * 10) / 10);
  const facts: TimingFacts = {
    queued,
    redirect,
    dns,
    connect,
    tls,
    waiting: span(e.requestStart, e.responseStart),
    download: span(e.responseStart, e.responseEnd),
    reused: connect === 0 && dns === 0,
  };
  if (e.nextHopProtocol) facts.protocol = e.nextHopProtocol;
  if (e.transferSize !== undefined) facts.transferSize = e.transferSize;
  if (e.encodedBodySize !== undefined) facts.encodedBodySize = e.encodedBodySize;
  if (e.decodedBodySize !== undefined) facts.decodedBodySize = e.decodedBodySize;
  if (e.serverTiming?.length) {
    facts.serverTiming = e.serverTiming.map((s) => {
      const t: ServerTiming = { name: s.name };
      if (s.duration) t.dur = s.duration;
      if (s.description) t.desc = s.description;
      return t;
    });
  }
  return facts;
}

/** The entries of a Server-Timing header: `db;dur=53.2;desc="Database", cache;desc=hit`. */
export function parseServerTiming(value: string): ServerTiming[] {
  const out: ServerTiming[] = [];
  for (const raw of value.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const [name, ...params] = raw.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((p) => p.trim());
    if (!name) continue;
    const entry: ServerTiming = { name };
    for (const p of params) {
      const eq = p.indexOf('=');
      if (eq < 0) continue;
      const key = p.slice(0, eq).trim().toLowerCase();
      let v = p.slice(eq + 1).trim();
      if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
      if (key === 'dur' && Number.isFinite(Number(v))) entry.dur = Number(v);
      else if (key === 'desc') entry.desc = v;
    }
    out.push(entry);
  }
  return out;
}

/** The phases of a request's time worth a segment of the bar (half a millisecond or more), in order. */
export function timingBars(t: TimingFacts | undefined): TimingBar[] {
  if (!t) return [];
  const bars: TimingBar[] = [
    { id: 'queued', label: 'Queued', ms: t.queued },
    { id: 'redirect', label: 'Redirect', ms: t.redirect },
    { id: 'dns', label: 'DNS', ms: t.dns },
    { id: 'connect', label: t.tls ? 'Connect + TLS' : 'Connect', ms: t.connect },
    { id: 'waiting', label: 'Waiting (TTFB)', ms: t.waiting },
    { id: 'download', label: 'Download', ms: t.download },
  ];
  return bars.filter((b) => b.ms >= 0.5);
}

/** The shape of a JSON body without parsing it: the top level's type, its item or key count, the deepest nesting. */
export function jsonShape(text: string): { type: string; count?: number; depth: number } | null {
  let i = 0;
  const n = text.length;
  while (i < n && /\s/.test(text[i])) i++;
  if (i >= n) return null;
  const first = text[i];
  const type = first === '{' ? 'object' : first === '[' ? 'array' : first === '"' ? 'string'
    : first === 't' || first === 'f' ? 'boolean' : first === 'n' ? 'null' : 'number';
  if (type !== 'object' && type !== 'array') return { type, depth: 0 };
  let depth = 0;
  let max = 0;
  let count = 0;
  let empty = true;
  for (; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 34) {   // a string: skip it, escapes included
      for (i++; i < n; i++) {
        const d = text.charCodeAt(i);
        if (d === 92) i++;
        else if (d === 34) break;
      }
      if (depth === 1) empty = false;
    } else if (c === 123 || c === 91) {
      if (depth === 1) empty = false;
      if (++depth > max) max = depth;
    } else if (c === 125 || c === 93) {
      depth--;
    } else if (c === 44) {
      if (depth === 1) count++;
    } else if (depth === 1 && c > 32) {
      empty = false;
    }
  }
  return { type, count: empty ? 0 : count + 1, depth: max };
}

/** Which line endings a text uses. */
export function lineEndings(text: string): 'LF' | 'CRLF' | 'CR' | 'mixed' | 'none' {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  const cr = (text.match(/\r/g) ?? []).length - crlf;
  const kinds = [crlf && 'CRLF', lf && 'LF', cr && 'CR'].filter(Boolean) as ('LF' | 'CRLF' | 'CR')[];
  return kinds.length === 0 ? 'none' : kinds.length > 1 ? 'mixed' : kinds[0];
}

/** How many lines a text has: one more than its line breaks. */
export function lineCount(text: string): number {
  let lines = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines++;
  return lines;
}

/** The headers people look for first, in this order; the others follow as the server sent them. */
const IMPORTANT = [
  'content-type', 'content-length', 'content-encoding', 'location', 'retry-after', 'www-authenticate',
  'x-seraph-loginreason', 'x-anodeid', 'x-confluence-cluster-node', 'x-arequestid', 'x-ausername', 'cache-control',
  'etag', 'last-modified', 'server-timing', 'set-cookie',
];

export function orderHeaders(headers: [string, string][]): [string, string][] {
  const rank = (name: string) => {
    const at = IMPORTANT.indexOf(name.toLowerCase());
    return at < 0 ? IMPORTANT.length : at;
  };
  return headers.map((h, i) => ({ h, i, r: rank(h[0]) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.h);
}

const header = (headers: [string, string][], ...names: string[]) => {
  for (const name of names) {
    const hit = headers.find(([k]) => k.toLowerCase() === name);
    if (hit) return hit[1];
  }
  return undefined;
};

const PROTOCOLS: Record<string, string> = { 'http/1.0': 'HTTP/1.0', 'http/1.1': 'HTTP/1.1', h2: 'HTTP/2', h3: 'HTTP/3' };

function statusCard(r: RunResult, reveal: boolean): StatCard {
  const info = statusInfo(r.status, r.statusText);
  const facts: StatFact[] = [{
    label: 'Status',
    value: r.status ? `${r.status} ${r.statusText || info.title}`.trim() : 'No answer',
    detail: info.text,
    tone: statusTone(r.status) as StatTone,
  }];
  if (r.sessionExpired) {
    facts.push({ label: 'Session', value: 'Expired', detail: 'The product answered as to someone not logged in: reload the page to log in again.', tone: 'warn' });
  }
  if (r.redirected && r.finalUrl) {
    facts.push({ label: 'Redirected', value: reveal ? r.finalUrl : hideUrlSecrets(r.finalUrl), detail: 'The browser followed a redirect; the answer came from here.', mono: true, tone: 'info' });
  }
  const charset = charsetUse(r.contentType);
  facts.push({ label: 'Content type', value: r.contentType.split(';')[0].trim() || 'None', mono: !!r.contentType });
  if (r.kind !== 'binary' && r.kind !== 'empty') {
    facts.push(!charset.named ? { label: 'Charset', value: 'UTF-8', detail: 'Not named by the server: read as UTF-8.' }
      : charset.known ? { label: 'Charset', value: charset.named }
        : { label: 'Charset', value: 'UTF-8', detail: `The server named ${charset.named}, which the browser does not know: read as UTF-8.`, tone: 'warn' });
  }
  return { id: 'status', title: 'Status', facts };
}

function timeCard(r: RunResult): StatCard {
  const t = r.timing;
  const facts: StatFact[] = [{ label: 'Total', value: formatMs(r.durationMs), detail: 'From Send until the whole body was read.' }];
  if (!t) {
    facts.push({ label: 'Breakdown', value: 'Not available', detail: 'The browser kept no timing entry for this request.' });
  } else {
    for (const bar of timingBars(t)) {
      facts.push({
        label: bar.label,
        value: formatMs(bar.ms),
        detail: bar.id === 'waiting' ? 'From the request sent to the first byte of the answer: mostly the server\'s own time.' : undefined,
      });
    }
    const protocol = t.protocol ? PROTOCOLS[t.protocol.toLowerCase()] ?? t.protocol : undefined;
    facts.push({ label: 'Connection', value: [t.reused ? 'Reused' : 'New', protocol].filter(Boolean).join(' · ') });
  }
  const server = t?.serverTiming ?? parseServerTiming(header(r.headers, 'server-timing') ?? '');
  for (const s of server) {
    facts.push({ label: `Server: ${s.name}`, value: s.dur !== undefined ? formatMs(s.dur) : '—', detail: s.desc });
  }
  return { id: 'time', title: 'Time', facts };
}

function sizeCard(r: RunResult): StatCard {
  const t = r.timing;
  const facts: StatFact[] = [{
    label: 'Body',
    value: formatBytes(r.size),
    detail: r.truncated ? 'Larger than the read limit: only its start was read.' : undefined,
    tone: r.truncated ? 'warn' : undefined,
  }];
  const encoding = header(r.headers, 'content-encoding');
  if (t && t.transferSize === 0 && (t.decodedBodySize ?? 0) > 0) {
    facts.push({ label: 'Transferred', value: 'From the browser\'s cache' });
  } else if (t?.encodedBodySize) {
    const ratio = t.decodedBodySize && t.encodedBodySize < t.decodedBodySize ? t.decodedBodySize / t.encodedBodySize : 0;
    facts.push({
      label: 'Transferred',
      value: formatBytes(t.encodedBodySize) + (encoding ? ` (${encoding})` : ''),
      detail: ratio >= 1.05 ? `${ratio.toFixed(1)}× smaller on the wire than the body.` : undefined,
    });
  } else if (encoding) {
    facts.push({ label: 'Compression', value: encoding });
  }
  if (r.requestBodyBytes) facts.push({ label: 'Request body', value: formatBytes(r.requestBodyBytes) });
  facts.push({ label: 'Response headers', value: String(r.headers.length) });
  return { id: 'size', title: 'Size', facts };
}

function serverCard(r: RunResult): StatCard | null {
  const facts: StatFact[] = [];
  const add = (label: string, value: string | undefined, detail?: string) => {
    if (value) facts.push({ label, value, detail, mono: true });
  };
  add('Node', header(r.headers, 'x-anodeid', 'x-confluence-cluster-node', 'x-node-id'), 'The cluster node that answered.');
  add('Request ID', header(r.headers, 'x-arequestid', 'atl-traceid', 'x-request-id', 'x-b3-traceid'),
    'The product\'s id of this request: its log lines carry it.');
  add('Answered as', header(r.headers, 'x-ausername'));
  const reason = header(r.headers, 'x-seraph-loginreason');
  if (reason) facts.push({ label: 'Login', value: reason, mono: true, tone: reason === 'OK' ? undefined : 'warn' });
  add('Server', header(r.headers, 'server'));
  return facts.length ? { id: 'server', title: 'Server', facts } : null;
}

function cachingCard(r: RunResult): StatCard | null {
  const facts: StatFact[] = [];
  for (const [label, name] of [['Cache-Control', 'cache-control'], ['ETag', 'etag'], ['Last-Modified', 'last-modified'],
    ['Age', 'age'], ['Expires', 'expires'], ['Vary', 'vary'], ['Pragma', 'pragma']] as const) {
    const value = header(r.headers, name);
    if (value) facts.push({ label, value, mono: true });
  }
  return facts.length ? { id: 'caching', title: 'Caching', facts } : null;
}

function bodyCard(r: RunResult): StatCard {
  if (r.kind === 'empty' || r.size === 0) return { id: 'body', title: 'Body', facts: [{ label: 'Body', value: 'None' }] };
  if (r.kind === 'binary' || r.text === undefined) {
    return { id: 'body', title: 'Body', facts: [{ label: 'Body', value: 'Binary', detail: 'Raw shows its first bytes; Download saves it.' }] };
  }
  const facts: StatFact[] = [];
  const shape = r.kind === 'json' && !r.truncated ? jsonShape(r.text) : null;
  if (shape) {
    facts.push({
      label: 'Top level',
      value: shape.type === 'array' ? `Array of ${shape.count!.toLocaleString()} item${shape.count === 1 ? '' : 's'}`
        : shape.type === 'object' ? `Object with ${shape.count!.toLocaleString()} key${shape.count === 1 ? '' : 's'}`
          : shape.type[0].toUpperCase() + shape.type.slice(1),
    });
    if (shape.depth) facts.push({ label: 'Nesting', value: `${shape.depth} level${shape.depth === 1 ? '' : 's'}` });
  }
  facts.push({ label: 'Characters', value: r.text.length.toLocaleString() });
  facts.push({ label: 'Lines as received', value: lineCount(r.text).toLocaleString() });
  const endings = lineEndings(r.text);
  if (endings !== 'none') facts.push({ label: 'Line endings', value: endings, tone: endings === 'mixed' ? 'warn' : undefined });
  return { id: 'body', title: 'Body', facts };
}

/** The Stats tab's cards: what a person looks for first about an answer, on one screen; credentials hidden unless `reveal`. */
export function responseStats(r: RunResult, reveal = false): StatCard[] {
  return [statusCard(r, reveal), timeCard(r), sizeCard(r), serverCard(r), cachingCard(r), bodyCard(r)]
    .filter((c): c is StatCard => c !== null);
}

/** The Stats tab as text: the request line (credentials hidden unless `reveal`), the cards, then the response's headers as received. */
export function statsText(r: RunResult, reveal = false): string {
  const cards = responseStats(r, reveal).map((c) => `${c.title}\n${c.facts
    .map((f) => `  ${f.label}: ${f.value}${f.detail ? ` (${f.detail})` : ''}\n`).join('')}`).join('\n');
  return `${r.method} ${shownUrl(r, reveal)}\n\n${cards}\nResponse headers\nHTTP ${r.status} ${r.statusText}\n${headerLines(r.headers)}`;
}
