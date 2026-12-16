import { cleanUrlSecrets, isCredentialHeader, isCredentialParam } from '../lib/http-redact/redact';
import { cleanValues, filled, storedLeftOut, storedValues, type LeftOut } from '../core/historyvalues';
import type { DecompilerId } from '../core/details';
import { historyUrl, type RequestValues } from '../core/request';
import type { PersistedSourceTabs } from '../core/sourcetabs';

export { historyUrl, isCredentialHeader, isCredentialParam };

export interface HistoryEntry {
  id: string;
  opKey: string;
  at: number;
  method: string;
  url: string;
  values: RequestValues;
  status?: number;
  durationMs?: number;
  size?: number;
  bodyPreview?: string;   // stored by old versions only: addHistory drops it, and the next write drops the old ones
  bodyTruncated?: boolean;
  custom?: { name: string; value: string }[];   // custom headers, credentials removed
  noXsrfHeader?: boolean;
  /** Something that looked like a credential was left out: a header, a parameter, or a value in the JSON body. */
  redacted?: boolean;
  /** The names of what was left out, by place; entries of earlier versions have `redacted` only. */
  leftOut?: LeftOut;
}

export interface Prefs {
  sidebarWidth?: number;
  split?: number;
  /** Width in pixels of the method outline sidebar in the decompiler dialog. */
  outlineWidth?: number;
  collapsed?: string[];
  supportedOnly?: boolean;
  /** The skin chosen in the menu (see skins.css). */
  skin?: string;
  /** The colour mode chosen in the menu: light, dark or system; absent, the product's. */
  mode?: string;
  /** Preferred Java decompiler engine ('vineflower' | 'cfr'). */
  decompiler?: DecompilerId;
  /** Whether the SourceDialog renders pretty-formatted Java source. */
  prettySource?: boolean;
  /** Persisted decompiler tabs (restored minimized). */
  sourceTabs?: PersistedSourceTabs;
}

const PER_OP = 20;
const OVERALL = 500;
const BODY_MAX = 10_000;

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

const dropOldest = (list: HistoryEntry[]) => list.slice(0, Math.ceil(list.length / 2));

let counter = 0;
const newId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/**
 * A stored entry as the page can use it, its values checked (storedValues), or null when it is not one: the page
 * reads its id (a list key), method (method.toUpperCase()), URL and time without a check of its own.
 */
function storedEntry(e: unknown): HistoryEntry | null {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  const entry = e as HistoryEntry;
  if (typeof entry.opKey !== 'string' || typeof entry.url !== 'string') return null;
  if (typeof entry.id !== 'string' || typeof entry.method !== 'string' || typeof entry.at !== 'number') return null;
  const values = storedValues(entry.values);
  if (!values) return null;
  const custom = Array.isArray(entry.custom)
    ? entry.custom.filter((h) => !!h && typeof h.name === 'string' && typeof h.value === 'string') : undefined;
  const { leftOut: _, ...rest } = entry;
  const leftOut = storedLeftOut(entry.leftOut);
  return { ...rest, values, ...(entry.custom !== undefined ? { custom } : {}), ...(leftOut ? { leftOut } : {}) };
}

export class UserStore {
  private readonly prefix: string;
  private readonly historyKey: string;
  private readonly prefsKey: string;
  private readonly storage: Storage | null;
  private readonly memory = new Map<string, string>();
  private readonly memoryOnly = new Set<string>();   // keys whose last write failed: memory wins over storage
  private cachedHistoryRaw: string | null = null;
  private cachedHistoryList: HistoryEntry[] | null = null;

  constructor(namespace: string, storage?: Storage | null);
  constructor(namespace: string, user: string | undefined, storage?: Storage | null);
  constructor(namespace: string, userOrStorage?: string | Storage | null, storage?: Storage | null) {
    const user = typeof userOrStorage === 'string' && userOrStorage ? userOrStorage : undefined;
    const given = typeof userOrStorage === 'object' ? userOrStorage : storage;
    this.prefix = `rab-next:${namespace}:`;
    this.storage = given === undefined ? defaultStorage() : given;
    this.historyKey = user ? 'history:' + encodeURIComponent(user) : 'history';
    this.prefsKey = user ? 'prefs:' + encodeURIComponent(user) : 'prefs';
    if (user) {
      this.remove('history');
      this.adoptSharedPrefs();
    }
  }

  /**
   * Older versions kept one set of preferences per browser, shared by whoever signed in. A user without their own
   * takes the layout from it, but never the decompiler tabs someone else had open: those leave the shared entry for
   * good, and the layout stays there for the next user.
   */
  private adoptSharedPrefs(): void {
    const shared = this.read<unknown>('prefs', null);
    if (!shared || typeof shared !== 'object' || Array.isArray(shared)) return;
    const { sourceTabs, ...layout } = shared as Prefs;
    if (sourceTabs !== undefined) this.write('prefs', layout);
    if (this.readRaw(this.prefsKey) == null) this.write(this.prefsKey, layout);
  }

  private readRaw(key: string): string | null {
    const k = this.prefix + key;
    let raw: string | null | undefined;
    if (this.memoryOnly.has(k)) raw = this.memory.get(k);
    else {
      try {
        raw = this.storage?.getItem(k);
      } catch {
        raw = undefined;
      }
      raw = raw ?? this.memory.get(k);
    }
    return raw ?? null;
  }

  private read<T>(key: string, fallback: T): T {
    const raw = this.readRaw(key);
    if (raw == null) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private write(key: string, value: unknown, shrink?: (v: any) => unknown): void {
    const k = this.prefix + key;
    if (key === this.historyKey) {
      this.cachedHistoryRaw = null;
      this.cachedHistoryList = null;
    }
    const raw = JSON.stringify(value);
    if (this.storage) {
      let current = value;
      let text = raw;
      for (;;) {
        try {
          this.storage.setItem(k, text);
          this.memory.delete(k);
          this.memoryOnly.delete(k);
          return;
        } catch {
          if (!shrink) break;
          const smaller = JSON.stringify((current = shrink(current)));
          if (smaller.length >= text.length) break;
          text = smaller;
        }
      }
    }
    this.memory.set(k, raw);
    this.memoryOnly.add(k);
  }

  private remove(key: string): void {
    const k = this.prefix + key;
    if (key === this.historyKey) {
      this.cachedHistoryRaw = null;
      this.cachedHistoryList = null;
    }
    this.memory.delete(k);
    this.memoryOnly.delete(k);
    try {
      this.storage?.removeItem(k);
    } catch {
      // nothing more to do
    }
  }

  private all(): HistoryEntry[] {
    const raw = this.readRaw(this.historyKey);
    if (raw == null) return [];
    if (raw === this.cachedHistoryRaw && this.cachedHistoryList) return this.cachedHistoryList;
    try {
      const parsed = JSON.parse(raw);
      const valid = Array.isArray(parsed) ? parsed.map(storedEntry).filter((x): x is HistoryEntry => x !== null) : [];
      this.cachedHistoryRaw = raw;
      this.cachedHistoryList = valid;
      return valid;
    } catch {
      return [];
    }
  }

  async history(opKey: string): Promise<HistoryEntry[]> {
    return this.all().filter((e) => e.opKey === opKey);
  }

  /** Synchronous read of most recent sent requests across all operations. */
  recentHistory(limit = 8): HistoryEntry[] {
    return this.all().slice(0, Math.max(0, limit));
  }

  async addHistory(entry: Omit<HistoryEntry, 'id' | 'at'>): Promise<HistoryEntry> {
    const values = cleanValues(entry.values);
    const url = cleanUrlSecrets(entry.url);
    const named = entry.custom?.filter((h) => h.name.trim());
    const saved: HistoryEntry = {
      ...entry,
      id: newId(),
      at: Date.now(),
      url: url.url,
      values: values.values,
      custom: named?.filter((h) => !isCredentialHeader(h.name)),
    };
    delete saved.bodyPreview;
    delete saved.redacted;
    delete saved.leftOut;
    const headers = (named ?? []).filter((h) => isCredentialHeader(h.name) && filled(h.value)).map((h) => h.name.trim());
    if (values.redacted || url.redacted || headers.length) {
      saved.redacted = true;
      const header = [...new Set([...(values.leftOut.header ?? []), ...headers])];
      saved.leftOut = header.length ? { ...values.leftOut, header } : values.leftOut;
    }
    const body = saved.values.body;
    if (body !== undefined && body.length > BODY_MAX) {
      saved.values = { ...saved.values, body: body.slice(0, BODY_MAX) };
      saved.bodyTruncated = true;
    }
    const kept: HistoryEntry[] = [];
    let forOp = 0;
    for (const e of [saved, ...this.all()]) {
      if (e.opKey === saved.opKey && ++forOp > PER_OP) continue;
      if (e.bodyPreview === undefined) kept.push(e);
      else {
        const { bodyPreview: _, ...rest } = e;
        kept.push(rest);
      }
    }
    this.write(this.historyKey, kept.slice(0, OVERALL), dropOldest);
    return saved;
  }

  async clearHistory(opKey: string): Promise<void> {
    this.write(this.historyKey, this.all().filter((e) => e.opKey !== opKey));
  }

  /** The preferences of this user (per user when the page knows who, else per browser). */
  prefsNow(): Prefs {
    const p = this.read<Prefs>(this.prefsKey, {});
    return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  }

  async prefs(): Promise<Prefs> {
    return this.prefsNow();
  }

  async setPrefs(patch: Partial<Prefs>): Promise<void> {
    this.write(this.prefsKey, { ...this.prefsNow(), ...patch });
  }
}
