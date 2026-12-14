import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  computeCatalogStats, detectBaseUrlMismatch, fetchEnvironment, formatEnvironmentSummaryText, formatHeapSummary,
  formatUptime, resolveNodeIdentity, splitSiteUrl,
  type EnvironmentInfo, type HeaderNodeHint,
} from '../core/environment';
import type { Summary } from '../core/types';
import { tipProps } from '../core/uitips';
import { ESCAPE_PRIORITY, isInsideInert, useEscape } from '../lib/overlay';
import { safeHref } from '../lib/text';
import { CopyButton, plural, usePin } from './bits';

const ENV_REFRESH_MS = 15_000;

export interface SiteTooltipDialogProps {
  siteUrl: string;
  baseUrl: string;
  product: string;
  productLabel: string;
  version: string;
  summary: Summary | null;
  operationsCount: number;
  user?: string;
}

function nodeStateTagClass(state: string): string {
  const st = state.toUpperCase();
  if (st === 'ACTIVE' || st === 'RUNNING') return 'rab-n-tag rab-n-tag-supported';
  if (/OFFLINE|ERROR|FAIL|TERMINAT/.test(st)) return 'rab-n-tag rab-n-tag-deprecated';
  return 'rab-n-tag';
}

export function SiteTooltipDialog({
  siteUrl,
  baseUrl,
  product,
  productLabel,
  version,
  summary,
  operationsCount,
  user,
}: SiteTooltipDialogProps) {
  const dialogId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const lastFetchedAtRef = useRef(0);

  const [hovered, setHovered] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const dismissedRef = useRef(false);
  dismissedRef.current = dismissed;

  const [env, setEnv] = useState<EnvironmentInfo | null>(null);
  const [headerNode, setHeaderNode] = useState<HeaderNodeHint | null>(null);
  const [fetchedAt, setFetchedAt] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const shownForPin = () => {
    const el = wrapRef.current;
    const pop = popRef.current;
    return !!el && !dismissedRef.current && !isInsideInert(el) && (el.matches(':hover') || !!el.querySelector(':focus-visible'))
      && (!pop || getComputedStyle(pop).visibility !== 'hidden');
  };
  const [pinned, setPinned] = usePin(shownForPin, wrapRef, () => {
    setDismissed(true);
    setHovered(false);
  }, undefined, 'dialog');

  useEscape(!dismissed && !pinned, () => {
    const el = wrapRef.current;
    if (!el || isInsideInert(el)) return false;
    const active = hovered || el.matches(':hover') || !!el.querySelector(':focus-visible');
    if (!active) return false;
    setDismissed(true);
    setHovered(false);
    return true;
  }, ESCAPE_PRIORITY.TOOLTIP);

  const isSysadmin = !!summary?.sysadmin;
  const loadEnvironment = useCallback((force = false) => {
    if (!isSysadmin || inFlightRef.current) return;
    if (!force && lastFetchedAtRef.current > 0 && Date.now() - lastFetchedAtRef.current < ENV_REFRESH_MS) return;
    inFlightRef.current = true;
    fetchEnvironment(baseUrl)
      .then((res) => {
        if (!mountedRef.current || !res) return;
        lastFetchedAtRef.current = res.fetchedAt;
        setEnv(res.env);
        setHeaderNode(res.headerNode);
        setFetchedAt(res.fetchedAt);
        setNowMs(Date.now());
      })
      .finally(() => {
        inFlightRef.current = false;
      });
  }, [baseUrl, isSysadmin]);

  useEffect(() => {
    if (isSysadmin) {
      loadEnvironment(true);
    } else {
      lastFetchedAtRef.current = 0;
      setEnv(null);
      setHeaderNode(null);
      setFetchedAt(0);
    }
  }, [isSysadmin, loadEnvironment]);

  const isOpen = (hovered && !dismissed) || pinned;

  useEffect(() => {
    if (!isOpen || !env || env.uptimeMs < 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isOpen, env]);

  const placePop = useCallback(() => {
    const pop = popRef.current;
    const wrap = wrapRef.current;
    const app = wrap?.closest('.rab-n');
    if (!pop || !app) return;
    pop.style.setProperty('--pop-dx', '0px');
    const pr = pop.getBoundingClientRect();
    const ar = app.getBoundingClientRect();
    if (pr.width <= 0 || ar.width <= 0) return;
    let dx = 0;
    if (pr.left < ar.left + 8) dx = ar.left + 8 - pr.left;
    else if (pr.right > ar.right - 8) dx = ar.right - 8 - pr.right;
    if (dx !== 0) pop.style.setProperty('--pop-dx', `${Math.round(dx)}px`);
  }, []);

  useLayoutEffect(() => {
    if (isOpen) placePop();
  }, [isOpen, env, operationsCount, placePop]);

  useEffect(() => {
    if (!isOpen) return;
    const onResize = () => placePop();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isOpen, placePop]);

  const resolvedUrl = (siteUrl || env?.baseUrl || '').trim();
  const urlParts = splitSiteUrl(resolvedUrl);
  const safeSiteUrl = safeHref(resolvedUrl);
  if (!urlParts.display) return null;
  const urlMismatch = detectBaseUrlMismatch(
    env?.baseUrl || siteUrl,
    typeof location !== 'undefined' ? location.origin : undefined,
  );

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const liveUptimeMs = env && env.uptimeMs >= 0
    ? env.uptimeMs + Math.max(0, nowMs - fetchedAt)
    : -1;
  const heapSummary = formatHeapSummary(env?.heap);
  const stats = computeCatalogStats(summary, operationsCount);
  const node = resolveNodeIdentity(summary?.nodeId, env, headerNode);
  const clustered = !!env?.cluster?.clustered;
  const nodes = env?.cluster?.nodes ?? [];
  const nodeCount = env?.cluster?.nodeCount || nodes.length || 1;
  const displayProduct = env?.product?.name
    ? `${env.product.name}${env.product.version ? ' ' + env.product.version : ''}`
    : (productLabel || product || 'Atlassian');
  const productBuild = env?.product?.build || summary?.product.build;
  const rabVersion = env?.plugin?.version || version;
  const scalpelEnabled = !!summary?.sysadmin && (!!env?.companions?.liveScalpel?.enabled || !!summary?.liveScalpel);
  const scalpelVer = env?.companions?.liveScalpel?.version;
  const roleLabel = summary?.sysadmin ? 'System admin' : summary?.admin ? 'Admin' : 'Licensed user';
  const roleTagCls = summary?.sysadmin
    ? 'rab-n-tag rab-n-tag-access-systemadminonly'
    : summary?.admin
      ? 'rab-n-tag rab-n-tag-access-adminonly'
      : 'rab-n-tag rab-n-tag-access-licensedonly';

  const paths = env?.paths;
  const pathRows = paths
    ? [
        { label: 'Local home', value: paths.home },
        ...(paths.sharedHome && paths.sharedHome !== paths.home ? [{ label: 'Shared home', value: paths.sharedHome }] : []),
        { label: 'Install', value: paths.install },
        { label: 'Java home', value: paths.javaHome },
        { label: 'Temp dir', value: paths.tempDir },
      ].filter((r) => !!r.value)
    : [];

  const dotClass = 'rab-n-site-dot'
    + (summary ? (summary.complete ? ' is-ready' : ' is-indexing') : '');

  const summaryText = () => formatEnvironmentSummaryText({
    siteUrl: env?.baseUrl || siteUrl,
    productLabel: displayProduct,
    version: rabVersion,
    summary,
    operationsCount,
    env,
    headerNode,
    liveUptimeMs: liveUptimeMs >= 0 ? liveUptimeMs : undefined,
    user,
  });

  const onEnter = () => {
    setDismissed(false);
    setHovered(true);
    loadEnvironment(false);
    placePop();
  };

  const onLeave = () => {
    setHovered(false);
    setDismissed(false);
  };

  const onFocusIn = (e: FocusEvent) => {
    if ((e.target as Element | null)?.matches?.(':focus-visible')) {
      setDismissed(false);
      setHovered(true);
      loadEnvironment(false);
      placePop();
    }
  };

  const onFocusOut = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (!next || !wrapRef.current?.contains(next)) {
      setHovered(false);
    }
  };

  const wrapCls = 'rab-n-site-wrap'
    + (pinned ? ' pinned' : '')
    + (dismissed ? ' dismissed' : '');

  const onPillClick = (e: MouseEvent) => {
    e.stopPropagation();
    if (pinned) {
      setPinned(false);
      setDismissed(true);
      setHovered(false);
    } else {
      setDismissed(false);
      setPinned(true);
      loadEnvironment(false);
      placePop();
    }
  };

  return (
    <div
      ref={wrapRef}
      class={wrapCls}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onFocusIn={onFocusIn}
      onFocusOut={onFocusOut}
    >
      <button
        type="button"
        class="rab-n-site"
        aria-describedby={dialogId}
        aria-expanded={isOpen}
        aria-pressed={pinned}
        data-testid="site"
        onClick={onPillClick}
      >
        <span class={dotClass} aria-hidden="true" />
        <svg class="rab-n-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.3" />
          <path d="M2.4 8h11.2M8 2.2c1.7 1.6 2.5 3.6 2.5 5.8S9.7 12.2 8 13.8M8 2.2C6.3 3.8 5.5 5.8 5.5 8s.8 4.2 2.5 5.8" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        <span class="rab-n-site-host">{urlParts.host}</span>
        {urlParts.path && <span class="rab-n-site-path">{urlParts.path}</span>}
        <svg class="rab-n-svg rab-n-site-caret" width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4.2 6.2L8 10l3.8-3.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      <div
        ref={popRef}
        id={dialogId}
        class="rab-n-site-pop"
        role="dialog"
        aria-label="Instance, node and cluster info"
        data-testid="site-dialog"
      >
        <div class="rab-n-site-pop-head">
          <div class="rab-n-site-head-top">
            <div class="rab-n-site-head-title">
              <strong>{displayProduct}</strong>
              {productBuild && <span class="rab-n-site-build">build {productBuild}</span>}
              {env?.cluster ? (
                <span class={clustered ? 'rab-n-tag rab-n-tag-supported' : 'rab-n-tag'}>
                  {clustered ? `Cluster · ${plural(nodeCount, 'node')}` : 'Standalone'}
                </span>
              ) : (
                node.label && <span class="rab-n-tag">{node.label}</span>
              )}
              {urlMismatch && (
                <span
                  class="rab-n-tag rab-n-tag-deprecated"
                  data-testid="site-dialog-url-mismatch"
                  {...tipProps({
                    title: 'Base URL origin mismatch',
                    body: `Configured base URL is ${urlMismatch.canonicalOrigin}, while this browser tab is on ${urlMismatch.browserOrigin}. Check reverse-proxy or Base URL settings.`,
                    tone: 'warn',
                  })}
                >
                  Base URL mismatch
                </span>
              )}
            </div>
            <button
              type="button"
              class={'rab-n-site-pin-btn' + (pinned ? ' is-pinned' : '')}
              aria-pressed={pinned}
              aria-label={pinned ? 'Unpin dialog' : 'Pin dialog'}
              data-testid="site-dialog-pin"
              onClick={() => setPinned(!pinned)}
            >
              <svg class="rab-n-svg" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{pinned ? 'Pinned' : 'Pin'}</span>
            </button>
          </div>

          <div class="rab-n-site-url-row">
            {safeSiteUrl ? (
              <a
                class="rab-n-site-url-link"
                href={safeSiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="site-dialog-url"
              >
                <span>{urlParts.full || urlParts.display}</span>
                <svg class="rab-n-svg" width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M9 3h4v4M13 3L7.5 8.5M11.5 9.5V13h-8.5V4.5H6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </a>
            ) : (
              <code class="rab-n-site-url-code">{urlParts.full || urlParts.display}</code>
            )}
            <CopyButton
              look="site-icon"
              text={() => urlParts.full || urlParts.display}
              label="Copy instance URL"
              tip={null}
              testId="site-dialog-copy-url-icon"
            />
          </div>

          <div class="rab-n-site-actions">
            {safeSiteUrl && (
              <a
                class="rab-n-site-action"
                href={safeSiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="site-dialog-open"
              >
                <svg class="rab-n-svg" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M9 3h4v4M13 3L7.5 8.5M11.5 9.5V13h-8.5V4.5H6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                Open instance
              </a>
            )}
            <CopyButton
              look="site"
              text={() => urlParts.full || urlParts.display}
              label="Copy URL"
              tip={null}
              testId="site-dialog-copy-url"
            />
            <CopyButton
              look="site"
              text={summaryText}
              label="Copy summary"
              doneLabel="Copied summary"
              tip={{ title: 'Copy diagnostic summary', body: 'Copy what this dialog shows as text, for a support ticket or a chat.' }}
              testId="site-dialog-copy-summary"
            />
            {scalpelEnabled && (
              <a
                class="rab-n-site-action"
                href={`${cleanBase}/plugins/servlet/live-scalpel`}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="site-dialog-scalpel"
              >
                <svg class="rab-n-svg" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M2 8.5h2.4l1.6-4.5 2.4 8 1.8-5 1.3 1.5H14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>Live Scalpel</span>
                {scalpelVer && <span class="rab-n-site-action-badge">v{scalpelVer}</span>}
              </a>
            )}
            {(summary?.admin || summary?.sysadmin) && (
              <a
                class="rab-n-site-action"
                href={`${cleanBase}/plugins/servlet/rest-api-browser/admin`}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="site-dialog-admin"
              >
                <span>Admin &amp; MCP</span>
              </a>
            )}
          </div>
        </div>

        <div class="rab-n-site-pop-body">
          <div class="rab-n-site-kpis">
            <div class="rab-n-site-kpi">
              <div class="rab-n-site-kpi-label">Node</div>
              <div class="rab-n-site-kpi-val">{node.nodeName || node.nodeId || env?.host || 'Single node'}</div>
              <div class="rab-n-site-kpi-sub">
                {node.nodeId && <span class="rab-n-card-mono">{node.nodeId}</span>}
                {env && env.pid > 0 && <span>{node.nodeId ? ' · ' : ''}PID {env.pid}</span>}
                {!node.nodeId && !env && <span>Session node</span>}
              </div>
            </div>

            {env && liveUptimeMs >= 0 && (
              <div class="rab-n-site-kpi" data-testid="site-dialog-uptime">
                <div class="rab-n-site-kpi-label">JVM uptime</div>
                <div class="rab-n-site-kpi-val">{formatUptime(liveUptimeMs)}</div>
                <div class="rab-n-site-kpi-sub">
                  {clustered && env.cluster.uptimeMs >= 0
                    ? `cluster up ${formatUptime(env.cluster.uptimeMs)}`
                    : `Java ${env.vm.specVersion || env.vm.version}${env.os.cpus > 0 ? ` · ${plural(env.os.cpus, 'CPU')}` : ''}`}
                </div>
              </div>
            )}

            {heapSummary && (
              <div class="rab-n-site-kpi" data-testid="site-dialog-heap">
                <div class="rab-n-site-kpi-label">
                  <span>{heapSummary.hasMax ? 'JVM heap' : 'Heap committed'}</span>
                  <span class={'rab-n-site-heap-pct is-' + heapSummary.tone}>{heapSummary.pct}%</span>
                </div>
                <div class="rab-n-site-kpi-val">{heapSummary.usedText} / {heapSummary.totalText}</div>
                <div class="rab-n-site-bar" aria-hidden="true">
                  <span class={'rab-n-site-bar-fill is-' + heapSummary.tone} style={{ width: `${heapSummary.pct}%` }} />
                </div>
              </div>
            )}

            {summary && (
              <div class="rab-n-site-kpi">
                <div class="rab-n-site-kpi-label">REST catalog</div>
                <div class="rab-n-site-kpi-val">
                  {stats.operations.toLocaleString()} ops · {plural(stats.modules, 'module')}
                </div>
                <div class="rab-n-site-kpi-sub">
                  {summary.complete ? 'Complete' : `Indexing ${summary.progress.done}/${summary.progress.total}`}
                  {stats.waiting > 0 && ` · ${stats.waiting} lazy`}
                  {stats.failed > 0 && ` · ${stats.failed} failed`}
                </div>
              </div>
            )}
          </div>

          {nodes.length > 0 && (
            <div class="rab-n-site-section" data-testid="site-dialog-cluster">
              <div class="rab-n-site-sec-head">
                <span class="rab-n-site-sec-title">Cluster nodes ({nodeCount})</span>
                {env?.cluster.name && <span class="rab-n-tag">{env.cluster.name}</span>}
              </div>
              <div class="rab-n-site-nodes">
                {nodes.map((n, idx) => (
                  <div key={n.id || idx} class={'rab-n-site-node' + (n.local ? ' is-local' : '')}>
                    <div class="rab-n-site-node-main">
                      {n.name && <strong>{n.name}</strong>}
                      {n.id && <code class="rab-n-card-mono">{n.id}</code>}
                      {n.local && <span class="rab-n-tag rab-n-tag-access-unlicensedsiteaccess">this</span>}
                    </div>
                    <div class="rab-n-site-node-meta">
                      {n.address && <span class="rab-n-card-mono rab-n-card-note">{n.address}</span>}
                      <span class={nodeStateTagClass(n.state || 'ACTIVE')}>{(n.state || 'ACTIVE').toUpperCase()}</span>
                      {n.id && <CopyButton look="site-icon" text={() => n.id} label={`Copy node ID ${n.id}`} tip={null} />}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <dl class="rab-n-card-facts rab-n-site-facts">
            {env?.host && (
              <>
                <dt>Host</dt>
                <dd class="rab-n-site-fact-copy">
                  <span class="rab-n-card-mono">{env.host}</span>
                  {env.pid > 0 && <span class="rab-n-card-note"> · PID {env.pid}</span>}
                  <CopyButton look="site-icon" text={() => env.host} label="Copy hostname" tip={null} />
                </dd>
              </>
            )}
            {env && (env.vm.name || env.vm.version) && (
              <>
                <dt>JVM</dt>
                <dd>
                  {[env.vm.name, env.vm.version].filter(Boolean).join(' ')}
                  {env.vm.vendor && <span class="rab-n-card-note"> ({env.vm.vendor})</span>}
                </dd>
              </>
            )}
            {env && env.os.name && (
              <>
                <dt>OS</dt>
                <dd>
                  {env.os.name} {env.os.arch}
                  {env.os.cpus > 0 && <span class="rab-n-card-note"> · {plural(env.os.cpus, 'CPU')}</span>}
                </dd>
              </>
            )}
            {env && (env.runtime.pluginsTotal > 0 || env.runtime.bundlesTotal > 0) && (
              <>
                <dt>Runtime</dt>
                <dd>
                  {env.runtime.pluginsEnabled}/{env.runtime.pluginsTotal} plugins enabled
                  {env.runtime.bundlesTotal > 0 && (
                    <span class="rab-n-card-note">
                      {' '}· {env.runtime.bundlesActive}/{env.runtime.bundlesTotal} OSGi bundles active
                    </span>
                  )}
                </dd>
              </>
            )}
            {summary && (
              <>
                <dt>Catalog</dt>
                <dd class="rab-n-site-fact-copy">
                  <span class="rab-n-card-mono">{summary.hash.slice(0, 12)}</span>
                  <CopyButton look="site-icon" text={() => summary.hash} label="Copy catalog hash" tip={null} />
                  <span class="rab-n-card-note">
                    {stats.supported} supported · {stats.internal} internal · {stats.app} app
                  </span>
                </dd>
              </>
            )}
            <dt>Session</dt>
            <dd class="rab-n-site-fact-session">
              <span>{user || 'Authenticated user'}</span>
              <span class={roleTagCls}>{roleLabel}</span>
            </dd>
          </dl>

          {pathRows.length > 0 && (
            <div class="rab-n-site-section" data-testid="site-dialog-paths">
              <div class="rab-n-site-sec-head">
                <span class="rab-n-site-sec-title">Runtime paths</span>
              </div>
              <div class="rab-n-site-paths">
                {pathRows.map((row) => (
                  <div key={row.label} class="rab-n-site-path-row">
                    <span class="rab-n-site-path-label">{row.label}</span>
                    <code class="rab-n-site-path-val">{row.value}</code>
                    <CopyButton look="site-icon" text={() => row.value} label={`Copy ${row.label}`} tip={null} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div class="rab-n-site-pop-foot">
          <span class={'rab-n-site-foot-hint' + (pinned ? ' pinned' : '')}>
            <svg class="rab-n-svg" width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {pinned
              ? <span>Pinned: <kbd>Esc</kbd> or a click outside closes it</span>
              : <span>Click URL badge, Pin or <kbd>Alt</kbd>+<kbd>P</kbd> to keep open</span>}
          </span>
          {fetchedAt > 0 && (
            <span class="rab-n-card-note">
              Sampled {new Date(fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
