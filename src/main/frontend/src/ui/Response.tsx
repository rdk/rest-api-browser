import { useCallback, useState } from 'preact/hooks';
import { statusTone } from '../core/explain';
import { shownUrl } from '../core/requestview';
import { PRETTY_MAX, type ResponseViewKind } from '../core/responsetext';
import { TOOLBAR_VIEWS } from '../core/responseviews';
import type { Matcher, RouteMatch } from '../core/routes';
import type { OpenTabRequest } from '../core/sourcetabs';
import type { Operation } from '../core/types';
import { tipProps } from '../core/uitips';
import { formatBytes } from '../core/bytes';
import { MaximizeButton, RichTip, Tabs, tabId } from './bits';
import { ExportView } from './response/ExportView';
import { JsonView, PRETTY_WRAP_MAX_CHARS, PRETTY_WRAP_MAX_LINES } from './response/JsonView';
import { LogView } from './response/LogView';
import { RawView } from './response/RawView';
import { RequestView } from './response/RequestView';
import { CopyContentButton, DownloadButton, FindBox, StatusTip } from './response/ResponseToolbar';
import { StatsView } from './response/StatsView';
import { TextView } from './response/TextView';
import type { Step } from './response/useFind';
import { useReplyModel } from './response/useReplyModel';
import type { RunResult } from './runner';

let resultSeq = 0;
const resultIds = new WeakMap<RunResult, number>();
const idOf = (r: RunResult) => {
  let id = resultIds.get(r);
  if (id === undefined) resultIds.set(r, (id = ++resultSeq));
  return id;
};

/** The tab the next answer opens on: the last one chosen in this page, Reply at first. */
let lastView: ResponseViewKind = 'reply';

/** Forgets the last chosen tab (tests share one page). */
export function resetResponseTab() {
  lastView = 'reply';
}

const LANG_NAMES = { json: 'JSON', xml: 'XML', html: 'HTML' } as const;

export function ResponseView({
  result, running, onCancel, maximized, onMaximize, baseUrl, matcher, onFollowRestLink, sysadmin = false, onOpenClass, onSearchClass,
}: {
  result: RunResult | null;
  running: boolean;
  onCancel: () => void;
  maximized: boolean;
  onMaximize: () => void;
  baseUrl: string;
  matcher?: Matcher;
  onFollowRestLink?: (op: Operation, match: RouteMatch) => void;
  /** Shows the Log tab for the requests that were tagged for their log lines. */
  sysadmin?: boolean;
  /** Open the classes, stack frames and packages the log names in the decompiler window. */
  onOpenClass?: (req: OpenTabRequest) => void;
  onSearchClass?: (text: string) => void;
}) {
  const [chosen, setChosen] = useState<ResponseViewKind>(lastView);
  const [wrapReply, setWrapReply] = useState(false);
  const [wrapRaw, setWrapRaw] = useState(true);
  const [revealFor, setRevealFor] = useState<RunResult | null>(null);
  const [needle, setNeedle] = useState('');
  const [step, setStep] = useState<Step>({ n: 0, dir: 1 });
  const [found, setFound] = useState({ count: 0, index: 0, forNeedle: '' });
  const onFound = useCallback((count: number, index: number, forNeedle: string) => {
    setFound({ count, index, forNeedle });
  }, []);
  const reply = useReplyModel(running ? null : result);
  const choose = (v: ResponseViewKind) => {
    lastView = v;
    setChosen(v);
  };

  if (running) {
    return (
      <div class="rab-n-response rab-n-response-state" data-testid="response-running">
        <div class="rab-n-response-state-inner">
          <span role="status"><span class="rab-n-spinner" aria-hidden="true" /> Sending…</span>
          <button class="rab-n-link" onClick={onCancel} {...tipProps({ title: 'Cancel request', body: 'Abort the in-flight HTTP request.', shortcut: 'Esc' })}>Cancel</button>
        </div>
      </div>
    );
  }
  if (!result) {
    return (
      <div class="rab-n-response rab-n-response-state" data-testid="response-idle">
        <div class="rab-n-response-state-inner">
          <svg class="rab-n-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M2.5 4.5h11v7h-11v-7zM5 8h6M5 6.3h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>The response shows here once you send the request (<kbd>Ctrl</kbd>+<kbd>Enter</kbd>).</span>
        </div>
      </div>
    );
  }
  if (result.error) {
    return (
      <div class="rab-n-response rab-n-response-state" data-testid="response-error">
        <div class="rab-n-response-state-inner is-error" role="alert">
          <svg class="rab-n-svg rab-n-error" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
            <path d="M8 5v3.5M8 10.7v.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <span class="rab-n-error">{result.error === 'aborted' ? 'The request was cancelled.' : 'The request failed: ' + result.error}</span>
        </div>
      </div>
    );
  }

  const hasLog = sysadmin && !!result.requestId;
  const view: ResponseViewKind = chosen === 'log' && !hasLog ? 'reply' : chosen;
  const statusClass = statusTone(result.status);
  const id = idOf(result);
  const reveal = revealFor === result;
  const { model, lang, progress, failed } = reply;
  const textBody = result.kind !== 'binary' && result.kind !== 'empty' && result.size > 0;
  const replyWrapOk = !!model && (result.text?.length ?? 0) <= PRETTY_WRAP_MAX_CHARS && model.lines.length <= PRETTY_WRAP_MAX_LINES;
  const canWrap = view === 'raw' ? textBody && result.text !== undefined : view === 'reply' && replyWrapOk;
  const wrapOn = view === 'raw' ? wrapRaw : wrapReply && replyWrapOk;
  const tooLarge = textBody && !result.truncated && (result.kind === 'json' || result.kind === 'xml') && (result.text?.length ?? 0) > PRETTY_MAX;

  return (
    <div class={'rab-n-response tone-' + statusClass} data-testid="response">
      {result.sessionExpired && (
        <div class="rab-n-banner" data-testid="session-expired">
          {result.kind === 'html'
            ? 'Your session has expired, so the product answered with its login page.'
            : `The product answered ${[result.status || '', result.statusText || (result.status === 401 ? 'Unauthorized' : '')].filter(Boolean).join(' ')}: you may not be logged in any more.`}{' '}
          <button class="rab-n-link" onClick={() => location.reload()}>Reload to log in again</button>
        </div>
      )}
      <div class="rab-n-statusline">
        <RichTip testId="status-tip" tip={<StatusTip status={result.status} statusText={result.statusText} />}>
          <span class={'rab-n-status-code ' + statusClass} data-testid="response-status">
            {result.status} {result.statusText}
          </span>
        </RichTip>
        <span class="rab-n-status-text" role="status">
          <span class="rab-n-sr">{result.status} {result.statusText}</span>
          <span class="rab-n-metric">{Math.round(result.durationMs)} ms</span>
          <span class="rab-n-metric">{formatBytes(result.size)}{result.truncated ? ' (truncated)' : ''}</span>
          <span class="rab-n-subtle rab-n-status-url" data-testid="status-url">{result.method} {shownUrl(result, reveal)}</span>
        </span>
        <span class="rab-n-spacer" />
        <MaximizeButton on={maximized} onToggle={onMaximize} what="response" testId="max-bottom" />
      </div>
      <div class="rab-n-tabbar rab-n-tabbar-response">
        <Tabs<ResponseViewKind>
          value={view}
          onChange={choose}
          label="The response"
          panelId="rab-n-response-pane"
          tabs={[
            { id: 'stats', label: 'Stats', tip: { title: 'Stats', body: 'The exchange on one screen: status, where the time went, sizes, node, caching, the body\'s shape, then the response\'s headers.' } },
            { id: 'reply', label: 'Reply', tip: { title: 'Reply', body: 'The body formatted: JSON, XML and HTML indented, colored and foldable; anything else as received.' } },
            { id: 'raw', label: 'Raw', tip: { title: 'Raw', body: 'The body exactly as received, with its size, charset and line endings; a binary body as hex.' } },
            { id: 'request', label: 'Request', tip: { title: 'Request', body: 'The request that produced this answer: its URL, parameters, body and every header, secrets hidden.' } },
            ...(hasLog ? [{ id: 'log' as const, label: 'Log', tip: { title: 'Log', body: 'The application log lines this request wrote on the node that served it (system administrators).' } }] : []),
            { id: 'export', label: 'Export', tip: { title: 'Export', body: 'The exchange as HAR, an .http file, Markdown or JSON, or the request as curl, HTTPie, PowerShell, Python or fetch.' } },
          ]}
        />
        <span class="rab-n-spacer" />
        {canWrap && (
          <button
            type="button"
            class={'rab-n-pill' + (wrapOn ? ' on' : '')}
            aria-pressed={wrapOn}
            data-testid="toggle-wrap"
            onClick={() => (view === 'raw' ? setWrapRaw((w) => !w) : setWrapReply((w) => !w))}
            {...tipProps({ title: 'Wrap long lines', body: wrapOn ? 'Scroll long lines sideways instead.' : 'Wrap long lines at the pane width.' })}
          >
            Wrap
          </button>
        )}
        {(view === 'reply' || view === 'raw') && textBody && (
          <FindBox initial={needle} reportedNeedle={found.forNeedle} onFind={setNeedle}
                   onStep={(dir) => setStep((st) => ({ n: st.n + 1, dir }))}
                   count={found.count} index={found.index} unit={view === 'reply' && model ? 'line' : 'row'} />
        )}
        {TOOLBAR_VIEWS.has(view) && (
          <div class="rab-n-form-tools">
            <CopyContentButton key={view + id + reveal} view={view} result={result} baseUrl={baseUrl} formatted={view === 'reply' && !!model}
                               options={{ model, reveal }} />
            <DownloadButton view={view} result={result} baseUrl={baseUrl} formatted={view === 'reply' && !!model} options={{ model, reveal }} />
          </div>
        )}
      </div>
      {result.truncated && (view === 'reply' || view === 'raw' || view === 'export') && (
        <div class="rab-n-banner">The response is larger than the limit; only its start was read. Downloading saves that part.</div>
      )}
      {view === 'reply' && tooLarge && (
        <div class="rab-n-banner">The body is too large to format (over {formatBytes(PRETTY_MAX)}): it is shown as received.</div>
      )}
      {view === 'reply' && failed && lang && (
        <div class="rab-n-banner" data-testid="reply-failed">The body is not well-formed {LANG_NAMES[lang]}: it is shown as received.</div>
      )}
      {view === 'reply' && result.kind === 'html' && model && (
        <div class="rab-n-banner">The server answered with an HTML page; its source is shown.</div>
      )}
      <div class="rab-n-response-pane" id="rab-n-response-pane" role="tabpanel" aria-labelledby={tabId('rab-n-response-pane', view)}>
        {view === 'stats' ? (
          <StatsView key={'stats' + id} result={result} reveal={reveal} />
        ) : view === 'request' ? (
          <RequestView key={'request' + id} result={result} baseUrl={baseUrl} reveal={reveal} onReveal={(on) => setRevealFor(on ? result : null)} />
        ) : view === 'log' ? (
          <LogView key={'log' + id} result={result} baseUrl={baseUrl} onOpenClass={onOpenClass} onSearchClass={onSearchClass} />
        ) : view === 'export' ? (
          <ExportView key={'export' + id} result={result} baseUrl={baseUrl} />
        ) : view === 'raw' ? (
          <RawView key={'raw' + id} result={result} needle={needle} step={step} onFound={onFound} wrap={wrapRaw} />
        ) : result.kind === 'binary' ? (
          <div class="rab-n-response-state rab-n-subtle">Binary content ({result.contentType || 'no content type'}): Raw shows its first bytes; Download saves it.</div>
        ) : !textBody ? (
          <div class="rab-n-response-state rab-n-subtle">No content.</div>
        ) : progress !== null ? (
          <div class="rab-n-response-state" role="status" data-testid="reply-progress">
            <span class="rab-n-spinner" aria-hidden="true" /> Formatting {formatBytes(result.text?.length ?? 0)} of {lang ? LANG_NAMES[lang] : 'text'}… {Math.round(progress * 100)}%
          </div>
        ) : model ? (
          <JsonView
            key={'lines' + id}
            model={model}
            lang={lang ?? 'json'}
            needle={needle}
            step={step}
            onFound={onFound}
            wrap={wrapOn}
            baseUrl={baseUrl}
            matcher={matcher}
            onFollowRestLink={onFollowRestLink}
          />
        ) : (
          <TextView key={'text' + id} text={result.text ?? ''} needle={needle} step={step} onFound={onFound} />
        )}
      </div>
    </div>
  );
}
