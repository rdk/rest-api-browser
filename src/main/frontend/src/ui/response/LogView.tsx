import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  EMPTY_LOG, filterLog, LOG_LEVELS, LOG_POLL_MS, levelCounts, levelOf, logText, logUrl, mergeLog, nodeMismatch, parseLogPage,
  type LogLevel, type LogState,
} from '../../core/requestlog';
import type { RunResult } from '../../core/responsetext';
import { tipProps } from '../../core/uitips';
import { CopyButton, download, plural } from '../bits';

/** At most this many entries are drawn; Copy and Download take them all. */
export const LOG_SHOWN_MAX = 1000;

const browserFetch: typeof fetch = (...a) => fetch(...a);

/** What was read for each answer, so switching tabs and back neither loses nor reads the lines again. */
const kept = new WeakMap<RunResult, LogState>();

const LEVEL_LABELS: Record<LogLevel, string> = {
  ERROR: 'Errors only',
  WARN: 'Warnings and errors',
  INFO: 'Info and above',
  DEBUG: 'All levels',
};

/**
 * The Log tab (system administrators): the application log lines this request wrote on the node that served it, read
 * by the plugin's log endpoint from where the log ended when the request started, while lines can still come. The
 * request was tagged with a random id when it was sent; the lines are those its thread wrote while it ran, or those
 * carrying the product's own id of it.
 */
export function LogView({ result, baseUrl, fetchFn = browserFetch }: {
  result: RunResult; baseUrl: string; fetchFn?: typeof fetch;
}) {
  const [state, setState] = useState<LogState>(() => kept.get(result) ?? EMPTY_LOG);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [min, setMin] = useState<LogLevel>('DEBUG');
  const [filter, setFilter] = useState('');
  const stateRef = useRef(state);
  stateRef.current = state;
  const id = result.requestId;

  useEffect(() => {
    if (!id) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const poll = async () => {
      const current = stateRef.current;
      if (current.done) return;
      try {
        const res = await fetchFn(logUrl(baseUrl, id, current.next), {
          headers: { Accept: 'application/json' },
          credentials: 'same-origin',
          signal: ctrl?.signal,
        });
        if (!live) return;
        if (res.status === 401 || res.status === 403) {
          throw new Error(res.status === 401 ? 'Your session has expired: reload the page to log in again.'
            : 'Only system administrators can read the log.');
        }
        if (!res.ok) throw new Error(`The log endpoint answered HTTP ${res.status}.`);
        const page = parseLogPage(await res.json());
        if (!live) return;
        const next = mergeLog(current, page);
        kept.set(result, next);
        stateRef.current = next;
        setState(next);
        setError(null);
        if (!next.done) timer = setTimeout(poll, LOG_POLL_MS);
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
      ctrl?.abort();
    };
  }, [id, baseUrl, result, fetchFn, attempt]);

  const counts = useMemo(() => levelCounts(state.entries), [state.entries]);
  const shown = useMemo(() => {
    const byLevel = filterLog(state.entries, min);
    const needle = filter.trim().toLowerCase();
    return needle ? byLevel.filter((e) => e.text.toLowerCase().includes(needle)) : byLevel;
  }, [state.entries, min, filter]);
  const mismatch = nodeMismatch(result, state);

  if (!id) {
    return <div class="rab-n-response-state rab-n-subtle">This request was not tagged for its log lines (only a system administrator's requests are).</div>;
  }
  const status = error ? null
    : !state.done ? (state.running ? 'Reading the log while the request runs…' : 'Waiting a few seconds for late lines…')
      : !state.known ? null
        : `${plural(state.entries.length, 'entry', 'entries')}${state.file ? ' from ' + state.file : ''}`
          + (state.matchedBy === 'request-id' ? ', matched by the request\'s id' : state.matchedBy === 'thread' ? ', matched by its thread and time' : '');

  return (
    <div class="rab-n-log" data-testid="log-view">
      <div class="rab-n-log-bar">
        <label class="rab-n-log-level">
          <span class="rab-n-sr">Show</span>
          <select value={min} data-testid="log-level" onChange={(e) => setMin((e.target as HTMLSelectElement).value as LogLevel)}>
            {LOG_LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABELS[l]}</option>)}
          </select>
        </label>
        <span class="rab-n-log-counts" aria-label="Entries by level">
          {LOG_LEVELS.filter((l) => counts[l] > 0).map((l) => (
            <span key={l} class={'rab-n-log-count level-' + l.toLowerCase()}>{counts[l]} {l.toLowerCase()}</span>
          ))}
        </span>
        <input type="search" class="rab-n-log-filter" placeholder="Filter lines" aria-label="Filter log lines" value={filter}
               data-testid="log-filter" onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
        <span class="rab-n-spacer" />
        <CopyButton label="Copy" testId="log-copy" disabled={!shown.length} text={() => logText(shown)}
                    tip={{ title: 'Copy', body: shown.length ? `Copy the ${plural(shown.length, 'entry', 'entries')} shown.` : 'No lines to copy.', tone: shown.length ? undefined : 'warn' }} />
        <button type="button" class="rab-n-button" data-testid="log-download" disabled={!shown.length}
                {...tipProps({ title: 'Download', body: 'Save the entries shown as request.log.' })}
                onClick={() => download(new Blob([logText(shown)], { type: 'text/plain' }), 'request.log')}>
          Download
        </button>
      </div>
      {status && (
        <div class="rab-n-log-status" role="status" data-testid="log-status">
          {!state.done && <span class="rab-n-spinner" aria-hidden="true" />} {status}
        </div>
      )}
      {error && (
        <div class="rab-n-headers-note is-error" role="alert" data-testid="log-error">
          {error}{' '}
          <button type="button" class="rab-n-link" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      )}
      {mismatch && <div class="rab-n-banner" data-testid="log-node-mismatch">{mismatch}</div>}
      {state.notes.map((n) => <div key={n} class="rab-n-headers-note" data-testid="log-note">{n}</div>)}
      {state.done && state.known && !state.entries.length && !error && (
        <div class="rab-n-response-state rab-n-subtle" data-testid="log-empty">The request wrote no log lines.</div>
      )}
      {shown.length > 0 && (
        <div class="rab-n-log-entries" tabIndex={0} aria-label="Log entries" data-testid="log-entries">
          {shown.slice(0, LOG_SHOWN_MAX).map((e, i) => (
            <pre key={i} class={'rab-n-log-entry level-' + levelOf(e.level).toLowerCase()}>{e.text}</pre>
          ))}
          {shown.length > LOG_SHOWN_MAX && (
            <div class="rab-n-headers-note">The first {LOG_SHOWN_MAX} of {shown.length} entries are shown; Copy and Download take them all.</div>
          )}
        </div>
      )}
      {state.entries.length > 0 && !shown.length && (
        <div class="rab-n-response-state rab-n-subtle">No entry matches the filter.</div>
      )}
    </div>
  );
}
