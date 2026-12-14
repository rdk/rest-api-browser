// @vitest-environment jsdom
import { Component, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceDialogEmpty } from './SourceDialogChrome';
import { unmountAll } from '../testing';

afterEach(() => {
  unmountAll();
  document.body.innerHTML = '';
});

describe('the class search box (ClassSearchInput)', () => {
  it('lists suggestions, and a search answered after the box closed sets nothing', async () => {
    vi.useFakeTimers();
    const answers: ((r: Response) => void)[] = [];
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => answers.push(r))));
    const hits = (name: string) => new Response(JSON.stringify({ results: [{ class: name, bundleId: 1 }], count: 1 }), { status: 200 });
    const box = (value: string) => (
      <SourceDialogEmpty baseUrl="" value={value} seedSeq={1} lastUndo={undefined} onChange={() => undefined}
                         onSubmit={() => undefined} onUndo={() => undefined} />
    );

    act(() => render(box('com.ex'), document.body));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(answers).toHaveLength(1);
    await act(async () => {
      answers[0](hits('com.example.A'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.querySelector('[data-testid=quickopen-suggestion]')?.textContent).toContain('com.example.A');

    act(() => render(box('com.exa'), document.body));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(answers).toHaveLength(2);
    unmountAll();
    const setState = vi.spyOn(Component.prototype, 'setState');
    await act(async () => {
      answers[1](hits('com.example.B'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(setState).not.toHaveBeenCalled();
  });
});
