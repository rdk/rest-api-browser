import { moduleReason, statusTone } from '../core/explain';
import type { Module, Operation, Summary } from '../core/types';
import { MethodBadge, plural } from './bits';
import type { HistoryEntry } from './userstore';

export interface RecentRequestItem {
  entry: HistoryEntry;
  op: Operation;
  module?: Module;
}

function formatAgo(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return '<1m ago';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

export function Welcome({ summary, missing, indexing, linkWaiting, linkStarting, linkFailure, onStart, recent, onSelectRecent }: {
  summary: Summary | null; missing: boolean; indexing: boolean; linkWaiting?: Module; linkStarting: boolean;
  linkFailure?: string; onStart: (m: Module) => void;
  recent?: RecentRequestItem[]; onSelectRecent?: (entry: HistoryEntry) => void;
}) {
  let ops = 0, failed = 0, waiting = 0;
  for (const m of summary?.modules ?? []) {
    ops += m.opCount;
    const kind = moduleReason(m)?.kind;
    if (kind === 'failed') failed++;
    else if (kind === 'waiting') waiting++;
  }
  return (
    <div class="rab-n-welcome" data-testid="welcome">
      <div class="rab-n-welcome-inner">
        {missing && <div class="rab-n-banner">The operation in the link no longer exists on this instance.</div>}
        {linkWaiting && (
          <div class="rab-n-banner" data-testid="link-waiting">
            The operation in the link is in <strong>{linkWaiting.path}</strong>, which has not started yet on this node; it opens
            once the module is read.{' '}
            <button class="rab-n-link" onClick={() => !linkStarting && onStart(linkWaiting)}
                    aria-disabled={linkStarting || undefined} aria-busy={linkStarting || undefined}>
              {linkStarting ? 'Starting…' : linkFailure ? 'Try again' : 'Start it'}
            </button>
            {linkFailure && !linkStarting && <div class="rab-n-subtle">The last start: {linkFailure}.</div>}
          </div>
        )}
        {indexing && <div class="rab-n-banner">The catalog is still being built; the operation in the link opens when its module is ready.</div>}
        <div class="rab-n-welcome-hero">
          <span class="rab-n-welcome-icon" aria-hidden="true">
            <svg class="rab-n-svg" width="22" height="22" viewBox="0 0 24 24" fill="none">
              <path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <div>
            <h2>Find an operation</h2>
            <p class="rab-n-welcome-lead">
              Type in the search box (<kbd>/</kbd>) to search all {ops ? ops.toLocaleString() + ' ' : ''}operations by method,
              path and app, or browse them by module.
            </p>
          </div>
        </div>
        <ul class="rab-n-welcome-grid">
          <li class="rab-n-welcome-card">
            <div class="rab-n-welcome-card-title">
              <span class="rab-n-welcome-card-dot nav" aria-hidden="true" />
              Navigate
            </div>
            <kbd>↑</kbd> <kbd>↓</kbd> move in the list, <kbd>Enter</kbd> opens
          </li>
          <li class="rab-n-welcome-card">
            <div class="rab-n-welcome-card-title">
              <span class="rab-n-welcome-card-dot run" aria-hidden="true" />
              Execute
            </div>
            <kbd>Ctrl</kbd>+<kbd>Enter</kbd> sends the request, <kbd>Esc</kbd> cancels it
          </li>
          <li class="rab-n-welcome-card">
            <div class="rab-n-welcome-card-title">
              <span class="rab-n-welcome-card-dot hist" aria-hidden="true" />
              Session &amp; History
            </div>
            Requests run as you, in your browser. The History tab keeps the ones you sent.
          </li>
        </ul>
        {waiting > 0 && (
          <p class="rab-n-subtle rab-n-welcome-note">
            {plural(waiting, 'module')} {waiting === 1 ? 'has' : 'have'} not started yet on this node; select one in the list to
            start it (its hover card says more).
          </p>
        )}
        {failed > 0 && (
          <p class="rab-n-subtle rab-n-welcome-note">
            {plural(failed, 'module')} could not be described; {failed === 1 ? 'it is' : 'they are'} listed with the reason.
          </p>
        )}
        {recent && recent.length > 0 && (
          <section class="rab-n-welcome-recent" data-testid="welcome-recent">
            <h3 class="rab-n-welcome-recent-title">Recent requests</h3>
            <ul class="rab-n-welcome-recent-list">
              {recent.map(({ entry }) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    class="rab-n-welcome-recent-item"
                    onClick={() => onSelectRecent?.(entry)}
                  >
                    <MethodBadge method={entry.method} />
                    <code class="rab-n-welcome-recent-url">{entry.url}</code>
                    {entry.status !== undefined && (
                      <span class={'rab-n-welcome-recent-status is-' + statusTone(entry.status)}>
                        {entry.status}
                      </span>
                    )}
                    {entry.at > 0 && (
                      <span class="rab-n-subtle rab-n-welcome-recent-at">{formatAgo(entry.at)}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
