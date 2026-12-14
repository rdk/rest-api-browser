import { toCurl } from '../request';
import { formatBytes } from '../responsestats';
import type { RunResult } from '../responsetext';
import { safeDecode, shellQuote } from '../../lib/text';
import { base64Of, DATA_CAP, exchangeOf, fence, psQuote, TEXT_CAP, type Exchange, type ExportOptions } from './exchange';

export type ExportFormatId = 'har' | 'http' | 'markdown' | 'json' | 'curl' | 'httpie' | 'powershell' | 'python' | 'fetch' | 'rab';

/** An export, ready to copy or save: its text in parts (never joined unless copied), its size and file. */
export interface ExportOutput {
  parts: string[];
  size: number;
  mime: string;
  name: string;
  notes: string[];
}

export interface ExportFormat {
  id: ExportFormatId;
  label: string;
  group: 'exchange' | 'command';
  description: string;
}

export const EXPORT_FORMATS: ExportFormat[] = [
  { id: 'har', label: 'HAR', group: 'exchange', description: 'HAR 1.2: opens in browser dev tools, Postman and Insomnia.' },
  { id: 'http', label: 'HTTP message', group: 'exchange', description: 'The request and the answer as raw HTTP text.' },
  { id: 'markdown', label: 'Markdown', group: 'exchange', description: 'For a ticket or an AI agent: request line, status, chosen headers, bodies in fenced blocks.' },
  { id: 'json', label: 'JSON', group: 'exchange', description: 'The whole exchange as one JSON document: request, answer, timings, node.' },
  { id: 'curl', label: 'curl', group: 'command', description: 'The request as a curl command (a Personal Access Token in $PAT).' },
  { id: 'httpie', label: 'HTTPie', group: 'command', description: 'The request as an HTTPie command (a Personal Access Token in $PAT).' },
  { id: 'powershell', label: 'PowerShell', group: 'command', description: 'The request with Invoke-RestMethod (a Personal Access Token in $env:PAT).' },
  { id: 'python', label: 'Python', group: 'command', description: 'The request with Python requests (a Personal Access Token in the PAT environment variable).' },
  { id: 'fetch', label: 'JavaScript', group: 'command', description: 'The request with fetch(), for the browser console on a page of the product (your session).' },
  { id: 'rab', label: 'rab.py', group: 'command', description: 'rab.py context for this request: the operation, its DTOs and handler, for an agent.' },
];

interface Body {
  text?: string;
  base64?: string;
  cut: boolean;
  /** A binary body left out (too big, or in a text format). */
  omitted: boolean;
}

/** The answer's body for a format: text up to `cap` characters; binary as base64 up to `cap` bytes when allowed. */
async function bodyOf(ex: Exchange, result: RunResult, cap: number, binary: boolean): Promise<Body> {
  if (result.size === 0) return { cut: false, omitted: false };
  const text = ex.responseText;
  if (text !== undefined) {
    return { text: text.length > cap ? text.slice(0, cap) : text, cut: text.length > cap, omitted: false };
  }
  if (binary && result.blob && result.size <= cap) return { base64: await base64Of(result.blob, cap), cut: false, omitted: false };
  return { cut: false, omitted: true };
}

function bodyNotes(body: Body, ex: Exchange, result: RunResult, cap: number): string[] {
  const notes: string[] = [];
  if (body.cut) notes.push(`The answer's body is cut at ${formatBytes(cap)} here (it has ${ex.responseText!.length.toLocaleString()} characters).`);
  if (body.omitted) notes.push(`The answer's binary body (${formatBytes(result.size)}) is left out${result.size > cap ? ': too big for this format' : ': this format holds text only'}.`);
  return notes;
}

const out = (parts: string[], mime: string, name: string, notes: string[]): ExportOutput =>
  ({ parts, size: parts.reduce((n, p) => n + p.length, 0), mime, name, notes });

const isoOf = (t?: number) => new Date(t ?? Date.now()).toISOString();

/** A form value decoded, or as written when it is not valid percent-encoding. */
const formDecode = (s: string) => safeDecode(s, true);

function queryOf(url: string): { name: string; value: string }[] {
  const q = url.indexOf('?');
  if (q < 0) return [];
  return url.slice(q + 1).split('#')[0].split('&').filter(Boolean).map((pair) => {
    const eq = pair.indexOf('=');
    return { name: formDecode(eq < 0 ? pair : pair.slice(0, eq)), value: eq < 0 ? '' : formDecode(pair.slice(eq + 1)) };
  });
}

const httpVersion = (ex: Exchange) => ({ h2: 'HTTP/2', h3: 'HTTP/3', 'http/1.0': 'HTTP/1.0' } as Record<string, string>)[ex.timing?.protocol?.toLowerCase() ?? ''] ?? 'HTTP/1.1';

async function har(ex: Exchange, result: RunResult): Promise<ExportOutput> {
  const body = await bodyOf(ex, result, DATA_CAP, true);
  const notes = [...ex.notes, ...bodyNotes(body, ex, result, DATA_CAP)];
  const r = ex.request;
  const t = ex.timing;
  const postData = r.bodyKind === 'multipart'
    ? { mimeType: 'multipart/form-data', params: (r.parts ?? []).map((p) => (p.fileName !== undefined
      ? { name: p.name, fileName: p.fileName, contentType: p.type ?? '' }
      : { name: p.name, value: p.value ?? '' })) }
    : r.body !== undefined ? { mimeType: r.contentType ?? '', text: r.body } : undefined;
  const content: Record<string, unknown> = { size: result.size, mimeType: ex.contentType };
  if (body.text !== undefined) content.text = body.text;
  if (body.base64 !== undefined) {
    content.text = body.base64;
    content.encoding = 'base64';
  }
  if (body.cut || ex.truncated) content.comment = 'Cut: see the entry\'s comment.';
  const doc = {
    log: {
      version: '1.2',
      creator: { name: 'REST API Browser', version: '1' },
      entries: [{
        startedDateTime: isoOf(ex.startedAt),
        time: Math.round(ex.durationMs * 10) / 10,
        request: {
          method: ex.method,
          url: ex.url,
          httpVersion: httpVersion(ex),
          cookies: [],
          headers: ex.requestHeaders.map(([name, value]) => ({ name, value })),
          queryString: queryOf(ex.url),
          ...(postData ? { postData } : {}),
          headersSize: -1,
          bodySize: result.requestBodyBytes ?? 0,
        },
        response: {
          status: ex.status,
          statusText: ex.statusText,
          httpVersion: httpVersion(ex),
          cookies: [],
          headers: ex.responseHeaders.map(([name, value]) => ({ name, value })),
          content,
          redirectURL: ex.responseHeaders.find(([k]) => k.toLowerCase() === 'location')?.[1] ?? '',
          headersSize: -1,
          bodySize: t?.encodedBodySize ?? -1,
        },
        cache: {},
        timings: t
          ? { blocked: t.queued, dns: t.dns || -1, connect: t.connect || -1, ssl: t.tls || -1, send: 0, wait: t.waiting, receive: t.download }
          : { send: 0, wait: Math.round(ex.durationMs * 10) / 10, receive: 0 },
        ...(notes.length ? { comment: notes.join(' ') } : {}),
      }],
    },
  };
  return out([JSON.stringify(doc, null, 2) + '\n'], 'application/json', 'exchange.har', notes);
}

const headerBlock = (headers: [string, string][]) => headers.map(([k, v]) => `${k}: ${v}\n`).join('');

/** The request's body as text for the text formats: as sent, or the multipart parts described. */
function requestBodyText(ex: Exchange): string | undefined {
  const r = ex.request;
  if (r.bodyKind === 'multipart') {
    return (r.parts ?? []).map((p) => (p.fileName !== undefined
      ? `# part ${p.name}: file ${p.fileName}${p.type ? `, ${p.type}` : ''}${p.size !== undefined ? `, ${formatBytes(p.size)}` : ''} (contents not kept)`
      : `# part ${p.name}: ${p.value ?? ''}`)).join('\n');
  }
  return r.body;
}

async function httpMessage(ex: Exchange, result: RunResult): Promise<ExportOutput> {
  const body = await bodyOf(ex, result, TEXT_CAP, false);
  const notes = [...ex.notes, ...bodyNotes(body, ex, result, TEXT_CAP)];
  const u = new URL(ex.url);
  const parts = [
    notes.map((n) => `# ${n}\n`).join(''),
    `${ex.method} ${u.pathname}${u.search} ${httpVersion(ex)}\nHost: ${u.host}\n${headerBlock(ex.requestHeaders)}`,
  ];
  const reqBody = requestBodyText(ex);
  if (reqBody !== undefined) parts.push(`\n${reqBody}\n`);
  parts.push(`\n${httpVersion(ex)} ${ex.status} ${ex.statusText}\n${headerBlock(ex.responseHeaders)}`);
  if (body.text !== undefined) parts.push('\n', body.text, body.text.endsWith('\n') ? '' : '\n');
  else if (body.omitted) parts.push(`\n# [binary body, ${formatBytes(result.size)}, left out]\n`);
  return out(parts, 'text/plain', 'exchange.http', notes);
}

const MARKDOWN_HEADERS = ['content-type', 'content-length', 'content-encoding', 'location', 'retry-after', 'www-authenticate',
  'x-seraph-loginreason', 'x-anodeid', 'x-confluence-cluster-node', 'x-arequestid', 'cache-control', 'etag'];

const langOf = (contentType: string) => {
  const t = contentType.toLowerCase();
  return t.includes('json') ? 'json' : t.includes('xml') ? 'xml' : t.includes('html') ? 'html' : '';
};

async function markdown(ex: Exchange, result: RunResult): Promise<ExportOutput> {
  const body = await bodyOf(ex, result, TEXT_CAP, false);
  const notes = [...ex.notes, ...bodyNotes(body, ex, result, TEXT_CAP)];
  const u = new URL(ex.url);
  const lines = [`## ${ex.method} ${u.pathname}${u.search} → ${ex.status} ${ex.statusText}`.trimEnd(), ''];
  lines.push(`- URL: \`${ex.url}\``);
  lines.push(`- Sent: ${isoOf(ex.startedAt)}, took ${Math.round(ex.durationMs)} ms`);
  if (ex.node) lines.push(`- Node: \`${ex.node}\``);
  if (ex.requestId) lines.push(`- Request ID: \`${ex.requestId}\``);
  for (const n of notes) lines.push(`- Note: ${n}`);
  const block = (title: string, text: string, lang = '') => {
    const f = fence(text);
    lines.push('', `### ${title}`, '', f + lang, text.endsWith('\n') ? text.slice(0, -1) : text, f);
  };
  if (ex.requestHeaders.length) block('Request headers', headerBlock(ex.requestHeaders), 'http');
  const reqBody = requestBodyText(ex);
  if (reqBody !== undefined) block('Request body', reqBody, langOf(ex.request.contentType ?? ''));
  const chosen = ex.responseHeaders.filter(([k]) => MARKDOWN_HEADERS.includes(k.toLowerCase()));
  if (chosen.length) block('Response headers', headerBlock(chosen), 'http');
  const head = lines.join('\n') + '\n';
  if (body.text === undefined) {
    const tail = body.omitted ? `\n### Response body\n\nBinary, ${formatBytes(result.size)}: left out.\n` : '';
    return out([head + tail], 'text/markdown', 'exchange.md', notes);
  }
  const f = fence(body.text);
  return out([head, `\n### Response body\n\n${f}${langOf(ex.contentType)}\n`, body.text, `${body.text.endsWith('\n') ? '' : '\n'}${f}\n`],
    'text/markdown', 'exchange.md', notes);
}

async function jsonBundle(ex: Exchange, result: RunResult): Promise<ExportOutput> {
  const body = await bodyOf(ex, result, DATA_CAP, true);
  const notes = [...ex.notes, ...bodyNotes(body, ex, result, DATA_CAP)];
  const r = ex.request;
  const doc = {
    request: {
      method: ex.method,
      url: ex.url,
      headers: ex.requestHeaders,
      pathParams: r.pathParams,
      query: queryOf(ex.url).map((q) => [q.name, q.value]),
      ...(r.contentType ? { contentType: r.contentType } : {}),
      bodyKind: r.bodyKind,
      ...(r.body !== undefined ? { body: r.body } : {}),
      ...(r.parts ? { parts: r.parts } : {}),
    },
    response: {
      status: ex.status,
      statusText: ex.statusText,
      headers: ex.responseHeaders,
      contentType: ex.contentType,
      size: ex.size,
      truncated: ex.truncated,
      ...(body.text !== undefined ? { body: body.text } : {}),
      ...(body.base64 !== undefined ? { body: body.base64, bodyEncoding: 'base64' } : {}),
    },
    startedAt: isoOf(ex.startedAt),
    durationMs: Math.round(ex.durationMs * 10) / 10,
    ...(ex.timing ? { timing: ex.timing } : {}),
    ...(ex.node ? { node: ex.node } : {}),
    ...(ex.requestId ? { requestId: ex.requestId } : {}),
    notes,
  };
  return out([JSON.stringify(doc, null, 2) + '\n'], 'application/json', 'exchange.json', notes);
}

// ---- commands: the request only ----

const hasAuth = (ex: Exchange) => ex.requestHeaders.some(([k]) => k.toLowerCase() === 'authorization');
const contentTypeOf = (ex: Exchange) => ex.requestHeaders.find(([k]) => k.toLowerCase() === 'content-type')?.[1];

function commandBody(ex: Exchange): { body?: string; notes: string[] } {
  const b = ex.request.body;
  if (b === undefined) return { notes: [] };
  return b.length > TEXT_CAP
    ? { body: b.slice(0, TEXT_CAP), notes: [`The request body is cut at ${formatBytes(TEXT_CAP)} here.`] }
    : { body: b, notes: [] };
}

function curl(ex: Exchange): ExportOutput {
  const { body, notes } = commandBody(ex);
  let reqBody: string | FormData | undefined = body;
  if (ex.request.bodyKind === 'multipart' && typeof FormData !== 'undefined') {
    const fd = new FormData();
    for (const p of ex.request.parts ?? []) {
      if (p.fileName !== undefined) fd.append(p.name, new Blob([], { type: p.type ?? '' }), p.fileName || 'file');
      else fd.append(p.name, p.value ?? '');
    }
    reqBody = fd;
  }
  const headers = Object.fromEntries(ex.requestHeaders);
  const text = toCurl({ method: ex.method, url: ex.url, headers, body: reqBody }, 'pat');
  return out([text + '\n'], 'text/plain', 'request.sh', [...ex.notes, ...notes]);
}

/**
 * One HTTPie request item ("Name:value", "field=value", "field@file"): a backslash before every character HTTPie
 * reads as a separator (= : @ ;) and before a backslash, in the name and the value, so neither is read as another
 * kind of item ("a==b" would be a query parameter, "x:=1" JSON).
 */
export function httpieItem(name: string, separator: ':' | '=' | '@', value: string): string {
  const esc = (s: string) => s.replace(/[\\=:@;]/g, '\\$&');
  // "Name:" with nothing after it removes a header: an empty one is "Name;"
  return separator === ':' && value === '' ? esc(name) + ';' : esc(name) + separator + esc(value);
}

/** An HTTP method as a shell word: as it is when it is a plain token, else quoted. */
const shellMethod = (method: string) => (/^[A-Za-z][A-Za-z0-9-]*$/.test(method) ? method : shellQuote(method));

function httpie(ex: Exchange): ExportOutput {
  const { body, notes } = commandBody(ex);
  const args = ['http', '--ignore-stdin'];
  if (!hasAuth(ex)) args.push('-A', 'bearer', '-a', '"$PAT"');
  const r = ex.request;
  if (r.bodyKind === 'multipart') args.push('--multipart');
  // a text or form body goes as sent, with its Content-Type: no item syntax to get wrong
  if ((r.bodyKind === 'text' || r.bodyKind === 'form') && body !== undefined) args.push('--raw', shellQuote(body));
  args.push(shellMethod(ex.method), shellQuote(ex.url));
  for (const [k, v] of ex.requestHeaders) {
    if (r.bodyKind === 'multipart' && k.toLowerCase() === 'content-type') continue;
    args.push(shellQuote(httpieItem(k, ':', v)));
  }
  for (const p of r.parts ?? []) {
    args.push(shellQuote(p.fileName !== undefined ? httpieItem(p.name, '@', p.fileName || 'file') : httpieItem(p.name, '=', p.value ?? '')));
  }
  return out([args.join(' ') + '\n'], 'text/plain', 'request.sh', [...ex.notes, ...notes]);
}

function powershell(ex: Exchange): ExportOutput {
  const { body, notes } = commandBody(ex);
  const ct = contentTypeOf(ex);
  const headers = ex.requestHeaders.filter(([k]) => k.toLowerCase() !== 'content-type').map(([k, v]) => `  ${psQuote(k)} = ${psQuote(v)}`);
  if (!hasAuth(ex)) headers.push('  \'Authorization\' = "Bearer $env:PAT"');
  const lines = ['$headers = @{', ...headers, '}'];
  const call = [`Invoke-RestMethod -Method ${psQuote(ex.method)} -Uri ${psQuote(ex.url)} -Headers $headers`];
  const r = ex.request;
  if (r.bodyKind === 'multipart') {
    lines.push('$form = @{', ...(r.parts ?? []).map((p) => `  ${psQuote(p.name)} = ${p.fileName !== undefined ? `Get-Item ${psQuote(p.fileName || 'file')}` : psQuote(p.value ?? '')}`), '}');
    call.push('-Form $form');
  } else if (body !== undefined) {
    if (ct) call.push(`-ContentType ${psQuote(ct)}`);
    call.push(`-Body ${psQuote(body)}`);
  }
  return out([lines.join('\n') + '\n' + call.join(' ') + '\n'], 'text/plain', 'request.ps1', [...ex.notes, ...notes]);
}

const py = (s: string) => JSON.stringify(s);

function python(ex: Exchange): ExportOutput {
  const { body, notes } = commandBody(ex);
  const r = ex.request;
  const headers = ex.requestHeaders
    .filter(([k]) => !(r.bodyKind === 'multipart' && k.toLowerCase() === 'content-type'))
    .map(([k, v]) => `        ${py(k)}: ${py(v)},`);
  if (!hasAuth(ex)) headers.push('        "Authorization": "Bearer " + os.environ["PAT"],');
  const args = [`    ${py(ex.method)},`, `    ${py(ex.url)},`, '    headers={', ...headers, '    },'];
  if (r.bodyKind === 'multipart') {
    const fields = (r.parts ?? []).filter((p) => p.fileName === undefined);
    const files = (r.parts ?? []).filter((p) => p.fileName !== undefined);
    if (fields.length) args.push(`    data={${fields.map((p) => `${py(p.name)}: ${py(p.value ?? '')}`).join(', ')}},`);
    if (files.length) args.push(`    files={${files.map((p) => `${py(p.name)}: open(${py(p.fileName || 'file')}, "rb")`).join(', ')}},`);
  } else if (body !== undefined) {
    args.push(`    data=${py(body)}.encode("utf-8"),`);
  }
  const text = ['import os', '', 'import requests', '', 'response = requests.request(', ...args, ')',
    'print(response.status_code)', 'print(response.text)', ''].join('\n');
  return out([text], 'text/x-python', 'request.py', [...ex.notes, ...notes]);
}

function fetchJs(ex: Exchange): ExportOutput {
  const { body, notes } = commandBody(ex);
  const r = ex.request;
  const js = (s: string) => JSON.stringify(s);
  const lines = ['// In the browser console, on a page of the product where you are logged in.'];
  const headers = ex.requestHeaders
    .filter(([k]) => !(r.bodyKind === 'multipart' && k.toLowerCase() === 'content-type'))
    .map(([k, v]) => `    ${js(k)}: ${js(v)},`);
  let bodyExpr: string | undefined;
  if (r.bodyKind === 'multipart') {
    lines.push('const body = new FormData();');
    for (const p of r.parts ?? []) {
      lines.push(p.fileName !== undefined
        ? `body.append(${js(p.name)}, new File([/* the file's contents */], ${js(p.fileName || 'file')}));`
        : `body.append(${js(p.name)}, ${js(p.value ?? '')});`);
    }
    bodyExpr = 'body';
  } else if (body !== undefined) {
    bodyExpr = js(body);
  }
  lines.push(`const response = await fetch(${js(new URL(ex.url).pathname + new URL(ex.url).search)}, {`, `  method: ${js(ex.method)},`,
    '  headers: {', ...headers, '  },');
  if (bodyExpr) lines.push(`  body: ${bodyExpr},`);
  lines.push('  credentials: "same-origin",', '});', 'console.log(response.status, await response.text());', '');
  return out([lines.join('\n')], 'text/javascript', 'request.js', [...ex.notes, ...notes]);
}

function rab(ex: Exchange, options: ExportOptions): ExportOutput {
  const base = /^https?:/i.test(options.baseUrl) ? options.baseUrl : options.origin.replace(/\/+$/, '') + options.baseUrl;
  const u = new URL(ex.url);
  const text = [
    '# Needs RAB_TOKEN (a Personal Access Token), or RAB_USER and RAB_PASSWORD.',
    `python rab.py --url ${shellQuote(base)} context --url ${shellQuote(u.pathname + u.search)} --method ${shellMethod(ex.method)}`,
    '',
  ].join('\n');
  return out([text], 'text/plain', 'rab.sh', ex.notes);
}

/** Builds one format's output for a result. */
export async function buildExport(id: ExportFormatId, result: RunResult, options: ExportOptions): Promise<ExportOutput> {
  const ex = exchangeOf(result, options);
  switch (id) {
    case 'har': return har(ex, result);
    case 'http': return httpMessage(ex, result);
    case 'markdown': return markdown(ex, result);
    case 'json': return jsonBundle(ex, result);
    case 'curl': return curl(ex);
    case 'httpie': return httpie(ex);
    case 'powershell': return powershell(ex);
    case 'python': return python(ex);
    case 'fetch': return fetchJs(ex);
    case 'rab': return rab(ex, options);
  }
}

/** The first lines of an output, for the preview: never the whole of a big export. */
export function previewOf(output: ExportOutput, maxChars = 16 * 1024, maxLines = 200): { text: string; more: boolean } {
  let text = '';
  for (const p of output.parts) {
    text += p.slice(0, maxChars - text.length);
    if (text.length >= maxChars) break;
  }
  const lines = text.split('\n');
  const cut = lines.length > maxLines ? lines.slice(0, maxLines).join('\n') : text;
  return { text: cut, more: cut.length < output.size };
}
