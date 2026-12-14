import { cleanRequestBody, isCredentialHeader, isCredentialParam, isSecretMember } from '../lib/http-redact';
import type { RequestValues } from './request';

// What history keeps of a request's values, and what it reads back: storage is shared with other versions of the
// page and anything else on the origin, so a stored entry is checked before the form uses it.

/** Whether a value or a list of them has text in it. */
export const filled = (v: unknown): boolean => (Array.isArray(v) ? v.some(filled) : typeof v === 'string' && v.trim() !== '');

/**
 * The values as history stores them: credential headers and parameters left out, secret form fields and JSON or form
 * body members hidden (or the body left out when it cannot be read and looks secret), files never. `redacted` says
 * whether anything was.
 */
export function cleanValues(values: RequestValues): { values: RequestValues; redacted: boolean } {
  let redacted = false;
  const keep = <T>(map: Record<string, T> | undefined, secret: (name: string) => boolean): Record<string, T> =>
    Object.fromEntries(Object.entries(map ?? {}).filter(([name, v]) => {
      if (!secret(name)) return true;
      if (filled(v)) redacted = true;
      return false;
    }));
  const out: RequestValues = {
    ...values,
    header: keep(values.header, isCredentialHeader),
    query: keep(values.query, isCredentialParam),
    matrix: keep(values.matrix, isCredentialParam),
    path: keep(values.path, isCredentialParam),
  };
  // Form fields carry the same risk as JSON/form bodies (`passwordConfirm`, `secretKey`, etc.).
  if (values.form) out.form = keep(values.form, isSecretMember);
  delete out.files; // never store uploaded files in history
  if (values.body) {
    const clean = cleanRequestBody(values.body, values.contentType);
    if (clean.redacted) {
      out.body = clean.body;
      redacted = true;
    }
  }
  return { values: out, redacted };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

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
