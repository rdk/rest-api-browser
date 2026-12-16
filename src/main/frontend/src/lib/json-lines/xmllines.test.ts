import { describe, expect, it } from 'vitest';
import { buildLines, linesJob, linesText, runJob } from './jsonlines';
import { jsonLineTokens, xmlLineTokens, type Tok } from './linetokens';
import { buildXmlLines, formatXml, xmlLinesJob } from './xmllines';

const joined = (toks: Tok[]) => toks.map((t) => t.s).join('');
const kinds = (toks: Tok[]) => toks.filter((t) => t.k !== 'punct').map((t) => `${t.k}:${t.s}`);

describe('jsonLineTokens', () => {
  it('splits a member line into key, value and punctuation, losing nothing', () => {
    for (const line of ['"name": "Ada",', '"n": -1.5e3,', '"ok": true', '"x": null,', '"list": [', '},', '"a\\"b": "c\\\\"', '12']) {
      expect(joined(jsonLineTokens(line))).toBe(line);
    }
    expect(kinds(jsonLineTokens('"name": "Ada",'))).toEqual(['key:"name"', 'str:"Ada"']);
    expect(kinds(jsonLineTokens('"n": -1.5e3,'))).toEqual(['key:"n"', 'num:-1.5e3']);
    expect(kinds(jsonLineTokens('"ok": true'))).toEqual(['key:"ok"', 'lit:true']);
    expect(kinds(jsonLineTokens('"a\\"b": "c\\\\"'))).toEqual(['key:"a\\"b"', 'str:"c\\\\"']);
  });

  it('splits a line cut short inside a string as far as it goes', () => {
    const line = '"text": "a very long value that was cut';
    expect(joined(jsonLineTokens(line))).toBe(line);
    expect(jsonLineTokens(line).at(-1)).toEqual({ k: 'str', s: '"a very long value that was cut' });
  });
});

describe('xmlLineTokens', () => {
  it('splits tags into names, attributes and values, losing nothing', () => {
    const line = '<item id="1" name=\'two\' flag=yes/>';
    expect(joined(xmlLineTokens(line))).toBe(line);
    expect(kinds(xmlLineTokens(line))).toEqual(['tag:item', 'attr:id', 'val:"1"', 'attr:name', "val:'two'", 'attr:flag', 'val:yes']);
    expect(kinds(xmlLineTokens('<a href="x">text &amp; more</a>'))).toEqual(['tag:a', 'attr:href', 'val:"x"', 'text:text &amp; more', 'tag:a']);
    expect(kinds(xmlLineTokens('<!-- note -->'))).toEqual(['comment:<!-- note -->']);
    expect(kinds(xmlLineTokens('<?xml version="1.0"?>'))).toEqual(['meta:<?xml version="1.0"?>']);
    expect(kinds(xmlLineTokens('<![CDATA[x < y]]>'))).toEqual(['meta:<![CDATA[x < y]]>']);
  });

  it('keeps a line the formatter marked as comment or text in one piece', () => {
    expect(xmlLineTokens('a < b', 'text')).toEqual([{ k: 'text', s: 'a < b' }]);
    expect(xmlLineTokens('inside a comment <b>', 'comment')).toEqual([{ k: 'comment', s: 'inside a comment <b>' }]);
  });
});

describe('xmlLinesJob', () => {
  it('puts one tag per line, indented and foldable, with short text elements on one line', () => {
    const xml = '<?xml version="1.0"?><issues total="2"><issue key="A-1"><summary>First</summary><labels/></issue>'
      + '<issue key="A-2"><summary>Second &amp; last</summary></issue></issues>';
    expect(formatXml(xml)).toBe([
      '<?xml version="1.0"?>',
      '<issues total="2">',
      '  <issue key="A-1">',
      '    <summary>First</summary>',
      '    <labels/>',
      '  </issue>',
      '  <issue key="A-2">',
      '    <summary>Second &amp; last</summary>',
      '  </issue>',
      '</issues>',
    ].join('\n'));
    const model = buildXmlLines(xml)!;
    expect(model.lines[1].foldEnd).toBe(9);
    expect(model.lines[2].foldEnd).toBe(5);
    expect(model.lines[3].foldEnd).toBeUndefined();
  });

  it('keeps comments, CDATA and long text on lines of their own, marked for colour', () => {
    const xml = '<root>\n  <!-- a\n  two-line comment -->\n  <![CDATA[x < y]]>\n  <p>' + 'w'.repeat(200) + '</p>\n</root>';
    const model = buildXmlLines(xml)!;
    expect(model.lines.map((l) => [l.depth, l.kind ?? '', l.text.slice(0, 12)])).toEqual([
      [0, '', '<root>'],
      [1, 'comment', '<!-- a'],
      [1, 'comment', 'two-line com'],
      [1, 'comment', '<![CDATA[x <'],
      [1, '', '<p>'],
      [2, 'text', 'wwwwwwwwwwww'],
      [1, '', '</p>'],
      [0, '', '</root>'],
    ]);
  });

  it('keeps a ">" inside an attribute value and joins a tag written over several lines', () => {
    expect(formatXml('<a title="x > y"\n   lang="en"><b/></a>')).toBe('<a title="x > y" lang="en">\n  <b/>\n</a>');
  });

  it('is strict for XML: an open tag, a mismatched end tag or bare text gives null', () => {
    expect(buildXmlLines('<a><b></a>')).toBeNull();
    expect(buildXmlLines('<a>')).toBeNull();
    expect(buildXmlLines('just text')).toBeNull();
    expect(buildXmlLines('<a></b>')).toBeNull();
  });

  it('is forgiving for HTML: void elements, script text, implicit and stray end tags', () => {
    const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><script>if (a < b) { go(); }</script></head>'
      + '<body><p>One<p>Two<br></body></div></html>';
    expect(formatXml(html, true)).toBe([
      '<!DOCTYPE html>',
      '<html>',
      '  <head>',
      '    <meta charset="utf-8">',
      '    <script>if (a < b) { go(); }</script>',
      '  </head>',
      '  <body>',
      '    <p>',
      '      One',
      '      <p>',
      '        Two',
      '        <br>',
      '  </body>',
      '  </div>',
      '</html>',
    ].join('\n'));
    const model = buildXmlLines(html, true)!;
    expect(model.lines[7].foldEnd).toBeUndefined();   // <p> closed by </body>: not foldable
    expect(model.lines[6].foldEnd).toBe(12);
  });

  it('ends a script at its end tag in any case, also after text whose lower case is longer (İ)', () => {
    const html = '<p>İİİİ</p><script>if (a<b) x();</SCRIPT><p>after</p>';
    expect(formatXml(html, true)).toBe(['<p>İİİİ</p>', '<script>if (a<b) x();</SCRIPT>', '<p>after</p>'].join('\n'));
  });

  it('keeps a DOCTYPE with an internal subset whole: its declarations hold ">" of their own', () => {
    const xml = '<!DOCTYPE r [ <!ENTITY a "x>y"> <!ELEMENT r (#PCDATA)> ]><r>&a;</r>';
    expect(formatXml(xml)).toBe('<!DOCTYPE r [ <!ENTITY a "x>y"> <!ELEMENT r (#PCDATA)> ]>\n<r>&a;</r>');
    expect(formatXml('<!DOCTYPE html><r/>')).toBe('<!DOCTYPE html>\n<r/>');
    expect(formatXml('<!DOCTYPE r [ <!ENTITY a "x"> <r/>')).toBeNull();
  });

  it('reads past a comment or a processing instruction in a DOCTYPE\'s subset: their quotes, brackets and ">" are text', () => {
    const comment = '<!DOCTYPE r [ <!-- it\'s a comment --> <!ENTITY a "x"> ]><r>&a;</r>';
    expect(formatXml(comment)).toBe('<!DOCTYPE r [ <!-- it\'s a comment --> <!ENTITY a "x"> ]>\n<r>&a;</r>');
    expect(formatXml('<!DOCTYPE r [ <!-- ]> "quoted --> <?pi don\'t ]> ?> <!ENTITY a "x"> ]><r/>'))
      .toBe('<!DOCTYPE r [ <!-- ]> "quoted --> <?pi don\'t ]> ?> <!ENTITY a "x"> ]>\n<r/>');
    // one that does not end leaves the declaration open: not XML
    expect(formatXml('<!DOCTYPE r [ <!-- it\'s open ]><r/>')).toBeNull();
    expect(formatXml('<!DOCTYPE r [ <?pi ]><r/>')).toBeNull();
  });

  it('answers its result again when asked after its end', () => {
    const job = xmlLinesJob('<a><b>1</b></a>');
    const first = runJob(job);
    expect(first).not.toBeNull();
    expect(runJob(job)).toBe(first);
  });

  it('gives the same lines in slices as at once, reporting its progress', () => {
    const xml = '<r>' + Array.from({ length: 3000 }, (_, k) => `<i n="${k}">v${k}</i>`).join('') + '</r>';
    const job = xmlLinesJob(xml);
    const progress: number[] = [];
    let calls = 0;
    for (;;) {
      const step = job(() => ++calls % 2 === 0);
      if (step.done) {
        expect(step.value).toEqual(buildXmlLines(xml));
        break;
      }
      progress.push(step.progress);
    }
    expect(progress.length).toBeGreaterThan(2);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });
});

describe('linesJob', () => {
  it('gives the same model in slices as at once, and null for text that is not JSON', () => {
    const json = '[' + Array.from({ length: 5000 }, (_, k) => `{"id":${k},"big":12345678901234567890,"s":"v${k}"}`).join(',') + ']';
    const job = linesJob(json);
    let slices = 0;
    let model;
    for (;;) {
      const step = job(() => true);
      if (step.done) {
        model = step.value;
        break;
      }
      slices++;
    }
    expect(slices).toBeGreaterThan(5);
    expect(model).toEqual(buildLines(json));
    expect(runJob(linesJob('{"a": }'))).toBeNull();
  });

  it('answers its model again when asked after its end, not "not JSON"', () => {
    const job = linesJob('{"a":1}');
    const first = runJob(job);
    expect(first).not.toBeNull();
    expect(runJob(job)).toBe(first);
  });

  it('turns a model back into indented text', () => {
    expect(linesText(buildLines('{"a":[1,2]}')!)).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}');
    expect(linesText(buildLines('{"a":1}')!, 5)).toBeNull();
  });
});
