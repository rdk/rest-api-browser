import { normalizeOrigin } from '../lib/text';
import { isLoginAnswer } from './catalog';
import { moduleReason } from './explain';
import type { Summary } from './types';

export interface ClusterNode {
  id: string;
  name: string;
  address: string;
  state: string;
  local: boolean;
}

export interface ClusterInfo {
  clustered: boolean;
  name: string;
  nodeId: string;
  nodeName: string;
  uptimeMs: number;
  nodeCount: number;
  nodes: ClusterNode[];
}

export interface RuntimePaths {
  home: string;
  sharedHome: string;
  install: string;
  javaHome: string;
  tempDir: string;
}

export interface HeapUsage {
  used: number;
  committed: number;
  max: number;
}

export interface VmInfo {
  name: string;
  version: string;
  vendor: string;
  specVersion: string;
}

export interface OsInfo {
  name: string;
  arch: string;
  cpus: number;
}

export interface RuntimeCounts {
  pluginsEnabled: number;
  pluginsTotal: number;
  bundlesActive: number;
  bundlesTotal: number;
}

export interface LiveScalpelCompanion {
  enabled: boolean;
  version?: string;
}

export interface EnvironmentInfo {
  format: 1;
  ts: number;
  baseUrl: string;
  contextPath: string;
  host: string;
  pid: number;
  uptimeMs: number;
  startTimeMs: number;
  product: { name: string; version: string; build: string };
  plugin: { version: string };
  vm: VmInfo;
  os: OsInfo;
  heap: HeapUsage;
  cluster: ClusterInfo;
  paths: RuntimePaths;
  runtime: RuntimeCounts;
  companions: { liveScalpel: LiveScalpelCompanion };
}

export interface HeaderNodeHint {
  nodeId: string;
  nodeName: string;
}

export interface EnvironmentFetchResult {
  env: EnvironmentInfo;
  headerNode: HeaderNodeHint;
  fetchedAt: number;
}

export interface SiteUrlParts {
  full: string;
  display: string;
  host: string;
  path: string;
}

export interface HeapSummary {
  usedText: string;
  totalText: string;
  pct: number;
  tone: 'ok' | 'warn' | 'crit';
  hasMax: boolean;
}

export interface CatalogStats {
  operations: number;
  modules: number;
  ok: number;
  waiting: number;
  failed: number;
  pending: number;
  excluded: number;
  supported: number;
  internal: number;
  app: number;
}

export function stripProtocol(url: string): string {
  return url.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '');
}

export function splitSiteUrl(url: string): SiteUrlParts {
  const full = url.trim().replace(/\/+$/, '');
  const display = stripProtocol(full);
  const slash = display.indexOf('/');
  const host = slash < 0 ? display : display.slice(0, slash);
  const path = slash < 0 ? '' : display.slice(slash);
  return { full, display, host, path };
}

export function formatUptime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 1) return '< 1s';
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) return `${totalMin}m ${sec}s`;
  const totalHours = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (totalHours < 24) return `${totalHours}h ${min}m`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return `${days}d ${hours}h`;
}

function formatMemoryAmount(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1)} MB`;
}

export function formatHeapSummary(heap: HeapUsage | undefined): HeapSummary | null {
  if (!heap || !Number.isFinite(heap.used) || heap.used < 0) return null;
  const hasMax = Number.isFinite(heap.max) && heap.max > 0;
  const den = hasMax ? heap.max : heap.committed;
  if (!Number.isFinite(den) || den <= 0) return null;
  const pct = Math.min(100, Math.max(0, Math.round((heap.used / den) * 100)));
  const tone: HeapSummary['tone'] = hasMax && pct >= 90 ? 'crit' : hasMax && pct >= 75 ? 'warn' : 'ok';
  return {
    usedText: formatMemoryAmount(heap.used),
    totalText: formatMemoryAmount(den),
    pct,
    tone,
    hasMax,
  };
}

export function computeCatalogStats(summary: Summary | null, operationsCount: number): CatalogStats {
  const stats: CatalogStats = {
    operations: operationsCount,
    modules: summary?.modules.length ?? 0,
    ok: 0,
    waiting: 0,
    failed: 0,
    pending: 0,
    excluded: 0,
    supported: 0,
    internal: 0,
    app: 0,
  };
  for (const m of summary?.modules ?? []) {
    if (m.stability === 'supported') stats.supported++;
    else if (m.stability === 'internal') stats.internal++;
    else stats.app++;

    if (m.state === 'ok') {
      stats.ok++;
    } else if (m.state === 'pending') {
      stats.pending++;
    } else {
      const kind = moduleReason(m)?.kind;
      if (kind === 'waiting') stats.waiting++;
      else if (kind === 'skipped') stats.excluded++;
      else stats.failed++;
    }
  }
  return stats;
}

export function resolveNodeIdentity(
  summaryNodeId?: string,
  env?: EnvironmentInfo | null,
  headerNode?: HeaderNodeHint | null,
): { nodeId: string; nodeName: string; label: string } {
  const local = env?.cluster?.nodes?.find((n) => n.local);
  const nodeId = (env?.cluster?.nodeId || local?.id || summaryNodeId || headerNode?.nodeId || '').trim();
  const nodeName = (env?.cluster?.nodeName || local?.name || headerNode?.nodeName || '').trim();
  const label = nodeName && nodeId && nodeName !== nodeId
    ? `${nodeName} (${nodeId})`
    : (nodeName || nodeId);
  return { nodeId, nodeName, label };
}

export function extractHeaderNode(headers: Headers): HeaderNodeHint {
  const nodeId = (
    headers.get('X-Confluence-Cluster-Node')
    || headers.get('X-ANODEID')
    || headers.get('X-Node-Id')
    || ''
  ).trim();
  const nodeName = (headers.get('X-Confluence-Cluster-Node-Name') || '').trim();
  return { nodeId, nodeName };
}

/**
 * Compares the product's canonical base URL origin with the browser's current `location.origin`, returning both
 * normalized origins when they diverge (common reverse-proxy misconfiguration) or `null` when aligned or relative.
 */
export function detectBaseUrlMismatch(
  canonicalBaseUrl: string | undefined,
  browserOrigin: string | undefined,
): { canonicalOrigin: string; browserOrigin: string } | null {
  const canonicalOrigin = normalizeOrigin(canonicalBaseUrl);
  const currentOrigin = normalizeOrigin(browserOrigin);
  if (!canonicalOrigin || !currentOrigin) return null;
  return canonicalOrigin === currentOrigin ? null : { canonicalOrigin, browserOrigin: currentOrigin };
}

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown, missing = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : missing);

/**
 * The /environment answer with every field the page reads present and of its type: a server of another version,
 * or one that could not read a part (no cluster manager, no heap bean), leaves fields out, and the dialog and the
 * copied summary read them without a check. A missing text is "", a missing count 0, a missing time or heap
 * figure -1 (unknown).
 * Null when it is not the format this page knows.
 */
export function environmentOf(raw: unknown): EnvironmentInfo | null {
  const r = obj(raw);
  if (r.format !== 1) return null;
  const product = obj(r.product);
  const vm = obj(r.vm);
  const os = obj(r.os);
  const heap = obj(r.heap);
  const cluster = obj(r.cluster);
  const paths = obj(r.paths);
  const runtime = obj(r.runtime);
  const scalpel = obj(obj(r.companions).liveScalpel);
  return {
    format: 1,
    ts: num(r.ts),
    baseUrl: str(r.baseUrl),
    contextPath: str(r.contextPath),
    host: str(r.host),
    pid: num(r.pid, -1),
    uptimeMs: num(r.uptimeMs, -1),
    startTimeMs: num(r.startTimeMs, -1),
    product: { name: str(product.name), version: str(product.version), build: str(product.build) },
    plugin: { version: str(obj(r.plugin).version) },
    vm: { name: str(vm.name), version: str(vm.version), vendor: str(vm.vendor), specVersion: str(vm.specVersion) },
    os: { name: str(os.name), arch: str(os.arch), cpus: num(os.cpus) },
    heap: { used: num(heap.used, -1), committed: num(heap.committed, -1), max: num(heap.max, -1) },
    cluster: {
      clustered: cluster.clustered === true,
      name: str(cluster.name),
      nodeId: str(cluster.nodeId),
      nodeName: str(cluster.nodeName),
      uptimeMs: num(cluster.uptimeMs, -1),
      nodeCount: num(cluster.nodeCount),
      nodes: (Array.isArray(cluster.nodes) ? cluster.nodes : []).map((n) => {
        const node = obj(n);
        return { id: str(node.id), name: str(node.name), address: str(node.address), state: str(node.state), local: node.local === true };
      }),
    },
    paths: {
      home: str(paths.home), sharedHome: str(paths.sharedHome), install: str(paths.install),
      javaHome: str(paths.javaHome), tempDir: str(paths.tempDir),
    },
    runtime: {
      pluginsEnabled: num(runtime.pluginsEnabled), pluginsTotal: num(runtime.pluginsTotal),
      bundlesActive: num(runtime.bundlesActive), bundlesTotal: num(runtime.bundlesTotal),
    },
    companions: {
      liveScalpel: { enabled: scalpel.enabled === true, ...(typeof scalpel.version === 'string' ? { version: scalpel.version } : {}) },
    },
  };
}

export async function fetchEnvironment(
  baseUrl: string,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<EnvironmentFetchResult | null> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  try {
    const res = await fetchFn(`${cleanBase}/rest/restbrowser/1/environment`, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok || isLoginAnswer(res, true)) return null;
    const env = environmentOf(await res.json());
    if (!env) return null;
    const headerNode = extractHeaderNode(res.headers);
    return { env, headerNode, fetchedAt: Date.now() };
  } catch {
    return null;
  }
}

export interface EnvironmentSummaryInput {
  siteUrl: string;
  productLabel: string;
  version: string;
  summary: Summary | null;
  operationsCount: number;
  env?: EnvironmentInfo | null;
  headerNode?: HeaderNodeHint | null;
  liveUptimeMs?: number;
  user?: string;
}

export function formatEnvironmentSummaryText(opts: EnvironmentSummaryInput): string {
  const { siteUrl, productLabel, version, summary, operationsCount, env, headerNode, liveUptimeMs, user } = opts;
  const lines: string[] = [];
  const fullUrl = (env?.baseUrl || siteUrl || '').replace(/\/+$/, '');
  if (fullUrl) lines.push(`Instance URL: ${fullUrl}`);

  const prodName = env?.product?.name ? `${env.product.name} ${env.product.version}`.trim() : productLabel;
  const build = env?.product?.build || summary?.product.build;
  if (prodName) lines.push(`Product: ${prodName}${build ? ` (build ${build})` : ''}`);

  const rabVersion = env?.plugin?.version || version;
  if (rabVersion) lines.push(`REST API Browser: v${rabVersion}`);

  const node = resolveNodeIdentity(summary?.nodeId, env, headerNode);
  if (env?.cluster) {
    const cl = env.cluster;
    const topo = cl.clustered
      ? `Data Center (${cl.nodeCount} ${cl.nodeCount === 1 ? 'node' : 'nodes'}${cl.name ? `, ${cl.name}` : ''})`
      : 'Standalone (single node)';
    lines.push(`Cluster: ${topo}`);
    if (node.label) lines.push(`Node: ${node.label}`);
  } else if (node.label) {
    lines.push(`Node: ${node.label}`);
  }

  if (env) {
    const uptime = formatUptime(liveUptimeMs ?? env.uptimeMs);
    const meta: string[] = [];
    if (env.host) meta.push(`host ${env.host}`);
    if (env.pid > 0) meta.push(`PID ${env.pid}`);
    if (uptime !== '—') meta.push(`up ${uptime}`);
    if (meta.length) lines.push(`Process: ${meta.join(' · ')}`);

    const vmLine = `${env.vm.name} ${env.vm.version}`.trim();
    if (vmLine || env.os.name) {
      const osPart = env.os.name ? ` · ${env.os.name} ${env.os.arch} (${env.os.cpus} CPUs)` : '';
      lines.push(`JVM & OS: ${vmLine}${env.vm.vendor ? ` (${env.vm.vendor})` : ''}${osPart}`);
    }
    const heap = formatHeapSummary(env.heap);
    if (heap) lines.push(`JVM Heap: ${heap.usedText} / ${heap.totalText} (${heap.pct}%)`);

    if (env.runtime.pluginsTotal > 0 || env.runtime.bundlesTotal > 0) {
      lines.push(
        `Runtime: ${env.runtime.pluginsEnabled}/${env.runtime.pluginsTotal} plugins enabled · `
        + `${env.runtime.bundlesActive}/${env.runtime.bundlesTotal} OSGi bundles active`,
      );
    }
  }

  if (summary) {
    const stats = computeCatalogStats(summary, operationsCount);
    const stateLabel = summary.complete ? 'complete' : `indexing ${summary.progress.done}/${summary.progress.total}`;
    lines.push(`Catalog: ${stats.operations.toLocaleString()} ops in ${stats.modules} modules (${stateLabel}, hash ${summary.hash})`);
  }

  if (user) {
    const role = summary?.sysadmin ? 'System admin' : summary?.admin ? 'Admin' : 'Licensed user';
    lines.push(`Session: ${user} (${role})`);
  }

  if (env?.paths) {
    const p = env.paths;
    if (p.home) lines.push(`Local home: ${p.home}`);
    if (p.sharedHome && p.sharedHome !== p.home) lines.push(`Shared home: ${p.sharedHome}`);
    if (p.install) lines.push(`Install: ${p.install}`);
    if (p.javaHome) lines.push(`Java home: ${p.javaHome}`);
    if (p.tempDir) lines.push(`Temp dir: ${p.tempDir}`);
  }

  return lines.join('\n');
}
