import { isCredentialHeader, isCredentialParam, isSecretMember } from '../lib/http-redact/redact';
import { dict, safeDecode } from '../lib/text';
import type { Draft } from './operationform';
import type { Module, Operation } from './types';

export interface RouteState {
  op?: string;
  path: Record<string, string>;
  q: Record<string, string[]>;
  h: Record<string, string>;
  form?: Record<string, string[]>;
  className?: string;
  method?: string;
  line?: number;
  lineMode?: 'decompiled';
  fromBundle?: number;
  supportedOnly?: boolean;
}

// The names come from the URL, so the maps have no prototype (dict): "constructor" or "__proto__" is a name like any other.
const decode = (s: string) => safeDecode(s, true);

function positiveInt(raw: string): number | undefined {
  if (!/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

function nonNegativeInt(raw: string): number | undefined {
  if (!/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

export function parseState(search: string): RouteState {
  const state: RouteState = { path: dict(), q: dict(), h: dict() };
  for (const pair of search.replace(/^\?/, '').split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = decode(eq < 0 ? pair : pair.slice(0, eq));
    const value = eq < 0 ? '' : decode(pair.slice(eq + 1));
    if (key === 'op') state.op = value;
    else if (key === 'class' && value.trim()) state.className = value.trim();
    else if (key === 'method' && value.trim()) state.method = value.trim();
    else if (key === 'line') {
      const n = positiveInt(value);
      if (n !== undefined) state.line = n;
    } else if (key === 'lineMode' && value.trim() === 'decompiled') state.lineMode = 'decompiled';
    else if (key === 'fromBundle') {
      const n = nonNegativeInt(value);
      if (n !== undefined) state.fromBundle = n;
    } else if (key === 'supportedOnly') {
      if (value === '1' || value === 'true') state.supportedOnly = true;
      else if (value === '0' || value === 'false') state.supportedOnly = false;
    } else if (key.startsWith('path.')) state.path[key.slice(5)] = value;
    else if (key.startsWith('q.')) (state.q[key.slice(2)] ??= []).push(value);
    else if (key.startsWith('h.')) state.h[key.slice(2)] = value;
    else if (key.startsWith('form.')) {
      state.form ??= dict();
      (state.form[key.slice(5)] ??= []).push(value);
    }
  }
  return state;
}

export function formatState(state: RouteState): string {
  const e = encodeURIComponent;
  const parts: string[] = [];
  if (state.op !== undefined) parts.push(`op=${e(state.op)}`);
  if (state.className) parts.push(`class=${e(state.className)}`);
  if (state.method) parts.push(`method=${e(state.method)}`);
  if (state.line !== undefined) parts.push(`line=${e(String(state.line))}`);
  if (state.lineMode) parts.push(`lineMode=${e(state.lineMode)}`);
  if (state.fromBundle !== undefined) parts.push(`fromBundle=${e(String(state.fromBundle))}`);
  if (state.supportedOnly !== undefined) parts.push(`supportedOnly=${state.supportedOnly ? '1' : '0'}`);
  for (const [k, v] of Object.entries(state.path)) parts.push(`${e('path.' + k)}=${e(v)}`);
  for (const [k, list] of Object.entries(state.q)) for (const v of list) parts.push(`${e('q.' + k)}=${e(v)}`);
  for (const [k, v] of Object.entries(state.h)) parts.push(`${e('h.' + k)}=${e(v)}`);
  for (const [k, list] of Object.entries(state.form ?? {})) for (const v of list) parts.push(`${e('form.' + k)}=${e(v)}`);
  return parts.length ? '?' + parts.join('&') : '';
}

/**
 * The state without the values that carry credentials, by the names Copy link leaves out (buildOperationShareUrl):
 * what the page may put into the address bar, which the browser's history keeps after the page is gone. The state
 * given is not changed.
 */
export function withoutCredentials(state: RouteState): RouteState {
  const keep = <T>(map: Record<string, T>, secret: (name: string) => boolean): Record<string, T> => {
    const out = dict<T>();
    for (const [k, v] of Object.entries(map)) if (!secret(k)) out[k] = v;
    return out;
  };
  return {
    ...state,
    path: keep(state.path, isCredentialParam),
    q: keep(state.q, isCredentialParam),
    h: keep(state.h, isCredentialHeader),
    ...(state.form ? { form: keep(state.form, isSecretMember) } : {}),
  };
}

const cleanOriginPath = (origin: string, pathname: string) =>
  `${origin.replace(/\/+$/, '')}${pathname.startsWith('/') ? pathname : '/' + pathname}`;

/** Builds a secret-redacted shareable deep-link URL prefilling the operation and non-secret form values. */
export function buildOperationShareUrl(origin: string, pathname: string, op: Operation, draft: Draft): string {
  const path = dict<string>();
  for (const [k, v] of Object.entries(draft.values.path ?? {})) {
    if (!isCredentialParam(k) && v.trim() !== '') path[k] = v;
  }
  const q = dict<string[]>();
  for (const [k, list] of Object.entries(draft.values.query ?? {})) {
    if (isCredentialParam(k) || !Array.isArray(list)) continue;
    const nonEmpty = list.filter((v) => v.trim() !== '');
    if (nonEmpty.length) q[k] = nonEmpty;
  }
  const form = dict<string[]>();
  for (const [k, list] of Object.entries(draft.values.form ?? {})) {
    if (isSecretMember(k) || !Array.isArray(list)) continue;
    const nonEmpty = list.filter((v) => v.trim() !== '');
    if (nonEmpty.length) form[k] = nonEmpty;
  }
  const h = dict<string>();
  for (const [k, v] of Object.entries(draft.values.header ?? {})) {
    if (!isCredentialHeader(k) && v.trim() !== '') h[k] = v;
  }
  for (const c of draft.custom ?? []) {
    const name = c.name.trim();
    if (name && !isCredentialHeader(name) && c.value.trim() !== '') h[name] = c.value;
  }
  const search = formatState({
    op: op.key,
    path,
    q,
    h,
    form: Object.keys(form).length ? form : undefined,
  });
  return cleanOriginPath(origin, pathname) + search;
}

/** Builds a shareable deep-link URL pointing directly to a decompiled class, optional method, and line. */
export function buildSourceShareUrl(
  origin: string,
  pathname: string,
  opts: { className: string; method?: string; line?: number; lineMode?: 'decompiled'; fromBundle?: number },
): string {
  const search = formatState({
    path: dict(),
    q: dict(),
    h: dict(),
    className: opts.className.trim(),
    method: opts.method?.trim() || undefined,
    line: opts.line !== undefined && opts.line > 0 ? opts.line : undefined,
    lineMode: opts.line !== undefined && opts.line > 0 ? opts.lineMode : undefined,
    fromBundle: opts.fromBundle !== undefined && opts.fromBundle >= 0 ? opts.fromBundle : undefined,
  });
  return cleanOriginPath(origin, pathname) + search;
}

/** Builds a Live Scalpel URL preserving `#traces` hash compatibility while prefilling `path` and `method` query params. */
export function buildScalpelTraceUrl(
  baseUrl: string,
  op: Operation,
  module: Module | undefined,
  builtUrl?: string,
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  let tracePath = '';
  if (builtUrl && !builtUrl.includes('{') && !builtUrl.includes('}')) {
    let raw = builtUrl.trim();
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      try {
        raw = new URL(raw).pathname;
      } catch {
        // use raw fallback
      }
    } else {
      const q = raw.indexOf('?');
      if (q >= 0) raw = raw.slice(0, q);
      const h = raw.indexOf('#');
      if (h >= 0) raw = raw.slice(0, h);
    }
    if (cleanBase && raw.startsWith(cleanBase + '/')) raw = raw.slice(cleanBase.length);
    const restIdx = raw.indexOf('/rest/');
    tracePath = restIdx >= 0 ? raw.slice(restIdx) : (raw.startsWith('/') ? raw : '/' + raw);
  } else {
    const modPath = (module?.path ?? '').replace(/^\/+|\/+$/g, '');
    const opPath = op.path.replace(/^\/+|\/+$/g, '');
    let combined = modPath ? (opPath ? `${modPath}/${opPath}` : modPath) : opPath;
    const brace = combined.indexOf('{');
    if (brace >= 0) combined = combined.slice(0, brace);
    tracePath = `/rest/${combined}`.replace(/\/{2,}/g, '/');
  }
  const method = op.method.toUpperCase();
  return `${cleanBase}/plugins/servlet/live-scalpel?path=${encodeURIComponent(tracePath)}&method=${encodeURIComponent(method)}#traces`;
}
