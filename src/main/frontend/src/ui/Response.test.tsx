// @vitest-environment jsdom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { index, module, op, summary } from '../testfixtures';
import type { RunResult } from '../core/responsetext';
import { createMatcher } from '../core/routes';
import { formatJson } from '../lib/json-lines';
import { clearEscapeStack } from '../lib/overlay';
import { resetResponseTab, ResponseView } from './Response';
import { unmountAll } from './testing';

const waitUntil = async (fn: () => boolean, ms = 600) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !fn()) {
    await new Promise((r) => setTimeout(r, 10));
  }
  return fn();
};

const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

afterEach(() => {
  unmountAll();
  resetResponseTab();
  clearEscapeStack();
  document.body.innerHTML = '';
  if (origClipboard) Object.defineProperty(navigator, 'clipboard', origClipboard);
  else delete (navigator as unknown as Record<string, unknown>).clipboard;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const jsonResult = (overrides: Partial<RunResult> = {}): RunResult => {
  const text = '{"alpha":"hit-one","beta":"hit-two"}';
  return {
    method: 'GET',
    url: '/jira/rest/api/2/serverInfo',
    status: 200,
    statusText: 'OK',
    ok: true,
    durationMs: 42,
    size: text.length,
    truncated: false,
    kind: 'json',
    contentType: 'application/json',
    headers: [
      ['content-type', 'application/json'],
      ['x-node-id', 'node-a'],
    ],
    requestHeaders: [['Accept', 'application/json']],
    requestBodyBytes: 0,
    sessionExpired: false,
    text,
    ...overrides,
  };
};

describe('ui/ResponseView', () => {
  it('renders idle, running with cancel, error states, and session-expired banner', () => {
    const onCancel = vi.fn();

    render(
      <div class="rab-n">
        <ResponseView result={null} running={false} onCancel={onCancel} maximized={false} onMaximize={vi.fn()} baseUrl="/jira" />
      </div>,
      document.body,
    );
    expect(document.querySelector('[data-testid=response-idle]')).not.toBeNull();

    render(
      <div class="rab-n">
        <ResponseView result={null} running onCancel={onCancel} maximized={false} onMaximize={vi.fn()} baseUrl="/jira" />
      </div>,
      document.body,
    );
    expect(document.querySelector('[data-testid=response-running]')).not.toBeNull();
    (document.querySelector('[data-testid=response-running] button') as HTMLButtonElement).click();
    expect(onCancel).toHaveBeenCalledTimes(1);

    render(
      <div class="rab-n">
        <ResponseView
          result={jsonResult({ error: 'aborted', ok: false, status: 0 })}
          running={false}
          onCancel={onCancel}
          maximized={false}
          onMaximize={vi.fn()}
          baseUrl="/jira"
        />
      </div>,
      document.body,
    );
    expect(document.querySelector('[data-testid=response-error]')?.textContent).toContain('The request was cancelled.');

    render(
      <div class="rab-n">
        <ResponseView
          result={jsonResult({ status: 401, statusText: 'Unauthorized', ok: false, sessionExpired: true })}
          running={false}
          onCancel={onCancel}
          maximized={false}
          onMaximize={vi.fn()}
          baseUrl="/jira"
        />
      </div>,
      document.body,
    );
    expect(document.querySelector('[data-testid=session-expired]')).not.toBeNull();
  });

  it('toggles Reply Wrap, cycles FindBox/useFind matches, switches tabs, and copies formatted text', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      method: 'GET',
      headers: [
        ['Accept', 'application/json'],
        ['X-Forwarded-Host', 'proxy.example'],
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const res = jsonResult();
    render(
      <div class="rab-n">
        <ResponseView result={res} running={false} onCancel={vi.fn()} maximized={false} onMaximize={vi.fn()} baseUrl="/jira" />
      </div>,
      document.body,
    );

    expect(document.querySelector('[data-testid=response-status]')?.textContent?.trim()).toBe('200 OK');

    // Toggle Reply Wrap on and off
    const wrapBtn = document.querySelector('[data-testid=toggle-wrap]') as HTMLButtonElement;
    wrapBtn.click();
    await waitUntil(() => !!document.querySelector('[data-testid=pretty-wrapped]'));
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('true');

    wrapBtn.click();
    await waitUntil(() => !document.querySelector('[data-testid=pretty-wrapped]'));
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('false');

    // FindBox: wait for input state commit before flushing pending search with Enter
    const findInput = document.querySelector('input[type=search]') as HTMLInputElement;
    findInput.value = 'hit';
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    await waitUntil(() => !!document.querySelector('[data-testid=find-count]'));
    findInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await waitUntil(() => document.querySelector('[data-testid=find-count]')?.textContent === '1 of 2 lines');
    expect(document.querySelector('[data-testid=find-count]')?.textContent).toBe('1 of 2 lines');

    findInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await waitUntil(() => document.querySelector('[data-testid=find-count]')?.textContent === '2 of 2 lines');
    expect(document.querySelector('[data-testid=find-count]')?.textContent).toBe('2 of 2 lines');

    findInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    await waitUntil(() => document.querySelector('[data-testid=find-count]')?.textContent === '1 of 2 lines');
    expect(document.querySelector('[data-testid=find-count]')?.textContent).toBe('1 of 2 lines');

    findInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await waitUntil(() => findInput.value === '' && !document.querySelector('[data-testid=find-count]'));

    // Copy from Reply takes the body formatted (with a trailing newline)
    const copyBtn = document.querySelector('[data-testid=copy-content]') as HTMLButtonElement;
    copyBtn.click();
    await waitUntil(() => writeText.mock.calls.length === 1 && copyBtn.getAttribute('data-state') === 'done');
    expect(writeText).toHaveBeenCalledWith(formatJson(res.text!) + '\n');

    // Tabs: Stats, Reply, Raw, Request, Export (no Log: not a system administrator)
    const tabs = () => [...document.querySelectorAll('.rab-n-tabbar-response [role=tab]')].map((t) => t.textContent);
    expect(tabs()).toEqual(['Stats', 'Reply', 'Raw', 'Request', 'Export']);
    const tabNamed = (name: string) =>
      [...document.querySelectorAll('.rab-n-tabbar-response [role=tab]')].find((t) => t.textContent === name) as HTMLButtonElement;

    tabNamed('Raw').click();
    await waitUntil(() => !!document.querySelector('[data-testid=raw-facts]'));
    expect(document.querySelector('#rab-n-response-pane')?.textContent).toContain(res.text!);
    expect(document.querySelector('[data-testid=raw-facts]')?.textContent).toContain('36 characters');

    tabNamed('Stats').click();
    await waitUntil(() => !!document.querySelector('[data-testid=response-headers]'));
    expect(document.querySelector('[data-testid=stats-status]')?.textContent).toContain('200 OK');
    expect(document.querySelector('[data-testid=stats-body]')?.textContent).toContain('Object with 2 keys');
    expect(document.querySelector('[data-testid=response-headers]')?.textContent).toContain('node-a');
    expect(document.querySelector('[data-testid=toggle-wrap]')).toBeNull();
    expect(document.querySelector('input[type=search]')).toBeNull();

    tabNamed('Request').click();
    await waitUntil(() => document.querySelector('[data-testid=browser-header]')?.textContent?.includes('proxy.example') ?? false);
    expect(document.querySelector('[data-testid=request-line]')?.textContent).toContain('/jira/rest/api/2/serverInfo');
    expect(document.querySelector('[data-testid=request-header]')?.textContent).toContain('Accept');
    expect(document.querySelector('[data-testid=browser-header]')?.textContent).toContain('X-Forwarded-Host: proxy.example');

    tabNamed('Export').click();
    await waitUntil(() => !!document.querySelector('[data-testid=export-preview]'));
    expect(document.querySelector('[data-testid=export-preview]')?.textContent).toContain('## GET /jira/rest/api/2/serverInfo → 200 OK');
    expect(document.querySelector('[data-testid=copy-content]')).toBeNull();
  });

  it('opens the next answer on the tab chosen last', async () => {
    const props = { running: false, onCancel: vi.fn(), maximized: false, onMaximize: vi.fn(), baseUrl: '/jira' };
    render(<div class="rab-n"><ResponseView result={jsonResult()} {...props} /></div>, document.body);
    expect(document.querySelector('[role=tab][aria-selected=true]')?.textContent).toBe('Reply');
    ([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Stats') as HTMLButtonElement).click();
    await waitUntil(() => !!document.querySelector('[data-testid=response-stats]'));
    unmountAll();
    render(<div class="rab-n"><ResponseView result={jsonResult({ status: 404, statusText: 'Not Found' })} {...props} /></div>, document.body);
    expect(document.querySelector('[role=tab][aria-selected=true]')?.textContent).toBe('Stats');
    expect(document.querySelector('[data-testid=stats-status]')?.textContent).toContain('404');
  });

  it('hides the request\'s secrets until asked, and Copy follows', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ headers: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const res = jsonResult({
      url: '/jira/rest/api/2/serverInfo?token=s3cret',
      requestHeaders: [['Accept', 'application/json'], ['Authorization', 'Bearer abc']],
      request: { pathParams: [], bodyKind: 'none' },
    });
    render(<div class="rab-n"><ResponseView result={res} running={false} onCancel={vi.fn()} maximized={false} onMaximize={vi.fn()} baseUrl="/jira" /></div>, document.body);
    ([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Request') as HTMLButtonElement).click();
    await waitUntil(() => !!document.querySelector('[data-testid=request-reveal]'));
    const pane = () => document.querySelector('[data-testid=request-view]')?.textContent ?? '';
    expect(pane()).not.toContain('Bearer abc');
    expect(pane()).not.toContain('s3cret');
    // the status line shows the URL as the Request tab does
    const statusUrl = () => document.querySelector('[data-testid=status-url]')?.textContent ?? '';
    expect(statusUrl()).toBe('GET /jira/rest/api/2/serverInfo?token=(hidden)');

    const copy = () => document.querySelector('[data-testid=copy-content]') as HTMLButtonElement;
    copy().click();
    await waitUntil(() => writeText.mock.calls.length === 1);
    expect(writeText.mock.calls[0]).toEqual([expect.stringContaining('Authorization: (hidden)')]);

    (document.querySelector('[data-testid=request-reveal]') as HTMLInputElement).click();
    await waitUntil(() => pane().includes('Bearer abc'));
    expect(pane()).toContain('s3cret');
    expect(statusUrl()).toContain('token=s3cret');
    copy().click();
    await waitUntil(() => writeText.mock.calls.length === 2);
    expect(writeText.mock.calls[1]).toEqual([expect.stringContaining('Authorization: Bearer abc')]);
  });

  it('does not copy the request once its tab is left: the answer about the headers comes too late for that click', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    let answer: (r: Response) => void = () => undefined;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => {
      answer = r;
    }));
    vi.stubGlobal('fetch', fetchMock);
    const res = jsonResult({ request: { pathParams: [], bodyKind: 'none' } });
    render(<div class="rab-n"><ResponseView result={res} running={false} onCancel={vi.fn()} maximized={false} onMaximize={vi.fn()} baseUrl="/jira" /></div>, document.body);
    const tab = (name: string) => [...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === name) as HTMLButtonElement;
    tab('Request').click();
    await waitUntil(() => (document.querySelector('[data-testid=request-view]')?.textContent ?? '').includes('Asking the server what it receives'));
    (document.querySelector('[data-testid=copy-content]') as HTMLButtonElement).click();
    expect(fetchMock).toHaveBeenCalled();
    tab('Stats').click();
    await waitUntil(() => tab('Stats').getAttribute('aria-selected') === 'true');
    answer(new Response(JSON.stringify({ headers: [['Accept', 'application/json']] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await new Promise((r) => setTimeout(r, 30));
    expect(writeText).not.toHaveBeenCalled();
  });

  it('shows the Log tab to a system administrator for a tagged request and reads its lines', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/rest/restbrowser/1/log')) {
        return new Response(JSON.stringify({
          request: 'abcdef0123456789', known: true, running: false, done: true, file: 'atlassian-jira.log', matchedBy: 'thread', next: 300,
          entries: [
            { level: 'WARN', time: 1, text: '2026-12-10 12:00:00,000 exec-1 WARN slow query' },
            { level: 'ERROR', time: 2, text: '2026-12-10 12:00:00,100 exec-1 ERROR boom\n\tat a.B(B.java:1)' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const props = { running: false, onCancel: vi.fn(), maximized: false, onMaximize: vi.fn(), baseUrl: '/jira' };
    const tagged = jsonResult({ requestId: 'abcdef0123456789' });
    render(<div class="rab-n"><ResponseView result={tagged} {...props} /></div>, document.body);
    expect([...document.querySelectorAll('[role=tab]')].map((t) => t.textContent)).not.toContain('Log');
    render(<div class="rab-n"><ResponseView result={jsonResult()} {...props} sysadmin /></div>, document.body);
    expect([...document.querySelectorAll('[role=tab]')].map((t) => t.textContent)).not.toContain('Log');

    render(<div class="rab-n"><ResponseView result={tagged} {...props} sysadmin /></div>, document.body);
    ([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Log') as HTMLButtonElement).click();
    await waitUntil(() => document.querySelectorAll('.rab-n-log-entry').length === 2);
    expect(fetchMock).toHaveBeenCalledWith('/jira/rest/restbrowser/1/log?request=abcdef0123456789', expect.anything());
    expect(document.querySelector('[data-testid=log-status]')?.textContent).toContain('2 entries from atlassian-jira.log, matched by its thread and time');
    expect(document.querySelector('.rab-n-log-entry.level-error')?.textContent).toContain('\tat a.B(B.java:1)');

    const errorEntry = document.querySelector('.rab-n-log-entry.level-error') as HTMLElement;
    expect(errorEntry.style.getPropertyValue('--rab-log-lines')).toBe('2');

    const level = document.querySelector('[data-testid=log-level]') as HTMLSelectElement;
    level.value = 'ERROR';
    level.dispatchEvent(new Event('change', { bubbles: true }));
    await waitUntil(() => document.querySelectorAll('.rab-n-log-entry').length === 1);
    expect(document.querySelectorAll('.rab-n-log-entry')).toHaveLength(1);
    // Each entry keeps its own element, so the height the browser remembers for it off screen stays its own.
    expect(document.querySelector('.rab-n-log-entry')).toBe(errorEntry);
    expect(fetchMock).toHaveBeenCalledTimes(1);   // done: no more polling
  });

  it('colours the Java in the Log tab and opens it in the decompiler window', async () => {
    const trace = '2026-12-10 12:00:00,100+0000 exec-1 ERROR admin [c.a.j.rest.FooResource] Boom in package com.example.web\n'
      + 'java.lang.IllegalStateException: no\n'
      + '\tat com.example.web.FooResource$Inner.get(FooResource.java:42) ~[foo-plugin-1.0.jar:?]\n'
      + '\tat com.example.web.Other.run(Unknown Source)\n'
      + '\t... 7 more';
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/rest/restbrowser/1/log')) {
        return new Response(JSON.stringify({
          request: 'abcdef0123456789', known: true, running: false, done: true, entries: [{ level: 'ERROR', time: 2, text: trace }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (String(url).includes('/rest/restbrowser/1/code/search')) {
        return new Response(JSON.stringify({
          format: 1, query: '.FooResource', truncated: false,
          results: [
            { class: 'com.other.FooResource', simpleName: 'FooResource', bundleId: 3 },
            { class: 'com.atlassian.jira.rest.FooResource', simpleName: 'FooResource', bundleId: 12 },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onOpenClass = vi.fn();
    const onSearchClass = vi.fn();
    const props = { running: false, onCancel: vi.fn(), maximized: false, onMaximize: vi.fn(), baseUrl: '/jira', sysadmin: true };
    render(<div class="rab-n"><ResponseView result={jsonResult({ requestId: 'abcdef0123456789' })} {...props}
                                            onOpenClass={onOpenClass} onSearchClass={onSearchClass} /></div>, document.body);
    ([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Log') as HTMLButtonElement).click();
    await waitUntil(() => document.querySelectorAll('[data-log-link]').length > 0);
    const entry = document.querySelector('.rab-n-log-entry') as HTMLElement;
    expect(entry.textContent).toBe(trace);
    expect(entry.style.getPropertyValue('--rab-log-lines')).toBe('5');   // its height until it is first drawn
    const links = [...entry.querySelectorAll<HTMLElement>('[data-log-link]')];
    expect(links.map((l) => l.textContent)).toEqual([
      'c.a.j.rest.FooResource', 'com.example.web', 'java.lang.IllegalStateException',
      'com.example.web.FooResource$Inner.get(FooResource.java:42)', 'com.example.web.Other.run(Unknown Source)',
    ]);
    expect(links.map((l) => l.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    expect(entry.querySelector('.rab-n-log-exc')?.textContent).toBe('IllegalStateException');
    expect(links[3].getAttribute('data-class-ref')).toBe('com.example.web.FooResource');

    links[3].click();
    expect(onOpenClass).toHaveBeenLastCalledWith({
      target: 'com.example.web.FooResource', candidates: ['com.example.web.FooResource'], focusMethod: 'get', focusLine: 42, focusLineOrigin: 'bytecode',
    });
    links[3].focus();
    links[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(links[4]);
    expect(links.map((l) => l.tabIndex)).toEqual([-1, -1, -1, -1, 0]);
    links[4].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onOpenClass).toHaveBeenLastCalledWith({ target: 'com.example.web.Other', candidates: ['com.example.web.Other'], focusMethod: 'run' });

    links[1].click();
    expect(onSearchClass).toHaveBeenLastCalledWith('com.example.web.');

    links[0].click();
    expect(links[0].getAttribute('aria-busy')).toBe('true');
    await waitUntil(() => onOpenClass.mock.calls.length === 3);
    expect(fetchMock).toHaveBeenCalledWith('/jira/rest/restbrowser/1/code/search?q=.FooResource&limit=100', expect.anything());
    expect(onOpenClass).toHaveBeenLastCalledWith({ target: 'com.atlassian.jira.rest.FooResource', candidates: ['com.atlassian.jira.rest.FooResource'], fromBundle: 12 });
    expect(links[0].hasAttribute('aria-busy')).toBe(false);
  });

  it('colours the Java in the Log tab without links when nothing can open it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      request: 'abcdef0123456789', known: true, running: false, done: true,
      entries: [{ level: 'ERROR', time: 2, text: 'boom\n\tat com.example.Foo.get(Foo.java:1)' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const props = { running: false, onCancel: vi.fn(), maximized: false, onMaximize: vi.fn(), baseUrl: '/jira', sysadmin: true };
    render(<div class="rab-n"><ResponseView result={jsonResult({ requestId: 'abcdef0123456789' })} {...props} /></div>, document.body);
    ([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Log') as HTMLButtonElement).click();
    await waitUntil(() => !!document.querySelector('.rab-n-log-name'));
    expect(document.querySelector('.rab-n-log-name')?.textContent).toBe('com.example.Foo.get(Foo.java:1)');
    expect(document.querySelector('[data-log-link], [data-class-ref]')).toBeNull();
  });

  it('formats XML with colors, and says when it is not well-formed', async () => {
    const props = { running: false, onCancel: vi.fn(), maximized: false, onMaximize: vi.fn(), baseUrl: '/jira' };
    const xml = '<a x="1"><b>t</b></a>';
    render(<div class="rab-n"><ResponseView result={jsonResult({ kind: 'xml', contentType: 'application/xml', text: xml, size: xml.length })} {...props} /></div>, document.body);
    await waitUntil(() => !!document.querySelector('.rab-n-syn-tag'));
    expect(document.querySelector('.rab-n-syn-attr')?.textContent).toBe('x');
    expect(document.querySelector('[data-testid=reply-failed]')).toBeNull();

    const bad = '<a><b></a>';
    render(<div class="rab-n"><ResponseView result={jsonResult({ kind: 'xml', contentType: 'application/xml', text: bad, size: bad.length })} {...props} /></div>, document.body);
    await waitUntil(() => !!document.querySelector('[data-testid=reply-failed]'));
    expect(document.querySelector('[data-testid=reply-failed]')?.textContent).toContain('not well-formed XML');
    expect(document.querySelector('#rab-n-response-pane')?.textContent).toContain(bad);
  });

  it('formats a big body in slices, showing progress meanwhile', async () => {
    const items = Array.from({ length: 20_000 }, (_, i) => ({ id: i, name: 'item ' + i, tags: ['a', 'b'] }));
    const text = JSON.stringify(items);
    expect(text.length).toBeGreaterThan(512 * 1024);
    const props = { running: false, onCancel: vi.fn(), maximized: false, onMaximize: vi.fn(), baseUrl: '/jira' };
    render(<div class="rab-n"><ResponseView result={jsonResult({ text, size: text.length })} {...props} /></div>, document.body);
    expect(document.querySelector('[data-testid=reply-progress]')?.textContent).toContain('Formatting');
    await waitUntil(() => !!document.querySelector('.rab-n-code-pretty') && !document.querySelector('[data-testid=reply-progress]'), 5000);
    expect(document.querySelector('[data-testid=reply-progress]')).toBeNull();
    expect(document.querySelector('.rab-n-code-pretty')).not.toBeNull();
  });

  it('renders clickable same-origin /rest/... links in Reply JSON and ignores cross-origin links', async () => {
    const sm = summary([module('jira:api2', 'api/2')]);
    const issueOp = op('jira:api2', 'GET', 'issue/{id}');
    const matcher = createMatcher(sm, index([issueOp]));
    const onFollowRestLink = vi.fn();
    const res = jsonResult({
      text: JSON.stringify({
        self: '/jira/rest/api/2/issue/ABC-99?fields=summary',
        external: 'https://foreign.example.com/jira/rest/api/2/issue/ABC-100',
      }),
    });

    render(
      <div class="rab-n">
        <ResponseView
          result={res}
          running={false}
          onCancel={vi.fn()}
          maximized={false}
          onMaximize={vi.fn()}
          baseUrl="/jira"
          matcher={matcher}
          onFollowRestLink={onFollowRestLink}
        />
      </div>,
      document.body,
    );

    const links = [...document.querySelectorAll<HTMLButtonElement>('[data-testid=json-rest-link]')];
    expect(links).toHaveLength(1);
    expect(links[0].textContent).toBe('/jira/rest/api/2/issue/ABC-99?fields=summary');

    links[0].click();
    expect(onFollowRestLink).toHaveBeenCalledTimes(1);
    expect(onFollowRestLink).toHaveBeenCalledWith(
      issueOp,
      expect.objectContaining({
        values: { id: 'ABC-99' },
        query: { fields: ['summary'] },
      }),
    );
  });
});
