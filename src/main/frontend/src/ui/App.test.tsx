// @vitest-environment jsdom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { index, module, op, summary } from '../testfixtures';
import { clearEscapeStack } from '../lib/overlay';
import { App } from './App';
import { unmountAll } from './testing';

afterEach(() => {
  unmountAll();
  clearEscapeStack();
  document.body.innerHTML = '';
  history.replaceState(null, '', '/');
  localStorage.clear();
});

const waitUntil = async (fn: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !fn()) await act(() => new Promise<void>((r) => setTimeout(r, 15)));
  return fn();
};

/** The page on a catalog of these operations, once its list shows. */
async function openApp(ops: ReturnType<typeof op>[]) {
  const mods = [module('jira:api2', 'api/2')];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/rest/restbrowser/1/catalog')) return json(summary(mods));
    if (url.includes('/rest/restbrowser/1/catalog/index/')) return json(index(ops));
    return new Response('{}', { status: 404 });
  }));
  history.replaceState(null, '', '/plugins/servlet/rest-api-browser');
  act(() => render(<App baseUrl="/jira" classicUrl="" product="Jira" version="" siteUrl="" />, document.body));
  expect(await waitUntil(() => document.querySelectorAll('[data-testid=op]').length === ops.length)).toBe(true);
}

describe('ui/App', () => {
  it('fills the form from a URL pasted into the search, and keeps the credentials it carried out of the address bar', async () => {
    const thing = op('jira:api2', 'GET', 'thing/{token}/x', {
      params: [
        { name: 'token', in: 'path', type: 'string', required: true },
        { name: 'password', in: 'query', type: 'string', required: false },
        { name: 'expand', in: 'query', type: 'string', required: false },
      ],
    });
    await openApp([thing, op('jira:api2', 'GET', 'serverInfo')]);

    const search = document.querySelector('[data-testid=search]') as HTMLInputElement;
    search.value = 'https://jira.example.com/jira/rest/api/2/thing/tok123/x?password=pw&expand=names';
    act(() => {
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(await waitUntil(() => document.querySelectorAll('[data-testid=op]').length === 1)).toBe(true);
    act(() => (document.querySelector('[data-testid=op]') as HTMLButtonElement).click());
    expect(await waitUntil(() => !!document.querySelector('input[name=token]'))).toBe(true);

    // the form takes every value of the match
    const value = (name: string) => (document.querySelector(`input[name=${name}]`) as HTMLInputElement).value;
    expect([value('token'), value('password'), value('expand')]).toEqual(['tok123', 'pw', 'names']);
    // the address bar and the browser's history outlive the page: the credentials are not in them
    expect(location.search).toBe('?op=' + encodeURIComponent(thing.key) + '&q.expand=names');
  });

  it('a recent request picked on the welcome page says what history left out, and is not sent with the placeholder', async () => {
    const change = op('jira:api2', 'POST', 'user/password', { consumes: ['application/json'] });
    // an entry as an earlier version stored it: the flag, and the placeholder in the body
    localStorage.setItem('rab-next:/jira:history', JSON.stringify([{
      id: 'h1', opKey: change.key, at: Date.now() - 60_000, method: 'POST', url: '/jira/rest/api/2/user/password', status: 204, redacted: true,
      values: { path: {}, query: {}, header: {}, matrix: {}, contentType: 'application/json', body: '{"name":"fred","password":"(hidden)"}' },
    }]));
    await openApp([change]);

    act(() => (document.querySelector('[data-testid=welcome-recent] .rab-n-welcome-recent-item') as HTMLButtonElement).click());
    expect(await waitUntil(() => !!document.querySelector('[data-testid=send]'))).toBe(true);
    expect(document.querySelector('[data-testid=left-out-note]')?.textContent).toContain('body password');
    expect((document.querySelector('[data-testid=send]') as HTMLButtonElement).disabled).toBe(true);
  });
});
