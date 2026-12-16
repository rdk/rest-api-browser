// @vitest-environment jsdom
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearEscapeStack } from '../lib/overlay';
import { BusyButton, CheckMark, CopyButton, MaximizeButton, MethodBadge, PathText, pinnedKind, RichTip, SearchInput, Tabs, useBusyFlash, usePin, type PinKind } from './bits';
import { unmountAll } from './testing';

afterEach(() => {
  unmountAll();
  clearEscapeStack();
  document.body.innerHTML = '';
});

describe('SearchInput', () => {
  it('clears its text on Escape and keeps the key from what is behind; an empty box lets Escape go on', () => {
    const behind = vi.fn();
    document.addEventListener('keydown', behind);
    let typed = '';
    function Box() {
      const [v, setV] = useState('abc');
      typed = v;
      return <SearchInput value={v} onValue={setV} ariaLabel="Filter" testId="box" />;
    }
    act(() => render(<Box />, document.body));
    const input = document.querySelector('[data-testid=box]') as HTMLInputElement;
    expect(input.type).toBe('search');
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(typed).toBe('');
    expect(behind).not.toHaveBeenCalled();
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(behind).toHaveBeenCalledTimes(1);
    document.removeEventListener('keydown', behind);
  });
});

describe('ui/bits components', () => {
  it('renders MethodBadge, PathText, CheckMark with rich tip attributes, and MaximizeButton', () => {
    const onToggle = vi.fn();
    render(
      <div>
        <MethodBadge method="DELETE" showTip />
        <PathText path="api/2/issue/{id}" prefix={5} words={['issue']} />
        <CheckMark check={{ state: 'warn', message: 'Required value' }} />
        <MaximizeButton on={false} onToggle={onToggle} what="request" testId="max-req" />
      </div>,
      document.body,
    );
    expect(document.querySelector('.rab-n-method-delete')?.textContent).toContain('DEL');
    expect(document.querySelector('.rab-n-pp-hit')?.textContent).toBe('issue');
    const check = document.querySelector('[data-testid=check]') as HTMLElement;
    expect(check.dataset.state).toBe('warn');
    expect(check.getAttribute('data-tip')).toBe('Required value');

    const maxBtn = document.querySelector('[data-testid=max-req]') as HTMLButtonElement;
    maxBtn.click();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('supports WAI-ARIA tablist ArrowLeft/ArrowRight/Home/End keyboard navigation in Tabs', () => {
    const onChange = vi.fn();
    render(
      <Tabs
        value="params"
        onChange={onChange}
        label="Request tabs"
        panelId="req-pane"
        tabs={[
          { id: 'params', label: 'Params' },
          { id: 'headers', label: 'Headers' },
          { id: 'java', label: 'Java' },
        ]}
      />,
      document.body,
    );
    const list = document.querySelector('[role=tablist]') as HTMLElement;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith('headers');
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith('java');
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith('params');
  });

  it('pins and unpins RichTip on click and releases prior pinned tooltip when another pins', async () => {
    render(
      <div class="rab-n">
        <RichTip testId="tip-1" tip={<span>First tooltip</span>}>
          <span class="t1">First badge</span>
        </RichTip>
        <RichTip testId="tip-2" tip={<span>Second tooltip</span>}>
          <span class="t2">Second badge</span>
        </RichTip>
      </div>,
      document.body,
    );
    const wraps = document.querySelectorAll('.rab-n-tip-wrap');
    const targets = document.querySelectorAll<HTMLElement>('.rab-n-tip-target');
    expect(targets[0].getAttribute('role')).toBe('button');
    expect(targets[0].getAttribute('aria-pressed')).toBe('false');

    const waitUntil = async (fn: () => boolean, ms = 500) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
      return fn();
    };
    const flushEffects = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 20)));

    targets[0].click();
    await waitUntil(() => wraps[0].classList.contains('pinned'));
    await flushEffects();
    expect(wraps[0].classList.contains('pinned')).toBe(true);
    expect(targets[0].getAttribute('aria-pressed')).toBe('true');

    // Pinning a second tooltip automatically unpins the first
    targets[1].click();
    await waitUntil(() => wraps[1].classList.contains('pinned') && !wraps[0].classList.contains('pinned'));
    await flushEffects();
    expect(wraps[0].classList.contains('pinned')).toBe(false);
    expect(wraps[1].classList.contains('pinned')).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await waitUntil(() => !wraps[1].classList.contains('pinned'));
    expect(wraps[1].classList.contains('pinned')).toBe(false);
  });

  it('tells what is pinned while its box is in the page', () => {
    function Pinnable({ show, kind }: { show: boolean; kind: PinKind }) {
      const box = useRef<HTMLDivElement>(null);
      const [, setPin] = usePin(() => true, box, undefined, undefined, kind);
      return (
        <div>
          {show && <div ref={box}>Card</div>}
          <button type="button" data-testid="pin" onClick={() => setPin(true)}>Pin</button>
        </div>
      );
    }
    act(() => render(<Pinnable show kind="dialog" />, document.body));
    expect(pinnedKind()).toBeNull();
    act(() => (document.querySelector('[data-testid=pin]') as HTMLButtonElement).click());
    expect(pinnedKind()).toBe('dialog');
    // Its card hidden while pinned: nothing in the page holds the pin, so hover cards and tips may show again.
    act(() => render(<Pinnable show={false} kind="dialog" />, document.body));
    expect(pinnedKind()).toBeNull();
    act(() => render(<Pinnable show kind="dialog" />, document.body));
    expect(pinnedKind()).toBe('dialog');
    unmountAll();
    expect(pinnedKind()).toBeNull();

    act(() => render(<Pinnable show kind="tip" />, document.body));
    act(() => (document.querySelector('[data-testid=pin]') as HTMLButtonElement).click());
    expect(pinnedKind()).toBe('tip');
  });

  it('flashes CopyButton state after copying text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<CopyButton label="Copy URL" testId="copy-btn" text={() => 'https://example.test'} />, document.body);
    const btn = document.querySelector('[data-testid=copy-btn]') as HTMLButtonElement;
    btn.click();
    const end = Date.now() + 500;
    while (Date.now() < end && btn.dataset.state !== 'done') await new Promise((r) => setTimeout(r, 15));
    expect(writeText).toHaveBeenCalledWith('https://example.test');
    expect(btn.dataset.state).toBe('done');
  });
});

describe('CopyButton and BusyButton', () => {
  const settle = () => act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

  it('one copy button for every look: icon-only looks name themselves; null fails, undefined does nothing', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    let answer: string | null | undefined = undefined;
    act(() => render(<div>
      <CopyButton look="tool" label="Copy the body" testId="tool" text={async () => answer} />
      <CopyButton look="site" label="Copy URL" testId="site" text={() => 'u'} />
    </div>, document.body));
    const tool = document.querySelector('[data-testid=tool]') as HTMLButtonElement;
    expect(tool.getAttribute('aria-label')).toBe('Copy the body');
    expect(tool.className).toBe('rab-n-tool');
    expect(tool.type).toBe('button');   // never submits a form it stands in
    tool.click();
    await settle();
    expect(tool.dataset.state).toBe('idle');   // undefined: what it was for changed meanwhile
    answer = null;
    tool.click();
    await settle();
    expect(tool.dataset.state).toBe('failed');
    expect(writeText).not.toHaveBeenCalled();
    const site = document.querySelector('[data-testid=site]') as HTMLButtonElement;
    site.click();
    await settle();
    expect(site.className).toBe('rab-n-site-action copied');
    expect(site.textContent).toBe('Copied');
  });

  it('copies nothing once the button is gone: a text that was still being made stays out of the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    let made: (text: string) => void = () => undefined;
    act(() => render(<CopyButton label="Copy the request" testId="late" text={() => new Promise<string>((r) => {
      made = r;
    })} />, document.body));
    act(() => (document.querySelector('[data-testid=late]') as HTMLButtonElement).click());
    unmountAll();
    made('the request, as the server received it');
    await settle();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('BusyButton: busy and disabled while its task runs, once at a time, then Saved or Failed', async () => {
    const tasks: { resolve: (v: 'done' | undefined) => void; reject: (e: Error) => void }[] = [];
    let calls = 0;
    function Saver() {
      const save = useBusyFlash();
      return <BusyButton class="rab-n-button" testId="save" phase={save.phase} idle="OpenAPI" busy="Exporting…"
                         onClick={() => void save.run(() => {
                           calls++;
                           return new Promise((resolve, reject) => tasks.push({ resolve, reject }));
                         })} />;
    }
    act(() => render(<Saver />, document.body));
    const btn = () => document.querySelector('[data-testid=save]') as HTMLButtonElement;
    act(() => btn().click());
    expect(btn().textContent).toBe('Exporting…');
    expect(btn().disabled).toBe(true);
    act(() => btn().click());
    expect(calls).toBe(1);
    tasks[0].resolve('done');
    await settle();
    expect(btn().textContent).toBe('Saved');
    expect(btn().dataset.state).toBe('done');
    expect(btn().className).toBe('rab-n-button copied');

    act(() => btn().click());
    tasks[1].reject(new Error('HTTP 500'));
    await settle();
    expect(btn().textContent).toBe('Failed');
    act(() => btn().click());
    tasks[2].resolve(undefined);   // its result no longer matters: back to idle, no flash
    await settle();
    expect(btn().textContent).toBe('Failed');   // the earlier flash still showing
    expect(btn().disabled).toBe(false);
  });
});

describe('unmountAll', () => {
  it('runs the effect cleanups of what it unmounts before it returns', async () => {
    let removed = false;
    function Listens() {
      useEffect(() => () => {
        removed = true;
      }, []);
      return <span>x</span>;
    }
    render(<Listens />, document.body);
    await new Promise((r) => setTimeout(r, 150));
    unmountAll();
    expect(removed).toBe(true);
  });
});
