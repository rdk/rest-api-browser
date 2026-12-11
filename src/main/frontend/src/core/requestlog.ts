import type { ResponseData } from './responsetext';

/** One application log entry of a request, as `GET /rest/restbrowser/1/log` returns it (credentials already hidden). */
export interface LogEntry {
  level: string;
  /** Epoch ms, or -1 when the line names no time. */
  time: number;
  text: string;
}

/** One answer of the log endpoint: a piece of the request's lines, and where to read on. */
export interface LogPage {
  request: string;
  node?: string;
  known: boolean;
  running?: boolean;
  done: boolean;
  file?: string;
  next?: number;
  matchedBy?: 'request-id' | 'thread-tag' | 'thread';
  entries?: LogEntry[];
  note?: string;
}

/** What the Log tab holds: every entry so far, where to read on, and whether more can come. */
export interface LogState {
  entries: LogEntry[];
  next?: number;
  done: boolean;
  known: boolean;
  running: boolean;
  node?: string;
  file?: string;
  matchedBy?: 'request-id' | 'thread-tag' | 'thread';
  notes: string[];
}

export type LogLevel = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';
export const LOG_LEVELS: readonly LogLevel[] = ['ERROR', 'WARN', 'INFO', 'DEBUG'];
/** How often the tab asks for more while the request's lines may still come. */
export const LOG_POLL_MS = 1000;
/** The tab stops asking after this many entries (the endpoint pages at 500 a piece). */
export const LOG_MAX_ENTRIES = 5000;

export const EMPTY_LOG: LogState = { entries: [], done: false, known: true, running: true, notes: [] };

export function logUrl(baseUrl: string, requestId: string, after?: number): string {
  const q = new URLSearchParams({ request: requestId });
  if (after !== undefined) q.set('after', String(after));
  return `${baseUrl.replace(/\/+$/, '')}/rest/restbrowser/1/log?${q}`;
}

/** The state with the next page added. A page that repeats a note already shown adds nothing to the notes. */
export function mergeLog(state: LogState, page: LogPage): LogState {
  const entries = state.entries.concat(page.entries ?? []);
  const capped = entries.length >= LOG_MAX_ENTRIES;
  const notes = page.note && !state.notes.includes(page.note) ? state.notes.concat(page.note) : state.notes;
  return {
    entries: capped ? entries.slice(0, LOG_MAX_ENTRIES) : entries,
    next: page.next ?? state.next,
    done: page.done || capped || !page.known,
    known: page.known,
    running: !!page.running,
    node: page.node ?? state.node,
    file: page.file ?? state.file,
    matchedBy: page.matchedBy ?? state.matchedBy,
    notes: capped && !notes.includes(CAPPED_NOTE) ? notes.concat(CAPPED_NOTE) : notes,
  };
}

const CAPPED_NOTE = `Only the first ${LOG_MAX_ENTRIES} entries are shown.`;

/** The level as one of the four the filter knows (anything finer than DEBUG counts as DEBUG; no level as INFO). */
export function levelOf(level: string): LogLevel {
  const l = level.toUpperCase();
  if (l === 'ERROR' || l === 'FATAL' || l === 'SEVERE') return 'ERROR';
  if (l === 'WARN' || l === 'WARNING') return 'WARN';
  if (l === 'DEBUG' || l === 'TRACE') return 'DEBUG';
  return 'INFO';
}

/** The entries at `min` or more severe. */
export function filterLog(entries: LogEntry[], min: LogLevel): LogEntry[] {
  const limit = LOG_LEVELS.indexOf(min);
  return limit === LOG_LEVELS.length - 1 ? entries : entries.filter((e) => LOG_LEVELS.indexOf(levelOf(e.level)) <= limit);
}

/** How many entries there are of each level. */
export function levelCounts(entries: LogEntry[]): Record<LogLevel, number> {
  const out: Record<LogLevel, number> = { ERROR: 0, WARN: 0, INFO: 0, DEBUG: 0 };
  for (const e of entries) out[levelOf(e.level)]++;
  return out;
}

/** The entries as the log has them, one after another: what Copy and Download take. */
export function logText(entries: LogEntry[]): string {
  return entries.map((e) => e.text).join('\n') + (entries.length ? '\n' : '');
}

/** How many lines an entry has as written, before any wrapping: the height the Log tab gives it until it is drawn. */
export function logLineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < text.length - 1; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** The cluster node that answered the request, from its response headers (Jira, Confluence), or undefined. */
export function answeringNode(r: Pick<ResponseData, 'headers'>): string | undefined {
  for (const [k, v] of r.headers) {
    const name = k.toLowerCase();
    if (name === 'x-anodeid' || name === 'x-confluence-cluster-node') return v.trim() || undefined;
  }
  return undefined;
}

/**
 * Why the log may be missing lines: the request was answered by another node than the one that read the log. Null
 * when the nodes agree or either is unknown.
 */
export function nodeMismatch(r: Pick<ResponseData, 'headers'>, state: Pick<LogState, 'node'>): string | null {
  const served = answeringNode(r);
  if (!served || !state.node || served === state.node) return null;
  return `The request was answered by node ${served}, but the log was read on node ${state.node}: each node has its own log. `
    + 'Send the request again (a load balancer may keep the session on one node), or read that node\'s log there.';
}

const MATCHED_BY: Record<string, string> = {
  'request-id': ', matched by the request\'s id',
  'thread-tag': ', matched by the id in its thread\'s name',
  thread: ', matched by its thread and time',
};

/** How the server picked the request's lines, for the status line; empty when it did not say or said something new. */
export function matchedByText(matchedBy: string | undefined): string {
  return (matchedBy && Object.hasOwn(MATCHED_BY, matchedBy) ? MATCHED_BY[matchedBy] : undefined) ?? '';
}

/** Parses the endpoint's answer, or throws with what went wrong. */
export function parseLogPage(json: unknown): LogPage {
  const o = json as Partial<LogPage> | null;
  if (!o || typeof o !== 'object' || typeof o.known !== 'boolean' || typeof o.done !== 'boolean') {
    throw new Error('The server answered with something other than log lines.');
  }
  const entries = Array.isArray(o.entries)
    ? o.entries.filter((e): e is LogEntry => !!e && typeof e.text === 'string').map((e) => ({
      level: typeof e.level === 'string' ? e.level : '',
      time: typeof e.time === 'number' ? e.time : -1,
      text: e.text,
    }))
    : [];
  return { ...o, entries } as LogPage;
}
