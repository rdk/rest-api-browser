import { describe, expect, it } from 'vitest';
import type { ClassSearchHit } from './codeintel';
import { findQueryOf, findTextOf, logClassMatches, logSpans, pickLogClass, topLevelClass, type LogSpan } from './logjava';

const links = (spans: LogSpan[]) => spans.filter((s) => s.link).map((s) => ({ text: s.text, link: s.link }));
const kinds = (s: LogSpan) => (s.parts ?? [s]).map((p) => `${p.kind ?? '-'}:${p.text}`);

describe('logSpans', () => {
  it('keeps the text: the spans joined give the entry back', () => {
    const text = '2026-12-10 12:00:00,100+0000 exec-1 ERROR admin [c.a.j.rest.Foo] Boom in com.example.Bar\r\n'
      + 'java.lang.IllegalStateException: no com.example.pkg here\n'
      + '\tat java.base/java.lang.Thread.run(Thread.java:1583) ~[?:?]\n'
      + 'Caused by: com.example.FooException: x\n\t... 42 more\n';
    expect(logSpans(text).map((s) => s.text).join('')).toBe(text);
  });

  it('colours a stack frame and links it to its class at its line', () => {
    const spans = logSpans('\tat com.example.web.FooResource.get(FooResource.java:42) ~[foo-plugin-1.0.jar:?]');
    const frame = spans.find((s) => s.link)!;
    expect(frame.text).toBe('com.example.web.FooResource.get(FooResource.java:42)');
    expect(kinds(frame)).toEqual([
      'pkg:com.example.web.', 'type:FooResource', 'punct:.', 'method:get', 'punct:(', 'file:FooResource.java', 'punct::', 'num:42', 'punct:)',
    ]);
    expect(frame.link).toEqual({ kind: 'class', fqcn: 'com.example.web.FooResource', line: 42, method: 'get' });
    expect(spans.map((s) => `${s.kind ?? '-'}:${s.text}`)).toEqual([
      '-:\t', 'kw:at', '-: ', `-:${frame.text}`, 'dim: ~[foo-plugin-1.0.jar:?]',
    ]);
  });

  it('opens the top-level class of a nested, lambda or generated frame, and leaves a proxy unlinked', () => {
    const frame = (line: string) => links(logSpans(line))[0]?.link;
    expect(frame('at com.example.Outer$Inner.run(Outer.java:7)')).toEqual({ kind: 'class', fqcn: 'com.example.Outer', line: 7, method: 'run' });
    expect(frame('at com.example.Outer.lambda$handle$0(Outer.java:9)')).toEqual({ kind: 'class', fqcn: 'com.example.Outer', line: 9, method: 'handle' });
    expect(frame('at com.example.Outer$$Lambda/0x000001f001234567.apply(Unknown Source)')).toEqual({ kind: 'class', fqcn: 'com.example.Outer', method: 'apply' });
    expect(frame('at com.example.Outer$$Lambda$14/1234567.apply(Unknown Source)')).toEqual({ kind: 'class', fqcn: 'com.example.Outer', method: 'apply' });
    expect(frame('at com.example.Outer.<init>(Outer.java:3)')).toEqual({ kind: 'class', fqcn: 'com.example.Outer', line: 3 });
    expect(frame('at app//com.example.Outer.go(Native Method)')).toEqual({ kind: 'class', fqcn: 'com.example.Outer', method: 'go' });
    const proxy = logSpans('at jdk.proxy2.$Proxy45.invoke(Unknown Source)');
    expect(links(proxy)).toEqual([]);
    expect(proxy.find((s) => s.parts)?.parts?.[1]).toEqual({ text: '$Proxy45', kind: 'type' });
  });

  it('dims the module and loader of a frame, the "... more" lines, and marks "Caused by:"', () => {
    const spans = logSpans('\tat java.base/java.lang.Thread.run(Thread.java:1583)\nCaused by: com.example.FooException: x\n\t... 42 more');
    expect(spans.filter((s) => s.kind === 'dim' || s.kind === 'kw').map((s) => s.text)).toEqual(['at', 'java.base/', 'Caused by:', '... 42 more']);
    const cause = spans.find((s) => s.link?.kind === 'class' && s.text === 'com.example.FooException')!;
    expect(kinds(cause)).toEqual(['pkg:com.example.', 'exc:FooException']);
  });

  it('links class names anywhere in the text, and finds the shortened ones first', () => {
    const spans = logSpans('ERROR [c.a.j.rest.FooResource] [atlassian.confluence.pages.Page] cannot cast class '
      + 'org.example.A to [Lorg.example.B; (com.example.Holder.VALUE)');
    expect(links(spans)).toEqual([
      { text: 'c.a.j.rest.FooResource', link: { kind: 'find', written: 'c.a.j.rest.FooResource' } },
      { text: 'atlassian.confluence.pages.Page', link: { kind: 'find', written: 'atlassian.confluence.pages.Page' } },
      { text: 'org.example.A', link: { kind: 'class', fqcn: 'org.example.A' } },
      { text: 'org.example.B', link: { kind: 'class', fqcn: 'org.example.B' } },
      { text: 'com.example.Holder', link: { kind: 'class', fqcn: 'com.example.Holder' } },
    ]);
    expect(spans.map((s) => s.text).join('')).toContain('com.example.Holder.VALUE)');
  });

  it('links packages under a known first name, but not host names, URLs, file names, keys or plugin keys', () => {
    const spans = logSpans('scanning com.example.web.rest. Host jira.example.com, see https://www.example.com/com.example.x.Y '
      + 'or mail a.b@example.com; read log4j2.xml, Foo.java, jira.option.allowUnassigned, com.example.plugin:module, '
      + 'com.example.jira-plugin, org.quartz.threadPool.threadCount, a.Foo, e.g. this');
    expect(links(spans)).toEqual([{ text: 'com.example.web.rest', link: { kind: 'package', name: 'com.example.web.rest' } }]);
  });

  it('joins prose into one span', () => {
    expect(logSpans('just some text, nothing here')).toEqual([{ text: 'just some text, nothing here' }]);
  });
});

describe('topLevelClass', () => {
  it('cuts nested and generated names to the class whose file holds them', () => {
    expect(topLevelClass('com.example.Foo')).toBe('com.example.Foo');
    expect(topLevelClass('com.example.Foo$1')).toBe('com.example.Foo');
    expect(topLevelClass('com.example.Foo$$EnhancerBySpringCGLIB$$abc')).toBe('com.example.Foo');
    expect(topLevelClass('com.example.Foo$$Lambda/0x01')).toBe('com.example.Foo');
    expect(topLevelClass('Foo')).toBe('Foo');
    expect(topLevelClass('com.sun.proxy.$Proxy12')).toBeNull();
  });
});

describe('finding a shortened class name', () => {
  const hit = (cls: string, bundleId = 1): ClassSearchHit => ({ class: cls, simpleName: cls.slice(cls.lastIndexOf('.') + 1), bundleId });

  it('asks the search for the simple name of an abbreviated name, and for the name itself when only its front is cut', () => {
    expect(findQueryOf('c.a.j.rest.FooResource')).toBe('.FooResource');
    expect(findTextOf('c.a.j.rest.FooResource')).toBe('FooResource');
    expect(findQueryOf('atlassian.confluence.Page')).toBe('atlassian.confluence.Page');
    expect(findTextOf('atlassian.confluence.Page')).toBe('atlassian.confluence.Page');
  });

  it('matches an abbreviated package part for part, and a cut one by its end', () => {
    expect(logClassMatches('c.a.j.rest.Foo', 'com.atlassian.jira.rest.Foo')).toBe(true);
    expect(logClassMatches('c.a.jira.rest.Foo', 'com.atlassian.jira.rest.Foo')).toBe(true);
    expect(logClassMatches('c.a.j.rest.Foo', 'com.atlassian.jira.rest.v2.Foo')).toBe(false);
    expect(logClassMatches('c.a.j.rest.Foo', 'com.atlassian.jira.web.Foo')).toBe(false);
    expect(logClassMatches('c.a.j.rest.Foo', 'com.atlassian.jira.rest.FooBar')).toBe(false);
    expect(logClassMatches('atlassian.confluence.Page', 'com.atlassian.confluence.Page')).toBe(true);
    expect(logClassMatches('atlassian.confluence.Page', 'com.atlassian.confluence.pages.Page')).toBe(false);
    expect(logClassMatches('webwork.action.ActionSupport', 'webwork.action.ActionSupport')).toBe(true);
  });

  it('picks the one class that matches, with its bundle when only one bundle has it', () => {
    expect(pickLogClass('c.a.j.rest.Foo', [hit('com.other.Foo'), hit('com.atlassian.jira.rest.Foo', 7)]))
      .toEqual({ fqcn: 'com.atlassian.jira.rest.Foo', bundleId: 7 });
    expect(pickLogClass('c.a.j.rest.Foo', [hit('com.atlassian.jira.rest.Foo', 7), hit('com.atlassian.jira.rest.Foo', 9)]))
      .toEqual({ fqcn: 'com.atlassian.jira.rest.Foo' });
    expect(pickLogClass('c.a.j.rest.Foo', [hit('com.atlassian.jira.rest.Foo'), hit('com.acme.jx.rest.Foo')])).toBeNull();
    expect(pickLogClass('c.a.j.rest.Foo', [])).toBeNull();
  });
});
