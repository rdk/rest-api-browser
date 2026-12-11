/** What a piece of a formatted line is, for its colour. */
export type TokKind = 'key' | 'str' | 'num' | 'lit' | 'punct' | 'tag' | 'attr' | 'val' | 'comment' | 'meta' | 'text';

/** A piece of a line: joined, the pieces of a line are the line, exactly. */
export interface Tok {
  k: TokKind;
  s: string;
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERALS = ['true', 'false', 'null'];

function pusher(out: Tok[]) {
  return (k: TokKind, s: string) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (last && last.k === k && (k === 'punct' || k === 'text')) last.s += s;
    else out.push({ k, s });
  };
}

/**
 * The pieces of one line of formatted JSON (`"key": value,`, a bracket, a comma), for colour. Only the lines on
 * screen are split, so the cost follows the screen, not the body. A line cut short (a long value) is split as far as
 * it goes: an unclosed string runs to its end.
 */
export function jsonLineTokens(line: string): Tok[] {
  const out: Tok[] = [];
  const push = pusher(out);
  const n = line.length;
  let i = 0;
  while (i < n) {
    const c = line[i];
    if (c === '"') {
      let j = i + 1;
      while (j < n && line[j] !== '"') j += line[j] === '\\' ? 2 : 1;
      j = Math.min(n, j + 1);
      let k = j;
      while (k < n && line[k] === ' ') k++;
      push(line[k] === ':' ? 'key' : 'str', line.slice(i, j));
      i = j;
      continue;
    }
    if (c === '-' || (c >= '0' && c <= '9')) {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(line);
      const len = m ? m[0].length : 1;
      push(m ? 'num' : 'punct', line.slice(i, i + len));
      i += len;
      continue;
    }
    const lit = LITERALS.find((l) => line.startsWith(l, i));
    if (lit) {
      push('lit', lit);
      i += lit.length;
      continue;
    }
    push('punct', c);
    i++;
  }
  return out;
}

const NAME_END = /[\s/>=]/;

/**
 * The pieces of one line of formatted XML or HTML: tags with their names, attributes and values, text between tags,
 * comments, CDATA and declarations. `kind` is the line's own kind when the formatter knows it: a line inside a
 * comment or CDATA section, or text, is one piece.
 */
export function xmlLineTokens(line: string, kind?: 'comment' | 'text'): Tok[] {
  if (kind === 'comment') return line ? [{ k: 'comment', s: line }] : [];
  if (kind === 'text') return line ? [{ k: 'text', s: line }] : [];
  const out: Tok[] = [];
  const push = pusher(out);
  const n = line.length;
  let i = 0;
  const until = (end: string, k: TokKind) => {
    const at = line.indexOf(end, i);
    const j = at < 0 ? n : at + end.length;
    push(k, line.slice(i, j));
    i = j;
  };
  while (i < n) {
    if (line[i] !== '<') {
      const at = line.indexOf('<', i);
      const j = at < 0 ? n : at;
      push('text', line.slice(i, j));
      i = j;
      continue;
    }
    if (line.startsWith('<!--', i)) until('-->', 'comment');
    else if (line.startsWith('<![CDATA[', i)) until(']]>', 'meta');
    else if (line.startsWith('<?', i)) until('?>', 'meta');
    else if (line.startsWith('<!', i)) until('>', 'meta');
    else {
      const close = line[i + 1] === '/';
      push('punct', close ? '</' : '<');
      i += close ? 2 : 1;
      let j = i;
      while (j < n && !NAME_END.test(line[j])) j++;
      push('tag', line.slice(i, j));
      i = j;
      while (i < n && line[i] !== '>') {
        const c = line[i];
        if (c === '/' && line[i + 1] === '>') break;
        if (/\s/.test(c) || c === '=') {
          push('punct', c);
          i++;
        } else if (c === '"' || c === "'") {
          const end = line.indexOf(c, i + 1);
          const k = end < 0 ? n : end + 1;
          push('val', line.slice(i, k));
          i = k;
        } else {
          let k = i;
          while (k < n && !NAME_END.test(line[k])) k++;
          if (k === i) k++;
          // a name followed by "=" is an attribute; an unquoted value after "=" is a value
          push(out[out.length - 1]?.s.endsWith('=') ? 'val' : 'attr', line.slice(i, k));
          i = k;
        }
      }
      if (line.startsWith('/>', i)) {
        push('punct', '/>');
        i += 2;
      } else if (i < n) {
        push('punct', '>');
        i++;
      }
    }
  }
  return out;
}
