// @vitest-environment jsdom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearDetails } from '../../core/details';
import { InlineMethodSource } from './InlineMethodSource';
import { unmountAll } from '../testing';

afterEach(() => {
  unmountAll();
  clearDetails();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const waitFor = async (selector: string, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !document.querySelector(selector)) await new Promise((r) => setTimeout(r, 15));
  return document.querySelector(selector) as HTMLElement | null;
};

describe('ui/java/InlineMethodSource', () => {
  it('shows what the server says about a method that is not decompiled: its hint and the methods the class declares', async () => {
    const hint = 'Class com.example.DemoResource declares no method getIssue; suggestions lists the methods it declares.';
    const fetchMock = vi.fn(async (_url: string) => new Response(
      JSON.stringify({ error: 'method-not-found', hint, suggestions: ['DemoResource', 'get', 'put'] }), { status: 404 },
    ));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <InlineMethodSource baseUrl="/jira" opKey="jira:api2|GET|issue/{id}" className="com.example.DemoResource"
                          decompiler="vineflower" onDecompiler={() => undefined} pretty={false} />,
      document.body,
    );
    (document.querySelector('[data-testid=load-source]') as HTMLButtonElement).click();

    const error = (await waitFor('[data-testid=java-source] [role=alert]'))!;
    expect(error.textContent).toContain('The server could not decompile it (method-not-found).');
    expect(error.querySelector('[data-testid=source-error-hint]')?.textContent).toBe(hint);
    const list = error.querySelector('[data-testid=source-error-suggestions]') as HTMLElement;
    expect(list.getAttribute('aria-label')).toBe('Methods the class declares');
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['DemoResource', 'get', 'put']);
    // no other decompiler was named: no sentence about one
    expect(error.querySelector('[data-testid=source-error-fallback]')).toBeNull();

    // Try again asks once more, and the answer's advice replaces the old one
    fetchMock.mockImplementation(async () => new Response(
      JSON.stringify({ error: 'decompile-empty', hint: 'The class was read, but the decompiler produced no source. Try decompiler=cfr.', decompilerFallback: 'cfr' }),
      { status: 500 },
    ));
    (error.querySelector('button') as HTMLButtonElement).click();
    const fallback = (await waitFor('[data-testid=source-error-fallback]'))!;
    expect(fallback.textContent).toBe('Try the other decompiler: choose CFR in the Vineflower / CFR switch above.');
    expect(document.querySelector('[data-testid=source-error-suggestions]')).toBeNull();
    expect(document.querySelector('[data-testid=java-source] [data-testid=decompiler-cfr]')).not.toBeNull();
  });
});
