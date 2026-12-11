// @vitest-environment jsdom
import { render } from 'preact';
import { useRef } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEscapeStack } from '../../lib/overlay';
import { RichTip, usePin } from '../bits';
import { unmountAll } from '../testing';
import { UiTipLayer } from '../UiTipLayer';
import { ClassHoverCard, isClassCardShown } from './ClassHoverCard';

/** A dialog with its own Pin button, like the site dialog. */
function PinnableDialog() {
  const box = useRef<HTMLDivElement>(null);
  const [, setPin] = usePin(() => true, box, undefined, undefined, 'dialog');
  return <div ref={box}><button type="button" data-testid="dialog-pin" onClick={() => setPin(true)}>Pin dialog</button></div>;
}

function Page() {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div class="rab-n" ref={root}>
      <span data-class-ref="com.example.Foo" data-testid="ref">Foo</span>
      <button type="button" data-tip="Saves it" data-testid="btn">Save</button>
      <RichTip testId="pin" tip={<span>Pinned tip</span>}><span class="t">Badge</span></RichTip>
      <PinnableDialog />
      <ClassHoverCard baseUrl="/jira" enabled rootRef={root} onOpenClass={() => undefined} />
      <UiTipLayer rootRef={root} />
    </div>
  );
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const over = (el: Element) => act(() => {
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
});
const wait = (ms: number) => act(() => {
  vi.advanceTimersByTime(ms);
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
});

afterEach(() => {
  vi.restoreAllMocks();
  unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  clearEscapeStack();
  document.body.innerHTML = '';
});

describe('ui/java/ClassHoverCard', () => {
  it('neither searches the page nor measures a class name while the pointer passes over it', () => {
    act(() => render(<Page />, document.body));
    const ref = byTestId('ref');
    const searches = [
      vi.spyOn(Element.prototype, 'querySelector'),
      vi.spyOn(Element.prototype, 'querySelectorAll'),
      vi.spyOn(Document.prototype, 'querySelector'),
      vi.spyOn(Document.prototype, 'querySelectorAll'),
    ];
    const measure = vi.spyOn(Element.prototype, 'getBoundingClientRect');

    over(ref);
    wait(100);
    for (const s of searches) expect(s).not.toHaveBeenCalled();
    expect(measure).not.toHaveBeenCalled();
    expect(isClassCardShown()).toBe(false);

    wait(200);
    expect(measure).toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(byTestId('class-hover-card')).not.toBeNull();
    expect(isClassCardShown()).toBe(true);

    over(byTestId('btn'));
    expect(byTestId('class-hover-card')).toBeNull();
    expect(isClassCardShown()).toBe(false);
  });

  it('keeps the class card and the button tips away while a tip is pinned', () => {
    act(() => render(<Page />, document.body));
    act(() => (document.querySelector('.rab-n-tip-target') as HTMLElement).click());
    expect(document.querySelector('.rab-n-tip-wrap.pinned')).not.toBeNull();

    over(byTestId('ref'));
    wait(400);
    expect(byTestId('class-hover-card')).toBeNull();
    over(byTestId('btn'));
    wait(400);
    expect(byTestId('ui-tip')).toBeNull();

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('.rab-n-tip-wrap.pinned')).toBeNull();
    over(byTestId('ref'));
    over(byTestId('btn'));
    wait(400);
    expect(byTestId('ui-tip')?.textContent).toContain('Saves it');
    over(byTestId('ref'));
    wait(400);
    expect(byTestId('class-hover-card')).not.toBeNull();
  });

  it('shows class cards but no button tips while a dialog is pinned', () => {
    act(() => render(<Page />, document.body));
    act(() => byTestId('dialog-pin').click());

    over(byTestId('ref'));
    wait(400);
    expect(byTestId('class-hover-card')).not.toBeNull();
    over(byTestId('btn'));
    wait(400);
    expect(byTestId('class-hover-card')).toBeNull();
    expect(byTestId('ui-tip')).toBeNull();
  });
});
