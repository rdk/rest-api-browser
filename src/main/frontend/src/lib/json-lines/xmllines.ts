import { FORMAT_MAX, linesText, onceDone, runJob, type Job, type JsonLine, type LineModel } from './jsonlines';

// HTML elements that never have content or an end tag.
const VOID = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
// HTML elements whose content is text up to their end tag, never tags.
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);

// An element whose only content is a short text stays on one line: <name>text</name>.
const INLINE_MAX = 160;

// How many tokens a job reads between two questions to shouldYield.
const YIELD_EVERY = 512;

const NAME = /[^\s/>]+/y;

interface Open {
  name: string;
  line: number;
}

/**
 * The line model of an XML or HTML text, as a job (see Job): one tag per line, indented by nesting, with the
 * elements foldable from their start tag to their end tag. Attributes, entities and text stay as written; only the
 * whitespace between tags changes. Comments, CDATA sections and text keep their lines, re-indented.
 *
 * XML is strict: a tag left open, an end tag that closes nothing or a text without any element makes the value null
 * (the answer is then shown as received). HTML is forgiving, as browsers are: void elements (br, img) close
 * themselves, script and style hold text, an end tag closes the elements left open inside it, a stray one stays a
 * line of its own, and elements still open at the end are left unfoldable.
 */
export function xmlLinesJob(text: string, html = false): Job<LineModel | null> {
  const n = text.length;
  const lines: JsonLine[] = [];
  const stack: Open[] = [];
  let i = 0;
  let elements = 0;
  const norm = (name: string) => (html ? name.toLowerCase() : name);
  const push = (line: string, kind?: JsonLine['kind']) =>
    lines.push(kind ? { depth: stack.length, text: line, kind } : { depth: stack.length, text: line }) - 1;
  // A block of text (a comment, CDATA, text between tags) as lines, each trimmed and re-indented; blank ones dropped.
  const pushBlock = (block: string, kind: JsonLine['kind']) => {
    for (const raw of block.split('\n')) {
      const line = raw.trim();
      if (line) push(line, kind);
    }
  };
  const fail = (): { done: true; value: LineModel | null } => ({ done: true, value: html ? { lines } : null });

  const close = (open: Open, endTag: string) => {
    const children = lines.length - 1 - open.line;
    const only = lines[open.line + 1];
    if (children === 0 && lines[open.line].text.length + endTag.length <= INLINE_MAX * 2) {
      lines[open.line].text += endTag;
    } else if (children === 1 && only.kind === 'text' && only.foldEnd === undefined
      && lines[open.line].text.length + only.text.length + endTag.length <= INLINE_MAX) {
      lines[open.line].text += only.text + endTag;
      lines.pop();
    } else {
      lines[open.line].foldEnd = lines.push({ depth: stack.length, text: endTag }) - 1;
    }
  };

  // The end of a tag that starts at `from`: the first ">" outside quoted attribute values, or -1.
  const tagEnd = (from: number): number => {
    let quote = '';
    for (let j = from; j < n; j++) {
      const c = text[j];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') return j;
    }
    return -1;
  };

  // The end of a declaration that starts at `from` ("<!DOCTYPE"): the first ">" outside quotes and outside the
  // internal subset in brackets, whose entity and element declarations hold ">" of their own. A comment or a
  // processing instruction in the subset is passed over whole: an apostrophe in it opens no quote.
  const declEnd = (from: number): number => {
    let quote = '';
    let depth = 0;
    for (let j = from; j < n; j++) {
      const c = text[j];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '<' && (text.startsWith('<!--', j) || text[j + 1] === '?')) {
        const mark = text[j + 1] === '?' ? '?>' : '-->';
        const at = text.indexOf(mark, j + (mark === '?>' ? 2 : 4));
        if (at < 0) return -1;
        j = at + mark.length - 1;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '[') depth++;
      else if (c === ']') depth = Math.max(0, depth - 1);
      else if (c === '>' && depth === 0) return j;
    }
    return -1;
  };

  return onceDone((shouldYield) => {
    let reads = 0;
    while (i < n) {
      if (shouldYield && ++reads % YIELD_EVERY === 0 && shouldYield()) return { done: false, progress: i / n };
      if (text[i] !== '<') {
        const at = text.indexOf('<', i);
        const end = at < 0 ? n : at;
        const chunk = text.slice(i, end);
        if (chunk.trim()) {
          if (!html && !stack.length) return fail();
          pushBlock(chunk, 'text');
        }
        i = end;
        continue;
      }
      const special = ([['<!--', '-->', 'comment'], ['<![CDATA[', ']]>', 'comment'], ['<?', '?>', ''], ['<!', '>', '']] as const)
        .find(([start]) => text.startsWith(start, i));
      if (special) {
        const [start, endMark, kind] = special;
        const at = start === '<!' ? declEnd(i + 2) : text.indexOf(endMark, i);
        if (at < 0) return fail();
        const block = text.slice(i, at + endMark.length);
        if (kind) pushBlock(block, kind);
        else push(block.replace(/\s+/g, ' '));
        i = at + endMark.length;
        continue;
      }
      const end = tagEnd(i + 1);
      if (end < 0) {
        if (!html) return fail();
        pushBlock(text.slice(i), 'text');
        i = n;
        continue;
      }
      const tag = text.slice(i, end + 1).replace(/\s+/g, ' ');
      if (text[i + 1] === '/') {
        NAME.lastIndex = i + 2;
        const name = norm(NAME.exec(text)?.[0] ?? '');
        let at = stack.length - 1;
        while (at >= 0 && stack[at].name !== name) at--;
        if (at < 0 || (!html && at !== stack.length - 1)) {
          if (!html) return fail();
          push(tag);   // a stray end tag: shown where it is, nothing lost
        } else {
          // HTML: elements left open inside this one end here, without a line of their own (not foldable)
          stack.length = at + 1;
          close(stack.pop()!, tag);
        }
        i = end + 1;
        continue;
      }
      NAME.lastIndex = i + 1;
      const name = norm(NAME.exec(text)?.[0] ?? '');
      if (!name) {
        if (!html) return fail();
        pushBlock(tag, 'text');
        i = end + 1;
        continue;
      }
      elements++;
      const line = push(tag);
      i = end + 1;
      if (tag.endsWith('/>') || (html && VOID.has(name))) continue;
      stack.push({ name, line });
      if (html && RAW_TEXT.has(name)) {
        // searched in the text itself: its lower case can be longer ("İ" is two characters), and its offsets differ
        const endTag = new RegExp('</' + name, 'ig');
        endTag.lastIndex = i;
        const at = endTag.exec(text)?.index ?? -1;
        const stop = at < 0 ? n : at;
        pushBlock(text.slice(i, stop), 'text');
        i = stop;
      }
    }
    if (!html && (stack.length || !elements)) return fail();
    return { done: true, value: lines.length ? { lines } : null };
  });
}

/** The line model of an XML or HTML text at once (see xmlLinesJob). */
export function buildXmlLines(text: string, html = false): LineModel | null {
  return runJob(xmlLinesJob(text, html));
}

/** An XML or HTML text formatted as the Reply view shows it, or null when it cannot be (see xmlLinesJob). */
export function formatXml(text: string, html = false, max = FORMAT_MAX): string | null {
  const model = buildXmlLines(text, html);
  return model ? linesText(model, max) : null;
}
