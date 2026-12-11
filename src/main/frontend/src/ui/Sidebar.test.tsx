// @vitest-environment jsdom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { index, module, op, summary } from '../core/fixtures';
import { createMatcher } from '../core/routes';
import { buildRows } from '../core/search';
import { clearEscapeStack } from '../lib/overlay';
import { Sidebar } from './Sidebar';
import { unmountAll } from './testing';

afterEach(() => {
  unmountAll();
  clearEscapeStack();
  document.body.innerHTML = '';
});

const waitUntil = async (fn: () => boolean, ms = 600) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
  return fn();
};

const mods = [
  module('jira:api2', 'api/2', { origin: 'product', stability: 'supported' }),
  module('user:app', 'custom/1', { origin: 'user', stability: 'internal' }),
];
const ops = [
  op('jira:api2', 'GET', 'serverInfo', { access: 'AnonymousSiteAccess' }),
  op('jira:api2', 'POST', 'issue', { access: 'LicensedOnly' }),
  op('user:app', 'GET', 'ping', { access: 'UnlicensedSiteAccess' }),
];
const sm = summary(mods);
const idx = index(ops);
const rows = buildRows(sm, idx);
const matcher = createMatcher(sm, idx);

describe('ui/Sidebar filters and search', () => {
  it('filters by User apps, Anon, HTTP method select, and resets the quick filters but not Supported only', async () => {
    const onSelect = vi.fn();
    let supported = false;
    const setSupported = (v: boolean) => {
      supported = v;
      mount();
    };
    let query = '';
    const setQuery = (q: string) => {
      query = q;
      mount();
    };
    const mount = () => {
      render(
        <div class="rab-n" style={{ height: '500px', display: 'flex' }}>
          <Sidebar
            summary={sm}
            rows={rows}
            matcher={matcher}
            onSelect={onSelect}
            query={query}
            onQuery={setQuery}
            supportedOnly={supported}
            onSupportedOnly={setSupported}
            collapsed={new Set()}
            onCollapsed={() => undefined}
          />
        </div>,
        document.body,
      );
    };
    mount();

    const opPaths = () => [...document.querySelectorAll('[data-testid=op]')].map((el) => el.getAttribute('data-path'));
    expect(opPaths()).toHaveLength(3);

    // Toggle User apps chip
    (document.querySelector('[data-testid=filter-user-apps]') as HTMLButtonElement).click();
    expect(await waitUntil(() => opPaths().length === 1 && opPaths()[0] === 'custom/1/ping')).toBe(true);

    // Combine with Supported only -> zero hits + Reset filters button
    (document.querySelector('[data-testid=supported-only]') as HTMLButtonElement).click();
    expect(await waitUntil(() => !!document.querySelector('[data-testid=reset-filters]'))).toBe(true);
    (document.querySelector('[data-testid=reset-filters]') as HTMLButtonElement).click();
    // The quick filter is gone; the saved Supported only preference stays on
    expect(await waitUntil(() => opPaths().length === 2 && opPaths().every((path) => path?.startsWith('api/2/')))).toBe(true);
    expect(supported).toBe(true);
    expect(document.querySelector('[data-testid=filter-user-apps]')?.getAttribute('aria-pressed')).toBe('false');

    // Supported only alone leaves nothing to reset
    (document.querySelector('[data-testid=supported-only]') as HTMLButtonElement).click();
    expect(await waitUntil(() => opPaths().length === 3)).toBe(true);
    expect(supported).toBe(false);

    // Filter Anon chip
    (document.querySelector('[data-testid=filter-anonymous]') as HTMLButtonElement).click();
    expect(await waitUntil(() => opPaths().length === 2)).toBe(true);
    (document.querySelector('[data-testid=filter-anonymous]') as HTMLButtonElement).click();
    expect(await waitUntil(() => opPaths().length === 3)).toBe(true);

    // Method select POST
    const methodSel = document.querySelector('[data-testid=filter-method]') as HTMLSelectElement;
    methodSel.value = 'POST';
    methodSel.dispatchEvent(new Event('change', { bubbles: true }));
    expect(await waitUntil(() => opPaths().length === 1 && opPaths()[0] === 'api/2/issue')).toBe(true);
  });
});
