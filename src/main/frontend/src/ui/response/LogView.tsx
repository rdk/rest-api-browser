import type { ComponentChildren } from 'preact';
import { memo } from 'preact/compat';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { fetchClassSearch } from '../../core/codeintel';
import { findQueryOf, findTextOf, logSpans, pickLogClass, type LogSpan, type LogSpanKind } from '../../core/logjava';
import {
  EMPTY_LOG, filterLog, LOG_LEVELS, LOG_POLL_MS, levelCounts, levelOf, logLineCount, logText, logUrl, matchedByText, mergeLog, nodeMismatch,
  parseLogPage, type LogEntry, type LogLevel, type LogState,
} from '../../core/requestlog';
import type { RunResult } from '../../core/responsetext';
import type { OpenTabRequest } from '../../core/sourcetabs';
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

/** The colours of the Java in a log entry: the decompiler's, plus quieter ones for packages and what a frame adds. */
const KIND_CLASS: Record<LogSpanKind, string> = {
  kw: 'rab-n-jc-kw',
  pkg: 'rab-n-log-pkg',
  type: 'rab-n-jc-type',
  exc: 'rab-n-jc-type rab-n-log-exc',
  method: 'rab-n-jc-member',
  punct: 'rab-n-jc-punct',
  file: 'rab-n-log-dim',
  num: 'rab-n-jc-num',
  dim: 'rab-n-log-dim',
};

/** Each entry's spans, made once: the tab draws the same entries again on every page the log endpoint adds. */
const spansOf = new WeakMap<LogEntry, LogSpan[]>();
function spansFor(entry: LogEntry): LogSpan[] {
  let spans = spansOf.get(entry);
  if (!spans) spansOf.set(entry, spans = logSpans(entry.text));
  return spans;
}

/**
 * Each entry's key and line count. The key keeps an entry on its own element when the filter changes, so the height
 * the browser remembers for an element off screen is that entry's; the line count is the height of one never drawn.
 */
const metaOf = new WeakMap<LogEntry, { key: number; lines: number }>();
let nextKey = 0;
function metaFor(entry: LogEntry): { key: number; lines: number } {
  let m = metaOf.get(entry);
  if (!m) metaOf.set(entry, m = { key: nextKey++, lines: logLineCount(entry.text) });
  return m;
}

const LINK = '[data-log-link]';

function piece(s: LogSpan, key?: number) {
  return s.kind ? <span key={key} class={KIND_CLASS[s.kind]}>{s.text}</span> : s.text;
}

/**
 * One span of an entry. A link is a `role=button` span, as in the decompiled source: the entries keep one tab stop
 * among their links (`LogView` moves it), and the clicks and keys are handled by the entries' box. A class named in
 * full carries `data-class-ref`, so it gets the class card on hover like every other class name.
 */
function LogSpanView({ span, links }: { span: LogSpan; links: boolean }) {
  if (!span.parts) return <>{piece(span)}</>;
  const inner = span.parts.map((p, i) => piece(p, i));
  const l = span.link;
  if (!l || !links) return <span class="rab-n-log-name">{inner}</span>;
  if (l.kind === 'class') {
    return (
      <LinkSpan attrs={{ 'data-class-ref': l.fqcn, 'data-class-candidates': l.fqcn, 'data-log-line': l.line, 'data-log-method': l.method }}>
        {inner}
      </LinkSpan>
    );
  }
  if (l.kind === 'find') {
    return (
      <LinkSpan attrs={{
        'data-log-find': l.written,
        ...tipProps({ title: 'Find the class', body: `The log shortened this name. Click to look up ${l.written} and open it in the decompiler.` }),
      }}>
        {inner}
      </LinkSpan>
    );
  }
  return (
    <LinkSpan attrs={{
      'data-log-package': l.name,
      ...tipProps({ title: 'Classes in this package', body: 'Opens the decompiler window\'s class search with this package typed in.' }),
    }}>
      {inner}
    </LinkSpan>
  );
}

function LinkSpan({ attrs, children }: { attrs: Record<string, string | number | undefined>; children: ComponentChildren }) {
  return <span role="button" tabIndex={-1} class="rab-n-jc-link rab-n-log-ref" data-log-link="" {...attrs}>{children}</span>;
}

const LogEntryText = memo(function LogEntryText({ entry, links }: { entry: LogEntry; links: boolean }) {
  return <>{spansFor(entry).map((s, i) => <LogSpanView key={i} span={s} links={links} />)}</>;
});

/**
 * The Log tab (system administrators): the application log lines this request wrote on the node that served it, read
 * by the plugin's log endpoint from where the log ended when the request started, while lines can still come. The
 * request was tagged with a random id when it was sent; the lines are those its thread wrote while it ran, or those
 * carrying the product's own id of it.
 */
export function LogView({ result, baseUrl, fetchFn = browserFetch, onOpenClass, onSearchClass }: {
  result: RunResult; baseUrl: string; fetchFn?: typeof fetch;
  /** Opens a class the log names in the decompiler window; without it the Java is coloured but not linked. */
  onOpenClass?: (req: OpenTabRequest) => void;
  /** Opens the decompiler window's class search with this text typed in (a package, a name it cannot find alone). */
  onSearchClass?: (text: string) => void;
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

  const entriesRef = useRef<HTMLDivElement>(null);
  const rovingRef = useRef<HTMLElement | null>(null);
  const liveRef = useRef(true);
  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
    };
  }, []);
  const finding = useRef(new Set<string>());
  const links = !!onOpenClass;

  // One tab stop among the links: the one last focused while it is shown, else the first. Set before the paint, so
  // drawn links always have one.
  useLayoutEffect(() => {
    const all = entriesRef.current?.querySelectorAll<HTMLElement>(LINK);
    if (!all?.length) return;
    const keep = rovingRef.current && rovingRef.current.isConnected && entriesRef.current!.contains(rovingRef.current)
      ? rovingRef.current : all[0];
    all.forEach((el) => {
      el.tabIndex = el === keep ? 0 : -1;
    });
    rovingRef.current = keep;
  }, [shown, links]);

  // A name the log shortened: the class search finds it, and when it finds no single class the user picks.
  const find = async (el: HTMLElement, written: string) => {
    if (finding.current.has(written)) return;
    finding.current.add(written);
    el.setAttribute('aria-busy', 'true');
    let picked: ReturnType<typeof pickLogClass> = null;
    try {
      const res = await fetchClassSearch(baseUrl, { query: findQueryOf(written), limit: 100 }, fetchFn);
      picked = pickLogClass(written, res.results ?? []);
    } catch {
      picked = null;
    } finally {
      finding.current.delete(written);
      el.removeAttribute('aria-busy');
    }
    if (!liveRef.current) return;
    if (picked) onOpenClass?.({ target: picked.fqcn, candidates: [picked.fqcn], fromBundle: picked.bundleId });
    else onSearchClass?.(findTextOf(written));
  };

  const activate = (el: HTMLElement) => {
    const fqcn = el.getAttribute('data-class-ref');
    if (fqcn) {
      const line = Number(el.getAttribute('data-log-line')) || undefined;
      onOpenClass?.({
        target: fqcn,
        candidates: [fqcn],
        focusMethod: el.getAttribute('data-log-method') || undefined,
        ...(line ? { focusLine: line, focusLineOrigin: 'bytecode' as const } : {}),
      });
      return;
    }
    const pkg = el.getAttribute('data-log-package');
    if (pkg) {
      onSearchClass?.(pkg + '.');
      return;
    }
    const written = el.getAttribute('data-log-find');
    if (written) void find(el, written);
  };

  const linkOf = (e: Event) => (e.target as HTMLElement | null)?.closest?.(LINK) as HTMLElement | null;
  const onEntriesClick = (e: MouseEvent) => {
    const link = linkOf(e);
    // A drag that selects text ends with a click: copying a frame must not open it.
    if (!link || !(window.getSelection()?.isCollapsed ?? true)) return;
    activate(link);
  };
  const onEntriesKeyDown = (e: KeyboardEvent) => {
    const link = linkOf(e);
    if (!link || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activate(link);
      return;
    }
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!dir) return;
    const all = [...(entriesRef.current?.querySelectorAll<HTMLElement>(LINK) ?? [])];
    const next = all[all.indexOf(link) + dir];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };
  const onEntriesFocusIn = (e: FocusEvent) => {
    const link = linkOf(e);
    if (!link || link === rovingRef.current) return;
    if (rovingRef.current) rovingRef.current.tabIndex = -1;
    link.tabIndex = 0;
    rovingRef.current = link;
  };

  if (!id) {
    return <div class="rab-n-response-state rab-n-subtle">This request was not tagged for its log lines (only a system administrator's requests are).</div>;
  }
  const status = error ? null
    : !state.done ? (state.running ? 'Reading the log while the request runs…' : 'Waiting a few seconds for late lines…')
      : !state.known ? null
        : `${plural(state.entries.length, 'entry', 'entries')}${state.file ? ' from ' + state.file : ''}`
          + matchedByText(state.matchedBy);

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
        <div ref={entriesRef} class="rab-n-log-entries" tabIndex={0} aria-label="Log entries" data-testid="log-entries"
             onClick={links ? onEntriesClick : undefined} onKeyDown={links ? onEntriesKeyDown : undefined}
             onFocusIn={links ? onEntriesFocusIn : undefined}>
          {shown.slice(0, LOG_SHOWN_MAX).map((e) => {
            const m = metaFor(e);
            return (
              <pre key={m.key} class={'rab-n-log-entry level-' + levelOf(e.level).toLowerCase()}
                   style={{ '--rab-log-lines': m.lines } as Record<string, number>}><LogEntryText entry={e} links={links} /></pre>
            );
          })}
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
