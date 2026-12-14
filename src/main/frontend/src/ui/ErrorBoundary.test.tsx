// @vitest-environment jsdom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';
import { unmountAll } from './testing';

afterEach(() => {
  unmountAll();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('ErrorBoundary', () => {
  it('shows what broke instead of an empty page, and renders again on Try again or another resetKey', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = true;
    function Pane({ name }: { name: string }) {
      if (broken) throw new Error('values.matrix is undefined');
      return <p data-testid="pane">{name}</p>;
    }
    const host = document.body;
    act(() => render(<ErrorBoundary what="this operation" resetKey="a"><Pane name="a" /></ErrorBoundary>, host));
    expect(host.querySelector('[data-testid=render-error]')?.textContent).toContain('values.matrix is undefined');
    expect(host.querySelector('[data-testid=pane]')).toBeNull();

    act(() => (host.querySelector('[data-testid=render-error-retry]') as HTMLButtonElement).click());
    expect(host.querySelector('[data-testid=render-error]')).not.toBeNull();   // still broken: shown again

    broken = false;
    act(() => render(<ErrorBoundary what="this operation" resetKey="b"><Pane name="b" /></ErrorBoundary>, host));
    expect(host.querySelector('[data-testid=pane]')?.textContent).toBe('b');
    expect(host.querySelector('[data-testid=render-error]')).toBeNull();
  });
});
