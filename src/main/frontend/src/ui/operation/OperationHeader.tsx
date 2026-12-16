import type { RefObject } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { accessFact } from '../../core/facts';
import { fetchModuleOpenApi, moduleOpenApiFilename } from '../../core/openapi';
import { toCurl, type BuiltRequest, type CurlAuthMode, type UrlPart } from '../../core/request';
import { buildOperationShareUrl, buildScalpelTraceUrl } from '../../core/router';
import type { Module, Operation } from '../../core/types';
import { tipProps, type UiTipSpec } from '../../core/uitips';
import { isRepeatClick, isSendGestureClick, type Draft } from '../../core/operationform';
import type { OpenTabRequest } from '../../core/sourcetabs';
import { formatBytes } from '../../core/bytes';
import { BusyButton, CopyButton, download, MethodBadge, PathText, useBusyFlash, useLive, WRITE_METHODS } from '../bits';
import { AppLozenge } from '../java/AppLozenge';
import { JavaTypeExpr } from '../java/JavaTypeLinks';

function accessTip(access: string): UiTipSpec {
  const fact = accessFact(access);
  if (!fact) return { title: `Access: ${access}`, body: 'Security access annotation declared on this REST handler.' };
  const warn = fact.tone === 'admin' || fact.tone === 'sysadmin';
  return {
    title: `Access: ${fact.label}`,
    body: fact.detail ? `${fact.detail}.` : 'Security access annotation declared on this REST handler.',
    tone: warn ? 'warn' : undefined,
  };
}

function OpDoc({ summary, description }: { summary?: string; description?: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = !!description && (description.length > 220 || description.split('\n').length > 2);
  return (
    <div class="rab-n-op-doc" data-testid="operation-doc">
      {summary && <div class="rab-n-op-summary" data-testid="operation-summary">{summary}</div>}
      {description && (
        <>
          <div class={'rab-n-op-desc' + (long && !expanded ? ' is-clamped' : '')} data-testid="operation-description">{description}</div>
          {long && (
            <button type="button" class="rab-n-link rab-n-op-desc-toggle" aria-expanded={expanded} onClick={() => setExpanded((e) => !e)}>
              {expanded ? 'Show less' : 'Show more'}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function UrlText({ parts }: { parts: UrlPart[] }) {
  return (
    <>
      {parts.map((p, i) => (p.kind === 'text' ? p.text : <span key={i} class={'rab-n-pp-' + p.kind}>{p.text}</span>))}
    </>
  );
}

/**
 * Both credential styles, each one click away: a Personal Access Token (Bearer) or Basic auth. A request that has an
 * Authorization header of its own keeps it, whichever is chosen. These copies, like Copy URL, take the form as typed,
 * credentials included: they copy what the URL bar shows, to run it now. What is kept or shared (the history, Copy
 * link, the Export tab) leaves credentials out unless asked.
 */
const AS_TYPED = ' The values go as typed, credentials included; the Export tab leaves them out.';
const CURL_CHOICES: { mode: CurlAuthMode; label: string; testId: string; title: string; body: string }[] = [
  {
    mode: 'pat',
    label: 'curl PAT',
    testId: 'copy-curl',
    title: 'Copy as cURL with a Personal Access Token',
    body: 'Copy this request as a runnable curl command with -H "Authorization: Bearer $PAT".' + AS_TYPED,
  },
  {
    mode: 'basic',
    label: 'curl Basic',
    testId: 'copy-curl-basic',
    title: 'Copy as cURL with Basic auth',
    body: 'Copy this request as a runnable curl command with -u "$USER:$PASSWORD".' + AS_TYPED,
  },
];

/**
 * Cancel, in Send's place while a request runs. A node of its own (its key), and deaf to the rest of the gesture
 * that sent: a double click on Send must not cancel what its first click sent.
 */
function CancelButton({ onCancel, buttonRef }: { onCancel: () => void; buttonRef: RefObject<HTMLButtonElement | null> }) {
  const shownAt = useRef(Date.now());
  return (
    <button
      ref={buttonRef}
      class="rab-n-button rab-n-cancel-btn"
      data-testid="cancel"
      onClick={(e) => {
        if (!isSendGestureClick(e.detail, Date.now() - shownAt.current)) onCancel();
      }}
      {...tipProps({ title: 'Cancel request', body: 'Abort the currently running HTTP request.', shortcut: 'Esc' })}
    >
      Cancel
    </button>
  );
}

export function OperationHeader({
  baseUrl, sysadmin, liveScalpel, op, module, draft, built, running, compact, max, onSend, onCancel, onViewMaxResponse, onOpenClass,
}: {
  baseUrl: string;
  sysadmin?: boolean;
  liveScalpel?: boolean;
  op: Operation;
  module?: Module;
  draft: Draft;
  built: { request?: BuiltRequest; url: string; parts: UrlPart[]; error?: string };
  running: boolean;
  compact: boolean;
  max: 'top' | 'bottom' | null;
  onSend: () => void;
  onCancel: () => void;
  onViewMaxResponse: () => void;
  onOpenClass?: (req: OpenTabRequest) => void;
}) {
  const method = op.method.toUpperCase();
  const write = WRITE_METHODS.has(method);
  const isDelete = method === 'DELETE';
  const fullPath = (module ? module.path + '/' : '') + op.path;
  const isApp = module?.stability === 'app' || module?.origin === 'user';
  const hasBadges = module?.stability === 'supported' || isApp || !!op.access || !!op.deprecated;
  const absolute = (url: string) => (url.startsWith('/') ? location.origin + url : url);

  const apiExport = useBusyFlash();
  const live = useLive();
  const modIdRef = useRef(module?.id);
  modIdRef.current = module?.id;

  const exportModuleOpenApi = () => apiExport.run(async () => {
    if (!module || module.state !== 'ok') return;
    const mod = module;
    const json = await fetchModuleOpenApi(baseUrl, mod.id);
    // the page moved on, or shows another operation's module now: not a download anybody waits for
    if (!live.current || modIdRef.current !== mod.id) return;
    download(new Blob([json], { type: 'application/json;charset=utf-8' }), moduleOpenApiFilename(mod));
    return 'done';
  });

  // Send and Cancel are two nodes. When the one that has the focus gives way to the other, the focus goes with it:
  // it would drop to the page, and the keyboard would lose its place at every send and every answer. Read while the
  // old button is still there (this render), moved once the new one is (the effect).
  const actionRef = useRef<HTMLButtonElement>(null);
  const wasRunning = useRef(running);
  const takeFocus = useRef(false);
  if (wasRunning.current !== running) {
    wasRunning.current = running;
    takeFocus.current = !!actionRef.current && document.activeElement === actionRef.current;
  }
  useLayoutEffect(() => {
    if (takeFocus.current) actionRef.current?.focus();
    takeFocus.current = false;
  }, [running]);

  return (
    <div class="rab-n-op-head">
      <div class="rab-n-op-title">
        <MethodBadge method={method} showTip />
        <span class="rab-n-op-fullpath" data-testid="operation-path"><PathText path={fullPath} prefix={module?.path.length} /></span>
        {hasBadges && (
          <span class="rab-n-op-badges">
            {module?.stability === 'supported' && (
              <span class="rab-n-tag rab-n-tag-supported" {...tipProps({ title: 'Supported public API', body: 'Part of the product\'s officially documented and supported REST API.' })}>
                Supported
              </span>
            )}
            {isApp && module && <AppLozenge baseUrl={baseUrl} module={module} sysadmin={sysadmin} />}
            {op.access && (
              <span class={'rab-n-tag rab-n-tag-access rab-n-tag-access-' + op.access.toLowerCase()} {...tipProps(accessTip(op.access))}>
                {op.access}
              </span>
            )}
            {op.deprecated && (
              <span class="rab-n-tag rab-n-tag-deprecated" {...tipProps({ title: 'Deprecated endpoint', body: 'Marked @Deprecated in the server code and may be removed in a future release.', tone: 'warn' })}>
                Deprecated
              </span>
            )}
          </span>
        )}
        <span class="rab-n-spacer" />
        <span class="rab-n-curl-group" role="group" aria-label="Copy as cURL">
          {CURL_CHOICES.map((c) => (
            <CopyButton
              key={c.mode}
              label={c.label}
              testId={c.testId}
              disabled={!built.request}
              tip={built.error
                ? { title: c.title, body: built.error, tone: 'warn' }
                : { title: c.title, body: c.body }}
              text={() => (built.request ? toCurl({ ...built.request, url: absolute(built.request.url) }, c.mode) : '')}
            />
          ))}
        </span>
        <CopyButton
          label="Copy link"
          testId="copy-link"
          tip={{
            title: 'Copy shareable link',
            body: 'Copy a deep link to this operation with current non-secret parameters and headers (credentials redacted).',
          }}
          text={() => buildOperationShareUrl(location.origin, location.pathname, op, draft)}
        />
        {module && module.state === 'ok' && (
          <BusyButton
            class="rab-n-button"
            testId="export-module-openapi"
            phase={apiExport.phase}
            onClick={() => void exportModuleOpenApi()}
            tip={{
              title: 'Export module OpenAPI 3.1',
              body: `Download an OpenAPI 3.1.0 JSON spec for module ${module.path}${sysadmin ? ' (including DTO schemas)' : ''}.`,
            }}
            idle="OpenAPI"
            busy="Exporting…"
          />
        )}
        {sysadmin && liveScalpel && (
          <a
            class="rab-n-button"
            href={buildScalpelTraceUrl(baseUrl, op, module, built.request?.url)}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="trace-in-scalpel"
            {...tipProps({
              title: 'Trace in Live Scalpel',
              body: 'Open Live Scalpel URL request stack tracing prefilled for this endpoint in a new tab.',
            })}
          >
            Trace in Scalpel
          </a>
        )}
      </div>
      {(op.summary || op.description) && <OpDoc summary={op.summary} description={op.description} />}
      {(op.bodyType || op.returnType) && (
        <div class="rab-n-op-io" data-testid="operation-io-types">
          {op.bodyType && (
            <span class="rab-n-op-io-item" data-testid="operation-input-type">
              <span class="rab-n-subtle">Input</span>{' '}
              <code class="rab-n-op-io-code">
                <JavaTypeExpr typeExpr={op.bodyJavaType ?? op.bodyType} opKey={op.key} onOpenClass={onOpenClass} />
              </code>
            </span>
          )}
          {op.returnType && (
            <span class="rab-n-op-io-item" data-testid="operation-output-type">
              <span class="rab-n-subtle">Returns</span>{' '}
              <code class="rab-n-op-io-code">
                <JavaTypeExpr typeExpr={op.returnJavaType ?? op.returnType} opKey={op.key} onOpenClass={onOpenClass} />
              </code>
            </span>
          )}
        </div>
      )}
      <div class={'rab-n-urlbar' + (write ? ' is-write' : '') + (isDelete ? ' is-delete' : '')}>
        <div class="rab-n-url-group">
          <code class="rab-n-url" data-testid="live-url" title={built.url}><UrlText parts={built.parts} /></code>
          <CopyButton
            label="Copy URL"
            tip={{ title: 'Copy request URL', body: 'Copy the full resolved URL, including path and query parameters.' + AS_TYPED }}
            text={() => absolute(built.url)}
          />
        </div>
      </div>
      {/* Send has a row of its own: the URL keeps the header's whole width, and Send stays put whatever its length. */}
      <div class="rab-n-sendbar" data-testid="sendbar">
        {running ? (
          <CancelButton key="cancel" onCancel={onCancel} buttonRef={actionRef} />
        ) : (
          <button
            key="send"
            ref={actionRef}
            class={'rab-n-button rab-n-send' + (write ? ' write' : '') + (isDelete ? ' danger' : '')}
            onClick={(e) => {
              // once per gesture: the second click of a double click sent already, or it was aimed at Cancel
              if (!isRepeatClick(e.detail)) onSend();
            }}
            disabled={!built.request}
            data-testid="send"
            {...tipProps(built.error
              ? { title: `Send ${method}`, body: built.error, tone: 'warn' }
              : isDelete
                ? { title: 'Send DELETE request', body: 'Execute this DELETE request against the live server using your current session.', note: 'May permanently remove data', shortcut: 'Ctrl+Enter', tone: 'danger' }
                : write
                  ? { title: `Send ${method} request`, body: `Execute this ${method} request against the live server using your current session.`, note: 'Changes server data', shortcut: 'Ctrl+Enter', tone: 'warn' }
                  : { title: `Send ${method} request`, body: 'Execute this read-only request from your browser using your current session.', shortcut: 'Ctrl+Enter' })}
          >
            {write ? (
              <svg class="rab-n-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M8 2.2L14.2 13H1.8L8 2.2z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                <path d="M8 6.2v3.2M8 11.2v.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            ) : (
              <svg class="rab-n-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M2.5 8h10.5M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
            Send {method}
          </button>
        )}
        <span class="rab-n-sendbar-hint" aria-hidden="true">
          {running ? <><kbd>Esc</kbd> cancels</> : <><kbd>Ctrl</kbd>+<kbd>Enter</kbd> sends from anywhere</>}
        </span>
        {max === 'top' && (running || draft.result) && (
          <button class="rab-n-max-status" data-testid="max-status" aria-live="polite"
                  {...tipProps({
                    title: 'View response',
                    body: compact || running ? 'Exit maximized mode and show request and response together.' : 'Switch to maximized response view.',
                  })}
                  onClick={onViewMaxResponse}>
            {running ? <><span class="rab-n-spinner" aria-hidden="true" /> Sending…</>
              : draft.result!.error ? (draft.result!.error === 'aborted' ? 'Cancelled' : 'Failed')
              : <>{draft.result!.status} · {Math.round(draft.result!.durationMs)} ms · {formatBytes(draft.result!.size)}</>}
          </button>
        )}
      </div>
    </div>
  );
}
