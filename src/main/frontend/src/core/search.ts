import { accessFact } from './facts';
import type { Matcher, RouteMatch } from './routes';
import { joinPaths, trimOpPath } from '../lib/jaxrs-router';
import type { Index, Module, Operation, Origin, Stability, Summary } from './types';

export interface SearchRow {
  op: Operation;
  module: Module;
  hay: string;        // lowercased: method, full path, plugin name & key, operation summary/description, DTO types, access
  path: string;       // lowercased module path + "/" + op path (joinPaths: one slash, none at the ends)
  rank: number;       // 0 supported, 1 internal, 2 app
  stability: Stability;
  origin: Origin;
}

export interface Filters {
  supportedOnly?: boolean;
  methods?: string[];  // 'OTHER' means anything but GET, POST, PUT, PATCH, DELETE
  origin?: Origin;
  access?: string;
  deprecatedOnly?: boolean;
}

export interface ParsedSearchQuery {
  textTokens: string[];
  methods?: string[];
  origin?: Origin;
  access?: string;
  deprecatedOnly?: boolean;
}

const STABILITY_RANK: Record<Stability, number> = { supported: 0, internal: 1, app: 2 };
const MAIN_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const ORIGIN_ORDER: Origin[] = ['product', 'bundled', 'user'];

export function buildRows(summary: Summary, index: Index): SearchRow[] {
  const modules = new Map(summary.modules.map((m) => [m.id, m]));
  const rows: SearchRow[] = [];
  for (const op of index.operations) {
    const module = modules.get(op.module);
    if (!module) continue;
    // as the list shows it: an operation on the module's root is "api/", so a search for "api/" or "/" finds it too
    const path = (joinPaths(module.path, op.path) + (trimOpPath(op.path) ? '' : '/')).toLowerCase();
    const extra = [
      module.plugin.key,
      op.summary,
      op.description,
      op.bodyType,
      op.returnType,
      op.access,
      op.deprecated ? 'deprecated' : '',
    ].filter(Boolean).join(' ');
    rows.push({
      op,
      module,
      path,
      hay: `${op.method} ${path} ${module.plugin.name}${extra ? ' ' + extra : ''}`.toLowerCase(),
      rank: Object.hasOwn(STABILITY_RANK, module.stability) ? STABILITY_RANK[module.stability] : 2,
      stability: module.stability,
      origin: module.origin,
    });
  }
  return rows;
}

const HTTP_VERB_PREFIX = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(.+)$/i;

/**
 * Parses a pasted live REST URL or path query (e.g. `https://host/jira/rest/api/2/issue/PROJ-1?expand=names`
 * or `GET /rest/api/2/issue/PROJ-1`) and resolves matching catalog operations + extracted path/query parameter values.
 */
export function matchUrlQuery(
  rows: SearchRow[],
  query: string,
  matcher: Matcher | undefined,
  filters: Filters = {},
): Map<string, RouteMatch> {
  const byKey = new Map<string, RouteMatch>();
  if (!matcher) return byKey;
  const trimmed = query.trim();
  if (!trimmed) return byKey;
  let methodHint: string | undefined;
  let candidate = trimmed;
  const verbMatch = HTTP_VERB_PREFIX.exec(trimmed);
  if (verbMatch) {
    methodHint = verbMatch[1].toUpperCase();
    candidate = verbMatch[2].trim();
  }
  const looksLikeUrl = candidate.startsWith('/')
    || /^https?:\/\//i.test(candidate)
    || candidate.includes('/rest/')
    || (candidate.includes('/') && candidate.includes('?'));
  if (!looksLikeUrl) return byKey;

  if (/^https?:\/\//i.test(candidate)) {
    try {
      const u = new URL(candidate);
      candidate = u.pathname + u.search;
    } catch {
      return byKey;
    }
  }
  const restIdx = candidate.indexOf('/rest/');
  if (restIdx >= 0) {
    candidate = candidate.slice(restIdx);
  } else {
    candidate = '/rest/' + candidate.replace(/^\/+/, '');
  }

  const allowedMethods = filters.methods && filters.methods.length
    ? new Set(filters.methods.map((m) => m.toUpperCase()))
    : null;
  const hit = matcher.match(candidate);
  if (!hit) return byKey;

  const siblings = rows.filter(
    (r) => r.op.module === hit.op.module
      && r.op.path === hit.op.path
      && (!filters.supportedOnly || r.stability === 'supported')
      && (!allowedMethods || methodAllowed(r.op.method, allowedMethods))
      && (!filters.origin || r.origin === filters.origin)
      && (!filters.access || matchesAccessFilter(r.op.access, filters.access))
      && (!filters.deprecatedOnly || !!r.op.deprecated)
      && (!methodHint || r.op.method.toUpperCase() === methodHint),
  ).sort((a, b) => byMethod(a.op.method, b.op.method));

  for (const s of siblings) {
    byKey.set(s.op.key, { ...hit, op: s.op });
  }
  return byKey;
}

function methodAllowed(method: string, methods: Set<string>): boolean {
  const m = method.toUpperCase();
  return methods.has(m) || (methods.has('OTHER') && !MAIN_METHODS.includes(m));
}

// Number of tokens that occur at the start of a path segment.
function segmentHits(path: string, tokens: string[]): number {
  let hits = 0;
  for (const t of tokens) {
    for (let i = path.indexOf(t); i >= 0; i = path.indexOf(t, i + 1)) {
      if (i === 0 || path[i - 1] === '/' || path[i - 1] === '{') {
        hits++;
        break;
      }
    }
  }
  return hits;
}

function matchesAccessFilter(opAccess: string | undefined, filterAccess: string): boolean {
  const f = filterAccess.trim().toLowerCase();
  if (!f) return true;
  const raw = (opAccess ?? '').toLowerCase();
  const tone = accessFact(opAccess)?.tone;
  if (f === 'anonymous' || f === 'anon') return tone === 'open' || tone === 'unlicensed';
  if (f === 'open') return tone === 'open';
  if (f === 'unlicensed') return tone === 'unlicensed';
  if (f === 'licensed') return tone === 'licensed' || !opAccess;
  if (f === 'admin') return tone === 'admin' || tone === 'sysadmin';
  if (f === 'sysadmin') return tone === 'sysadmin';
  return raw.includes(f);
}

/** Parses inline structured filter prefixes (`method:POST`, `origin:user`, `app:user`, `access:anonymous`, `is:deprecated`). */
export function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
  const trimmed = rawQuery.trim();
  if (!trimmed) return { textTokens: [] };
  if (HTTP_VERB_PREFIX.test(trimmed) || /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/') || trimmed.includes('/rest/')) {
    return { textTokens: trimmed.toLowerCase().split(/\s+/).filter(Boolean) };
  }
  const textTokens: string[] = [];
  let methods: string[] | undefined;
  let origin: Origin | undefined;
  let access: string | undefined;
  let deprecatedOnly: boolean | undefined;

  for (const raw of trimmed.split(/\s+/)) {
    const lower = raw.toLowerCase();
    if (!lower) continue;
    if (lower.startsWith('method:')) {
      const vals = lower.slice(7).split(',').map((v) => v.trim().toUpperCase()).filter(Boolean);
      if (vals.length) methods = [...(methods ?? []), ...vals];
      else textTokens.push(lower);
    } else if (lower.startsWith('origin:') || lower.startsWith('app:')) {
      const val = lower.slice(lower.indexOf(':') + 1);
      if (val === 'user' || val === 'app' || val === 'true' || val === 'yes') origin = 'user';
      else if (val === 'product') origin = 'product';
      else if (val === 'bundled') origin = 'bundled';
      else textTokens.push(lower);
    } else if (lower.startsWith('access:')) {
      const val = lower.slice(7).trim();
      if (val) access = val;
      else textTokens.push(lower);
    } else if (lower === 'is:deprecated' || lower === 'deprecated:true') {
      deprecatedOnly = true;
    } else {
      textTokens.push(lower);
    }
  }
  return { textTokens, methods, origin, access, deprecatedOnly };
}

export function search(
  rows: SearchRow[],
  query: string,
  filters: Filters = {},
  matcher?: Matcher,
  precomputedUrlMatches?: Map<string, RouteMatch>,
): SearchRow[] {
  const parsed = parseSearchQuery(query);
  const tokens = parsed.textTokens;
  const effectiveOrigin = filters.origin ?? parsed.origin;
  const effectiveAccess = filters.access ?? parsed.access;
  const effectiveDeprecated = filters.deprecatedOnly || parsed.deprecatedOnly;
  const propMethods = filters.methods && filters.methods.length ? new Set(filters.methods.map((m) => m.toUpperCase())) : null;
  const queryMethods = parsed.methods && parsed.methods.length ? new Set(parsed.methods.map((m) => m.toUpperCase())) : null;

  const hits: { row: SearchRow; seg: number }[] = [];
  outer: for (const row of rows) {
    if (filters.supportedOnly && row.stability !== 'supported') continue;
    if (propMethods && !methodAllowed(row.op.method, propMethods)) continue;
    if (queryMethods && !methodAllowed(row.op.method, queryMethods)) continue;
    if (effectiveOrigin && row.origin !== effectiveOrigin) continue;
    if (effectiveAccess && !matchesAccessFilter(row.op.access, effectiveAccess)) continue;
    if (effectiveDeprecated && !row.op.deprecated) continue;
    for (const t of tokens) if (!row.hay.includes(t)) continue outer;
    hits.push({ row, seg: tokens.length ? segmentHits(row.path, tokens) : 0 });
  }
  if (!tokens.length) {
    // browse mode: groupRows re-sorts per module, so a stable partition by rank is enough
    return hits.map((h) => h.row).sort((a, b) => a.rank - b.rank);
  }
  hits.sort(
    (a, b) =>
      a.row.rank - b.row.rank ||
      b.seg - a.seg ||
      a.row.path.length - b.row.path.length ||
      (a.row.path < b.row.path ? -1 : a.row.path > b.row.path ? 1 : 0) ||
      byMethod(a.row.op.method, b.row.op.method),
  );
  const ordered = hits.map((h) => h.row);
  const urlMatches = precomputedUrlMatches ?? (matcher ? matchUrlQuery(rows, query, matcher, filters) : undefined);
  if (urlMatches && urlMatches.size > 0) {
    const urlRows: SearchRow[] = [];
    for (const key of urlMatches.keys()) {
      const r = rows.find((x) => x.op.key === key);
      if (r) urlRows.push(r);
    }
    const seen = new Set(urlRows.map((r) => r.op.key));
    return [...urlRows, ...ordered.filter((r) => !seen.has(r.op.key))];
  }
  return ordered;
}

export type GroupRow = { kind: 'module'; module: Module; count: number } | { kind: 'op'; op: Operation };

function methodOrder(method: string): number {
  const i = MAIN_METHODS.indexOf(method.toUpperCase());
  return i < 0 ? MAIN_METHODS.length : i;
}

// GET, POST, PUT, PATCH, DELETE, then the others by name.
function byMethod(a: string, b: string): number {
  return methodOrder(a) - methodOrder(b) || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * The list in modules: each module's row, then its operations unless it is collapsed. Failed and pending modules
 * show even without operations, so their state is seen; with `supportedOnly` only the supported ones do.
 */
export function groupRows(
  summary: Summary,
  rows: SearchRow[],
  collapsed: Set<string> = new Set(),
  opts: { supportedOnly?: boolean } = {},
): GroupRow[] {
  const byModule = new Map<string, SearchRow[]>();
  for (const row of rows) {
    const list = byModule.get(row.module.id);
    if (list) list.push(row);
    else byModule.set(row.module.id, [row]);
  }
  const modules = summary.modules
    .filter((m) => byModule.has(m.id) || (m.state !== 'ok' && (!opts.supportedOnly || m.stability === 'supported')))
    .sort(
      (a, b) => {
        const ao = ORIGIN_ORDER.indexOf(a.origin);
        const bo = ORIGIN_ORDER.indexOf(b.origin);
        return ((ao < 0 ? ORIGIN_ORDER.length : ao) - (bo < 0 ? ORIGIN_ORDER.length : bo)) ||
          ((Object.hasOwn(STABILITY_RANK, a.stability) ? STABILITY_RANK[a.stability] : 2)
            - (Object.hasOwn(STABILITY_RANK, b.stability) ? STABILITY_RANK[b.stability] : 2)) ||
          (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      },
    );
  const out: GroupRow[] = [];
  for (const module of modules) {
    const list = byModule.get(module.id) ?? [];
    out.push({ kind: 'module', module, count: list.length });
    if (collapsed.has(module.id)) continue;
    const sorted = [...list].sort(
      (a, b) =>
        (a.op.path < b.op.path ? -1 : a.op.path > b.op.path ? 1 : 0) || byMethod(a.op.method, b.op.method),
    );
    for (const row of sorted) out.push({ kind: 'op', op: row.op });
  }
  return out;
}
