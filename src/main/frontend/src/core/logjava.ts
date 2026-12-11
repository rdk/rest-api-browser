import type { ClassSearchHit } from './codeintel';

/**
 * The Java in a log entry: stack frames, `Caused by:` lines and the class and package names anywhere in the text, as
 * spans the Log tab colours and links to the decompiler window. The spans hold the text unchanged, in order: joined,
 * they give the entry back (Copy and Download keep using the entry's text).
 */

export type LogSpanKind = 'kw' | 'pkg' | 'type' | 'exc' | 'method' | 'punct' | 'file' | 'num' | 'dim';

/** What a link opens. */
export type LogLink =
  /** A class named in full: opens in the decompiler at once, at the frame's line when there is one. */
  | { kind: 'class'; fqcn: string; line?: number; method?: string }
  /**
   * A name the log shortened (`c.a.j.issue.Foo`) or may have cut at the front (`atlassian.confluence.Foo`): the class
   * search finds the class first (`findQueryOf`, `pickLogClass`).
   */
  | { kind: 'find'; written: string }
  /** A package: the decompiler window's class search, with the package typed in. */
  | { kind: 'package'; name: string };

export interface LogSpan {
  text: string;
  kind?: LogSpanKind;
  /** A link's coloured pieces; `text` is theirs joined. */
  parts?: LogSpan[];
  link?: LogLink;
}

/** First package names of class names that are written in full; others may be cut at the front (`%c{4}`). */
const ROOTS = new Set(['com', 'org', 'net', 'io', 'java', 'javax', 'jakarta', 'sun', 'jdk', 'edu', 'gov', 'kotlin', 'scala', 'groovy']);
/** A package part before a class name; a name made of package parts only takes lower case (`PACKAGE_ONLY_PART`). */
const PACKAGE_PART = /^[a-z_]\w*$/;
const PACKAGE_ONLY_PART = /^[a-z_][a-z0-9_]*$/;
const EXCEPTION_NAME = /(?:Exception|Error|Throwable)$/;
/** A dotted name, longest first: the checks around it decide what it is. */
const DOTTED = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+/g;
/** Characters that make a dotted name part of a path, a URL, an e-mail address or a longer word. */
const GLUED = /[\w$./@-]/;

/**
 * `at [loader/][module@version/]pkg.Class.method(File.java:12) ~[jar:?]`, as `StackTraceElement.toString` and the
 * logging layouts write it. A hidden class keeps its `/0x…` suffix (`Foo$$Lambda/0x…`).
 */
const FRAME = /^(\s*)(at)(\s+)((?:[^\s/()]*\/){0,2})([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\/(?:0x[0-9a-fA-F]+|\d+))?)\.([\w$<>]+)\(([^()]*)\)(.*)$/;
const CAUSE = /^(\s*)(Caused by:|Suppressed:)(.*)$/;
const MORE = /^(\s*)(\.\.\. \d+ (?:more|common frames omitted))(\s*)$/;

/** The entry's text as spans: each line by what it is, the line breaks as plain text. */
export function logSpans(text: string): LogSpan[] {
  const out: LogSpan[] = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (i > 0) out.push({ text: '\n' });
    const cr = line.endsWith('\r');
    out.push(...lineSpans(cr ? line.slice(0, -1) : line));
    if (cr) out.push({ text: '\r' });
  });
  return merged(out);
}

function lineSpans(line: string): LogSpan[] {
  const frame = FRAME.exec(line);
  if (frame) return frameSpans(frame);
  const cause = CAUSE.exec(line);
  if (cause) return [{ text: cause[1] }, { text: cause[2], kind: 'kw' }, ...nameSpans(cause[3])];
  const more = MORE.exec(line);
  if (more) return [{ text: more[1] }, { text: more[2], kind: 'dim' }, { text: more[3] }];
  return nameSpans(line);
}

function frameSpans(m: RegExpExecArray): LogSpan[] {
  const [, indent, at, gap, prefix, cls, method, where, rest] = m;
  const dot = cls.replace(/\/.*$/, '').lastIndexOf('.');
  const pkg = dot >= 0 ? cls.slice(0, dot + 1) : '';
  const loc = /^(.*?)(?::(\d+))?$/.exec(where)!;
  const line = loc[2] ? Number(loc[2]) : undefined;
  const parts: LogSpan[] = [
    ...(pkg ? [{ text: pkg, kind: 'pkg' as const }] : []),
    { text: cls.slice(pkg.length), kind: 'type' },
    { text: '.', kind: 'punct' },
    { text: method, kind: 'method' },
    { text: '(', kind: 'punct' },
    ...(loc[1] ? [{ text: loc[1], kind: 'file' as const }] : []),
    ...(loc[2] ? [{ text: ':', kind: 'punct' as const }, { text: loc[2], kind: 'num' as const }] : []),
    { text: ')', kind: 'punct' },
  ];
  const target = topLevelClass(cls);
  const text = parts.map((p) => p.text).join('');
  const focus = methodFocus(method);
  return [
    { text: indent },
    { text: at, kind: 'kw' },
    { text: gap },
    ...(prefix ? [{ text: prefix, kind: 'dim' as const }] : []),
    target
      ? { text, parts, link: { kind: 'class', fqcn: target, ...(line ? { line } : {}), ...(focus ? { method: focus } : {}) } }
      : { text, parts },
    ...(rest ? [{ text: rest, kind: 'dim' as const }] : []),
  ];
}

/**
 * The class whose source holds a frame's code: a nested, anonymous or generated class (`Outer$Inner`, `Outer$1`,
 * `Outer$$Lambda/0x…`, `Outer$$EnhancerBySpringCGLIB$$…`) is in its top-level class's file, and that file's lines are
 * the ones the frame names. Null for a class with no source of its own (`$Proxy12`).
 */
export function topLevelClass(binaryName: string): string | null {
  const name = binaryName.replace(/\/.*$/, '');
  const dot = name.lastIndexOf('.');
  const simple = name.slice(dot + 1);
  const cut = simple.indexOf('$');
  if (cut === 0 || !simple) return null;
  return cut > 0 ? name.slice(0, dot + 1 + cut) : name;
}

/** The method to look for when a frame names no line: the one a lambda was written in, none for constructors. */
function methodFocus(method: string): string | undefined {
  const lambda = /^lambda\$([\w]+)\$\d+$/.exec(method);
  if (lambda) return lambda[1];
  return method.startsWith('<') || method.includes('$') ? undefined : method;
}

/** Class and package names in free text (the entry's header, its message, an exception's message). */
function nameSpans(text: string): LogSpan[] {
  const out: LogSpan[] = [];
  let last = 0;
  DOTTED.lastIndex = 0;
  for (let m = DOTTED.exec(text); m; m = DOTTED.exec(text)) {
    let start = m.index;
    let token = m[0];
    // A JVM array descriptor names the class after its `[L`: "[Lcom.example.Foo;".
    if (text[start - 1] === '[' && /^L[a-z_]/.test(token)) {
      start++;
      token = token.slice(1);
    } else if (start > 0 && GLUED.test(text[start - 1])) {
      continue;
    }
    const end = start + token.length;
    const after = text[end] ?? '';
    if (after && /[/@-]/.test(after)) continue;
    const named = nameOf(token, after === ':' && /\w/.test(text[end + 1] ?? ''));
    if (!named) continue;
    if (start > last) out.push({ text: text.slice(last, start) });
    out.push(...named);
    last = end;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** A dotted name as a class (with what follows it: a member, a nested class) or a package, or null for neither. */
function nameOf(token: string, keyLike: boolean): LogSpan[] | null {
  const segs = token.split('.');
  const ci = segs.findIndex((s) => /^[A-Z]/.test(s));
  if (ci >= 2 && segs.slice(0, ci).every((s) => PACKAGE_PART.test(s))) {
    const pkg = segs.slice(0, ci).join('.') + '.';
    const simple = segs[ci];
    const written = pkg + simple;
    const shortened = segs.slice(0, ci).some((s) => s.length === 1) || !ROOTS.has(segs[0]);
    const link: LogLink = shortened ? { kind: 'find', written } : { kind: 'class', fqcn: written };
    const rest = segs.slice(ci + 1);
    return [
      {
        text: written,
        parts: [{ text: pkg, kind: 'pkg' }, { text: simple, kind: EXCEPTION_NAME.test(simple) ? 'exc' : 'type' }],
        link,
      },
      ...(rest.length ? [{ text: '.' + rest.join('.') }] : []),
    ];
  }
  // A package: lower-case parts under a known first name. A plugin's module key ("com.example.plugin:module") is not.
  if (ci < 0 && !keyLike && segs.length >= 3 && ROOTS.has(segs[0]) && segs.every((s) => PACKAGE_ONLY_PART.test(s))) {
    return [{ text: token, parts: [{ text: token, kind: 'pkg' }], link: { kind: 'package', name: token } }];
  }
  return null;
}

/** Joins neighbouring plain spans, so a line of prose is one text node. */
function merged(spans: LogSpan[]): LogSpan[] {
  const out: LogSpan[] = [];
  for (const s of spans) {
    if (!s.text) continue;
    const prev = out[out.length - 1];
    if (prev && !prev.kind && !prev.link && !prev.parts && !s.kind && !s.link && !s.parts) prev.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

/** Whether a package name is cut to letters (`c.a.j`): the logging layout's `%c{1.}`. */
function abbreviated(packageParts: string[]): boolean {
  return packageParts.some((s) => s.length === 1);
}

/** What to ask the class search for a shortened name: its simple name, or the name itself when only its front is cut. */
export function findQueryOf(written: string): string {
  const segs = written.split('.');
  return abbreviated(segs.slice(0, -1)) ? '.' + segs[segs.length - 1] : written;
}

/**
 * Whether a class the search found is the one a shortened name means: the same simple name, and a package that the
 * written one abbreviates part for part (`c.a.j` → `com.atlassian.jira`) or ends (`atlassian.confluence` →
 * `com.atlassian.confluence`).
 */
export function logClassMatches(written: string, fqcn: string): boolean {
  const w = written.split('.');
  const h = fqcn.split('.');
  if (w[w.length - 1] !== h[h.length - 1]) return false;
  const wp = w.slice(0, -1);
  const hp = h.slice(0, -1);
  if (abbreviated(wp)) return wp.length === hp.length && wp.every((s, i) => hp[i].startsWith(s));
  return hp.length >= wp.length && wp.every((s, i) => hp[hp.length - wp.length + i] === s);
}

/**
 * The class a shortened name means, from the search's hits: one class name, with its bundle when only one bundle has
 * it. Null when no hit matches or several classes do, so the user picks.
 */
export function pickLogClass(written: string, hits: readonly ClassSearchHit[]): { fqcn: string; bundleId?: number } | null {
  const matching = hits.filter((h) => logClassMatches(written, h.class));
  const names = new Set(matching.map((h) => h.class));
  if (names.size !== 1) return null;
  const [fqcn] = names;
  const bundles = new Set(matching.map((h) => h.bundleId).filter((b) => b >= 0));
  return bundles.size === 1 ? { fqcn, bundleId: [...bundles][0] } : { fqcn };
}

/** What the decompiler window's class search starts with when no single class is found: the simple name. */
export function findTextOf(written: string): string {
  const segs = written.split('.');
  return abbreviated(segs.slice(0, -1)) ? segs[segs.length - 1] : written;
}
