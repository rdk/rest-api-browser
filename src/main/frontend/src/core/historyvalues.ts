import { cleanRequestBody, isCredentialHeader, isCredentialParam, isSecretMember, placeholderMembers } from '../lib/http-redact';
import type { RequestValues } from './request';

// What history keeps of a request's values, and what it reads back: storage is shared with other versions of the
// page and anything else on the origin, so a stored entry is checked before the form uses it.

/** Whether a value or a list of them has text in it. */
export const filled = (v: unknown): boolean => (Array.isArray(v) ? v.some(filled) : typeof v === 'string' && v.trim() !== '');

const PLACES = ['path', 'query', 'matrix', 'header', 'form', 'body'] as const;

/**
 * What history left out of an entry: the names, by place, of the parameters, headers and form fields it did not
 * store, and of the body members whose value it replaced by the placeholder. A form restored from the entry carries
 * it, so that the form can say what is missing and the placeholder is never sent as a value.
 */
export interface LeftOut {
  path?: string[];
  query?: string[];
  matrix?: string[];
  header?: string[];
  form?: string[];
  body?: string[];
  /** The body itself: it could not be read and looked secret. */
  wholeBody?: true;
  /** On a restored form only: its entry is of a version that stored no names, so there may be more than is named. */
  unnamed?: true;
}

/**
 * The values as history stores them: credential headers and parameters left out, secret form fields and JSON or form
 * body members hidden (or the body left out when it cannot be read and looks secret), files never. `redacted` says
 * whether anything was, and `leftOut` what.
 */
export function cleanValues(values: RequestValues): { values: RequestValues; redacted: boolean; leftOut: LeftOut } {
  let redacted = false;
  const leftOut: LeftOut = {};
  const keep = <T>(place: 'path' | 'query' | 'matrix' | 'header' | 'form', map: Record<string, T> | undefined, secret: (name: string) => boolean): Record<string, T> =>
    Object.fromEntries(Object.entries(map ?? {}).filter(([name, v]) => {
      if (!secret(name)) return true;
      if (filled(v)) {
        redacted = true;
        (leftOut[place] ??= []).push(name);
      }
      return false;
    }));
  const out: RequestValues = {
    ...values,
    header: keep('header', values.header, isCredentialHeader),
    query: keep('query', values.query, isCredentialParam),
    matrix: keep('matrix', values.matrix, isCredentialParam),
    path: keep('path', values.path, isCredentialParam),
  };
  // Form fields carry the same risk as JSON/form bodies (`passwordConfirm`, `secretKey`, etc.).
  if (values.form) out.form = keep('form', values.form, isSecretMember);
  delete out.files; // never store uploaded files in history
  if (values.body) {
    const clean = cleanRequestBody(values.body, values.contentType);
    if (clean.redacted) {
      out.body = clean.body;
      redacted = true;
      if (clean.body === undefined) leftOut.wholeBody = true;
      else leftOut.body = placeholderMembers(clean.body);
    }
  }
  return { values: out, redacted, leftOut };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The names a stored entry says were left out, as the form can use them: lists of strings by place. Undefined when
 * the entry says nothing (an entry of an earlier version, which has the `redacted` flag only).
 */
export function storedLeftOut(v: unknown): LeftOut | undefined {
  if (!isRecord(v)) return undefined;
  const out: LeftOut = {};
  for (const place of PLACES) {
    const names = Array.isArray(v[place]) ? (v[place] as unknown[]).filter((n): n is string => typeof n === 'string') : [];
    if (names.length) out[place] = names;
  }
  if (v.wholeBody === true) out.wholeBody = true;
  return out;
}

/** A form as far as what history left out of it goes: FormState (formhistory.ts) is one. */
interface Restorable {
  values: RequestValues;
  custom: { name: string; value: string }[];
  noXsrfHeader: boolean;
  leftOut?: LeftOut;
}

/**
 * The form a history entry restores. When the entry had secrets left out, the form says which (`leftOut`): the names
 * the entry stored, or, for an entry of an earlier version, the body members that hold the placeholder (all it can
 * tell). `leftOut` is always there, undefined when nothing was left out: a restore replaces the mark of an earlier one.
 */
export function restoredForm(entry: {
  values: RequestValues; custom?: { name: string; value: string }[]; noXsrfHeader?: boolean; redacted?: boolean; leftOut?: LeftOut;
}): Restorable {
  let leftOut = entry.leftOut;
  if (!leftOut && entry.redacted) {
    const body = placeholderMembers(entry.values.body ?? '');
    leftOut = body.length ? { unnamed: true, body } : { unnamed: true };
  }
  return { values: entry.values, custom: entry.custom ?? [], noXsrfHeader: !!entry.noXsrfHeader, leftOut };
}

// A name's own value: names come from stored entries, and "constructor" must not read Object.prototype's.
const own = (map: Record<string, unknown> | undefined, name: string) => (map && Object.hasOwn(map, name) ? map[name] : undefined);
const sameHeader = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * What a restored form still misses of what history left out: the parameters, headers and form fields that are not
 * filled in, and the body members that still hold the placeholder (of the members history hid; of an entry without
 * names, any member). Null when nothing is missing, and for a form that was not restored from such an entry: there,
 * the placeholder's text typed by hand is a value like any other.
 */
export function stillLeftOut(form: Pick<Restorable, 'values' | 'custom' | 'leftOut'>): LeftOut | null {
  const was = form.leftOut;
  if (!was) return null;
  const { values, custom } = form;
  const out: LeftOut = {};
  for (const place of ['path', 'query', 'matrix', 'form'] as const) {
    const names = (was[place] ?? []).filter((name) => !filled(own(values[place], name)));
    if (names.length) out[place] = names;
  }
  const header = (was.header ?? []).filter((name) =>
    !Object.entries(values.header ?? {}).some(([k, v]) => sameHeader(k, name) && filled(v))
    && !custom.some((h) => sameHeader(h.name, name) && filled(h.value)));
  if (header.length) out.header = header;
  if (was.unnamed || was.body?.length) {
    const body = placeholderMembers(values.body ?? '').filter((name) => was.unnamed || was.body!.includes(name));
    if (body.length) out.body = body;
  }
  if (was.wholeBody && !filled(values.body)) out.wholeBody = true;
  if (was.unnamed) out.unnamed = true;
  return Object.keys(out).length ? out : null;
}

/** The notice on a restored form: what is still left out (stillLeftOut), the names by place. */
export function leftOutNote(left: LeftOut): string {
  const named = PLACES.filter((place) => place !== 'body' && left[place]?.length).map((place) => `${place} ${left[place]!.join(', ')}`);
  if (left.body?.length) named.unshift(`body ${left.body.join(', ')}`);
  if (left.wholeBody) named.push('the whole body');
  return 'History left out what looked like secrets' + (named.length ? ': ' + named.join('; ') : '') + '.'
    + (!left.unnamed ? ''
      : named.length ? ' This entry does not say what else: check the parameters and headers.'
        : ' This entry does not say which: check the parameters, headers and body.')
    + (left.body?.length ? ' Send waits until the body values are filled in.' : '');
}

/** A map of strings as stored, its other entries left out; {} for anything that is not a map. */
function strings(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
  return out;
}

/** A map of string lists as stored, other entries left out and other list items dropped; {} for anything else. */
function lists(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (Array.isArray(x)) out[k] = x.filter((s): s is string => typeof s === 'string');
  return out;
}

/**
 * Stored values as the form can take them, or null when they are not values at all: every map present and of the
 * right kind (an entry of another version, or one edited by hand, must not break the page). Files are never stored.
 */
export function storedValues(v: unknown): RequestValues | null {
  if (!isRecord(v)) return null;
  const out: RequestValues = { path: strings(v.path), query: lists(v.query), header: strings(v.header), matrix: strings(v.matrix) };
  if (v.form !== undefined) out.form = lists(v.form);
  for (const key of ['body', 'contentType', 'accept'] as const) if (typeof v[key] === 'string') out[key] = v[key];
  return out;
}
