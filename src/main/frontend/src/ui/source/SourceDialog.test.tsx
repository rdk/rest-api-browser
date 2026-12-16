// @vitest-environment jsdom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearDetails } from '../../core/details';
import { openSourceTab, EMPTY_SOURCE_TABS } from '../../core/sourcetabs';
import { clearEscapeStack } from '../../lib/overlay';
import { SourceCode } from './SourceCodeView';
import { SourceDialog } from './SourceDialog';
import { unmountAll } from '../testing';

afterEach(() => {
  unmountAll();
  clearEscapeStack();
  clearDetails();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ui/source/SourceDialog', () => {
  it('renders tabs, supports quick-open Class:line syntax, and minimizes on Escape', async () => {
    const onOpenClass = vi.fn();
    const onMinimize = vi.fn();
    const state = openSourceTab(EMPTY_SOURCE_TABS, { target: 'com.example.DemoResource' });

    render(
      <div class="rab-n">
        <div class="rab-n-topbar" />
        <div class="rab-n-body-row" />
        <SourceDialog
          baseUrl="/jira"
          state={state}
          decompiler="vineflower"
          onDecompiler={() => undefined}
          onSelectTab={() => undefined}
          onCloseTab={() => undefined}
          onCloseAll={() => undefined}
          onUndo={() => undefined}
          onOpenClass={onOpenClass}
          onResolveTab={() => undefined}
          onMinimize={onMinimize}
        />
      </div>,
      document.body,
    );

    const waitUntil = async (fn: () => boolean, ms = 500) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
      return fn();
    };
    await waitUntil(() => !!document.querySelector('.rab-n-topbar')?.hasAttribute('inert'));
    expect(document.querySelector('[data-testid=source-dialog]')).not.toBeNull();
    expect(document.querySelector('.rab-n-topbar')?.hasAttribute('inert')).toBe(true);

    // Open quick-open input, type Class:42, and submit
    const addBtn = document.querySelector('[data-testid=source-dialog-add]') as HTMLButtonElement;
    addBtn.click();
    await waitUntil(() => !!document.querySelector('[data-testid=source-dialog-quickopen]'));

    const form = document.querySelector('[data-testid=source-dialog-quickopen]') as HTMLFormElement;
    const input = form.querySelector('input') as HTMLInputElement;
    input.value = 'com.example.Other:42';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    expect(onOpenClass).toHaveBeenCalledWith({
      target: 'com.example.Other',
      candidates: ['com.example.Other'],
      focusLine: 42,
      focusLineOrigin: 'bytecode',
    });

    // Escape minimizes the dialog
    await new Promise((r) => setTimeout(r, 20));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onMinimize).toHaveBeenCalledTimes(1);
  });

  it('undoes the last close with Ctrl+Z, and leaves the key to a field that is being typed in', async () => {
    const onUndo = vi.fn();
    const state = openSourceTab(EMPTY_SOURCE_TABS, { target: 'com.example.DemoResource' });
    render(
      <div class="rab-n">
        <SourceDialog baseUrl="/jira" state={state} decompiler="vineflower" onDecompiler={() => undefined}
                      onSelectTab={() => undefined} onCloseTab={() => undefined} onCloseAll={() => undefined}
                      onUndo={onUndo} onOpenClass={() => undefined} onResolveTab={() => undefined} onMinimize={() => undefined} />
      </div>,
      document.body,
    );
    await new Promise((r) => setTimeout(r, 30));   // the window's key listener is added in an effect
    const dialog = document.querySelector('[data-testid=source-dialog]') as HTMLElement;
    const press = (target: HTMLElement, init: KeyboardEventInit = {}) => {
      const e = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(e);
      return e;
    };

    // on the window itself (a button, the source): the last closed tab comes back, and the key goes no further
    expect(press(dialog.querySelector('button')!).defaultPrevented).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(press(dialog, { ctrlKey: false, metaKey: true, key: 'Z' }).defaultPrevented).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(2);

    // in a field, Ctrl+Z is the field's own undo: the window does not act and does not take the key
    const editable = document.createElement('div');
    // jsdom has no isContentEditable; a browser answers true for contenteditable="true"
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    for (const field of [document.createElement('input'), document.createElement('textarea'), document.createElement('select'), editable]) {
      dialog.appendChild(field);
      expect(press(field).defaultPrevented, field.tagName).toBe(false);
      field.remove();
    }
    expect(onUndo).toHaveBeenCalledTimes(2);
  });

  it('shows what the server says to do when a class is not decompiled: its hint, and the other decompiler by the switch that selects it', async () => {
    const hint = 'The decompiler had no result within 30 s and was stopped. Try decompiler=cfr, or /code/class for the outline.';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/catalog/details/source')
      ? new Response(JSON.stringify({ error: 'decompile-timeout', hint, decompilerFallback: 'cfr' }), { status: 503 })
      : new Response('{}', { status: 404 }))));
    const state = openSourceTab(EMPTY_SOURCE_TABS, { target: 'com.example.DemoResource' });
    render(
      <div class="rab-n">
        <SourceDialog baseUrl="/jira" state={state} decompiler="vineflower" onDecompiler={() => undefined}
                      onSelectTab={() => undefined} onCloseTab={() => undefined} onCloseAll={() => undefined}
                      onUndo={() => undefined} onOpenClass={() => undefined} onResolveTab={() => undefined} onMinimize={() => undefined} />
      </div>,
      document.body,
    );
    const end = Date.now() + 2000;
    while (Date.now() < end && !document.querySelector('[data-testid=dialog-error]')) await new Promise((r) => setTimeout(r, 15));

    const error = document.querySelector('[data-testid=dialog-error]') as HTMLElement;
    expect(error.textContent).toContain('The server could not decompile it (decompile-timeout).');
    expect(error.querySelector('button')?.textContent).toBe('Try again');
    expect(error.querySelector('[data-testid=source-error-hint]')?.textContent).toBe(hint);
    expect(error.querySelector('[data-testid=source-error-fallback]')?.textContent)
      .toBe('Try the other decompiler: choose CFR in the Vineflower / CFR switch above.');
    expect(error.querySelector('[data-testid=source-error-suggestions]')).toBeNull();
    // the switch the sentence points to is the one the window has: nothing new to press in the error
    expect(document.querySelector('[data-testid=source-dialog] [data-testid=decompiler-cfr]')?.textContent).toBe('CFR');
    expect(error.querySelectorAll('button')).toHaveLength(1);
  });

  it('opens the class search with the text it is asked for, its suggestions listed at once', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({
      format: 1, query: 'com.example.web.', truncated: false,
      results: [{ class: 'com.example.web.FooResource', simpleName: 'FooResource', bundleId: 4 }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const onOpenClass = vi.fn();
    const dialog = (state: typeof EMPTY_SOURCE_TABS, search?: { text: string; seq: number }) => (
      <div class="rab-n">
        <SourceDialog baseUrl="/jira" state={state} decompiler="vineflower" onDecompiler={() => undefined}
                      onSelectTab={() => undefined} onCloseTab={() => undefined} onCloseAll={() => undefined}
                      onUndo={() => undefined} onOpenClass={onOpenClass} onResolveTab={() => undefined}
                      onMinimize={() => undefined} search={search} />
      </div>
    );
    const waitUntil = async (fn: () => boolean, ms = 800) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
      return fn();
    };

    // No tab open: the empty window's search box takes the text.
    render(dialog({ ...EMPTY_SOURCE_TABS, open: true }, { text: 'com.example.web.', seq: 1 }), document.body);
    expect(await waitUntil(() => !!document.querySelector('[data-testid=quickopen-suggestion]'))).toBe(true);
    const box = document.querySelector('[data-testid=source-dialog-empty] input') as HTMLInputElement;
    expect(box.value).toBe('com.example.web.');
    expect(document.activeElement).toBe(box);
    expect(fetchMock).toHaveBeenCalledWith('/jira/rest/restbrowser/1/code/search?q=com.example.web.&limit=12', expect.anything());

    // A tab open: the quick-open bar opens with the next text.
    const state = openSourceTab(EMPTY_SOURCE_TABS, { target: 'com.example.DemoResource' });
    render(dialog(state, { text: 'FooResource', seq: 2 }), document.body);
    expect(await waitUntil(() => (document.querySelector('[data-testid=source-dialog-quickopen] input') as HTMLInputElement | null)?.value === 'FooResource')).toBe(true);
    expect(await waitUntil(() => fetchMock.mock.calls.some((c) => String(c[0]).includes('q=FooResource')))).toBe(true);
  });

  it('supports /code/search quick-open autocomplete, bytecode lineMap jumps, orig line status, and Copy link', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    const lines = Array.from({ length: 24 }, (_, i) => `// line ${i + 1}`);
    lines[16] = '    public String hello() {';
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/catalog/details/source')) {
        return new Response(JSON.stringify({
          format: 1,
          class: 'com.example.DemoResource',
          scope: 'class',
          decompilerId: 'vineflower',
          decompiler: 'Vineflower 1.12.0',
          bundleId: 42,
          totalLines: lines.length,
          lineMap: [10, 5, 42, 17],
          source: lines.join('\n'),
          refs: [],
        }), { status: 200 });
      }
      if (url.includes('/code/search?')) {
        return new Response(JSON.stringify({
          format: 1,
          query: 'Demo',
          limit: 12,
          count: 1,
          truncated: false,
          results: [{ class: 'com.example.DemoHelper', simpleName: 'DemoHelper', bundleId: 77, plugin: 'demo.plugin' }],
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }));

    const onOpenClass = vi.fn();
    const state = openSourceTab(EMPTY_SOURCE_TABS, {
      target: 'com.example.DemoResource',
      fromBundle: 42,
      focusLine: 42,
      focusLineOrigin: 'bytecode',
    });

    render(
      <div class="rab-n">
        <div class="rab-n-topbar" />
        <div class="rab-n-body-row" />
        <SourceDialog
          baseUrl="/jira"
          state={state}
          decompiler="vineflower"
          onDecompiler={() => undefined}
          onSelectTab={() => undefined}
          onCloseTab={() => undefined}
          onCloseAll={() => undefined}
          onUndo={() => undefined}
          onOpenClass={onOpenClass}
          onResolveTab={() => undefined}
          onMinimize={() => undefined}
        />
      </div>,
      document.body,
    );

    const waitUntil = async (fn: () => boolean, ms = 800) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
      return fn();
    };

    expect(await waitUntil(() => document.querySelector('[data-testid=source-dialog-pos]')?.textContent?.includes('orig :42') ?? false)).toBe(true);
    expect(document.querySelector('[data-testid=source-dialog-pos]')?.textContent).toContain('Line 17');

    // Copy link writes deep link using mapped original line 42
    const copyLink = document.querySelector('[data-testid=source-dialog-copy-link]') as HTMLButtonElement;
    copyLink.click();
    expect(await waitUntil(() => writeText.mock.calls.length === 1)).toBe(true);
    expect(writeText.mock.calls[0][0]).toContain('class=com.example.DemoResource');
    expect(writeText.mock.calls[0][0]).toContain('line=42');

    // Quick-open autocomplete search
    (document.querySelector('[data-testid=source-dialog-add]') as HTMLButtonElement).click();
    expect(await waitUntil(() => !!document.querySelector('[data-testid=source-dialog-quickopen] input'))).toBe(true);
    const input = document.querySelector('[data-testid=source-dialog-quickopen] input') as HTMLInputElement;
    input.value = 'Demo:88';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(await waitUntil(() => !!document.querySelector('[data-testid=quickopen-suggestion]'))).toBe(true);

    (document.querySelector('[data-testid=quickopen-suggestion]') as HTMLButtonElement).click();
    expect(onOpenClass).toHaveBeenCalledWith({
      target: 'com.example.DemoHelper',
      candidates: ['com.example.DemoHelper'],
      fromBundle: 77,
      focusLine: 88,
      focusLineOrigin: 'bytecode',
    });
  });

  it('keeps only a single roving tabIndex=0 stop across SourceCode links instead of one per reference', () => {
    const src = [
      'package com.example;',
      'import java.util.List;',
      'public class Demo {',
      ...Array.from({ length: 12 }, (_, i) => `  public List<String> m${i}(String a, Integer b) { return null; }`),
      '}',
    ].join('\n');
    render(
      <SourceCode
        source={src}
        className="com.example.Demo"
        refs={['java.util.List', 'java.lang.String', 'java.lang.Integer']}
        onOpenClass={() => undefined}
      />,
      document.body,
    );
    const links = [...document.querySelectorAll<HTMLElement>('[data-class-ref]')];
    expect(links.length).toBeGreaterThan(20);
    const tabStops = links.filter((el) => el.getAttribute('tabindex') === '0');
    expect(tabStops).toHaveLength(1);
    expect(links.filter((el) => el.getAttribute('tabindex') === '-1')).toHaveLength(links.length - 1);
  });
});
