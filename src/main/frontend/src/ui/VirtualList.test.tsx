// @vitest-environment jsdom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VirtualList } from './VirtualList';
import { unmountAll } from './testing';

afterEach(() => {
  unmountAll();
  document.body.innerHTML = '';
});

describe('ui/VirtualList', () => {
  it('renders only the visible window of rows plus overscan and keeps the roving tabStop row mounted', () => {
    const onFirst = vi.fn();
    render(
      <VirtualList
        count={1000}
        rowHeight={20}
        overscan={2}
        keepIndex={500}
        ariaLabel="Operations"
        onFirstChange={onFirst}
        renderRow={(i) => <span data-row={i}>Row {i}</span>}
      />,
      document.body,
    );
    const rows = document.querySelectorAll('.rab-n-vrow');
    // Default 400px height -> 21 visible + 2 overscan + 1 kept row = 24 rendered rows out of 1000
    expect(rows.length).toBeLessThan(35);
    expect(document.querySelector('[data-row="0"]')).not.toBeNull();
    expect(document.querySelector('[data-row="500"]')).not.toBeNull();
    expect(document.querySelector('[data-row="999"]')).toBeNull();
  });

  /** jsdom lays nothing out: the list's height and scroll position are given here. */
  function layout(height: number) {
    let top = 0;
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => top);
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation((v: number) => {
      top = v;
    });
    const list = () => document.querySelector('.rab-n-vlist') as HTMLDivElement;
    return {
      list,
      scrollTo: (v: number) => act(() => {
        top = v;
        list().dispatchEvent(new Event('scroll'));
      }),
      top: () => top,
    };
  }
  const shown = () => [...document.querySelectorAll('[data-row]')].map((e) => Number(e.getAttribute('data-row')));

  it('maps the scrollbar onto the rows past the browsers\' height cap: the last row stays reachable', () => {
    const view = layout(400);
    act(() => render(<VirtualList count={1_000_000} rowHeight={20} overscan={0} renderRow={(i) => <span data-row={i} />} />, document.body));
    const inner = view.list().firstElementChild as HTMLElement;
    expect(inner.style.height).toBe('8000000px');   // 20 000 000 px of rows, held to the cap
    view.scrollTo(8_000_000 - 400);
    expect(shown()).toContain(999_999);
    // the last row's bottom is the list's bottom: placed by the offset, not past the scroll height
    const last = document.querySelector('[data-row="999999"]')!.parentElement as HTMLElement;
    expect(parseFloat(last.style.top) + 20).toBeCloseTo(8_000_000, 0);
    view.scrollTo(4_000_000);
    expect(Math.min(...shown())).toBeGreaterThan(499_000);
    expect(Math.min(...shown())).toBeLessThan(501_000);
  });

  it('a new resetKey scrolls back to the top and says so', () => {
    const view = layout(200);
    const onFirst = vi.fn();
    const list = (resetKey: string) => (
      <VirtualList count={500} rowHeight={20} overscan={0} resetKey={resetKey} onFirstChange={onFirst} renderRow={(i) => <span data-row={i} />} />
    );
    act(() => render(list('a'), document.body));
    view.scrollTo(2000);
    expect(onFirst).toHaveBeenLastCalledWith(100);
    expect(shown()[0]).toBe(100);
    act(() => render(list('a'), document.body));   // the same key: stays
    expect(view.top()).toBe(2000);
    act(() => render(list('b'), document.body));
    expect(view.top()).toBe(0);
    expect(onFirst).toHaveBeenLastCalledWith(0);
    expect(shown()[0]).toBe(0);
  });

  it('with no height (hidden) it renders its first rows and does not scroll to the active one', () => {
    const view = layout(0);
    act(() => render(<VirtualList count={500} rowHeight={20} overscan={2} activeIndex={300} renderRow={(i) => <span data-row={i} />} />, document.body));
    expect(view.top()).toBe(0);
    expect(shown()).toEqual([0, 1, 2]);
  });
});
