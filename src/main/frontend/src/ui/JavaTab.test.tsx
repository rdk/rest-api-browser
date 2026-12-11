// @vitest-environment jsdom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearDetails } from '../core/details';
import { JavaTab } from './JavaTab';
import { unmountAll } from './testing';

afterEach(() => {
  unmountAll();
  clearDetails();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const waitUntil = async (fn: () => boolean, ms = 600) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
  return fn();
};

const sampleDetails = {
  format: 1,
  key: 'jira:api2:GET:serverInfo',
  method: {
    class: 'com.example.ServerInfoResource',
    name: 'getServerInfo',
    signature: 'public Response getServerInfo()',
    modifiers: 'public',
    returns: 'javax.ws.rs.core.Response',
    throws: [],
    annotations: ['@javax.ws.rs.GET'],
    deprecated: false,
    parameters: [],
  },
  locators: [],
  resourceClass: {
    name: 'com.example.ServerInfoResource',
    kind: 'class',
    modifiers: 'public',
    superclasses: ['java.lang.Object'],
    interfaces: [],
    annotations: [],
    package: 'com.example',
    packageAnnotations: [],
    codeSource: null,
    classLoader: 'BundleClassLoader',
  },
  types: [],
  bundle: { none: 'test' },
  plugin: null,
  module: { key: 'rest', path: 'api/2', basePath: '/rest/api/2', version: '2', rest: 'rest-v2' },
};

describe('ui/JavaTab Filters sub-page', () => {
  it('lazily fetches matching servlet filters when Filters is selected and opens filter class on click', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/catalog/details?')) {
        return new Response(JSON.stringify(sampleDetails), { status: 200 });
      }
      if (url.includes('/code/filters?')) {
        return new Response(JSON.stringify({
          format: 1,
          url: '/rest/api/2/serverInfo',
          includeRest: false,
          totalFilters: 2,
          count: 1,
          totalMatches: 1,
          truncated: false,
          filters: [
            {
              completeKey: 'com.example.app:auth-filter',
              key: 'auth-filter',
              name: 'Auth Filter',
              className: 'com.example.AuthServletFilter',
              location: 'before-login',
              weight: 100,
              paths: ['/rest/*'],
              dispatchers: ['REQUEST'],
              isRestModule: false,
              plugin: { key: 'com.example.app', name: 'Example App' },
              bundleId: 42,
            },
          ],
        }), { status: 200 });
      }
      if (url.includes('/catalog/details/source')) {
        return new Response(JSON.stringify({ format: 1, class: 'com.example.ServerInfoResource', decompiler: 'Vineflower', source: 'class ServerInfoResource {}' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onOpenClass = vi.fn();

    render(
      <div class="rab-n">
        <JavaTab
          baseUrl="/jira"
          opKey="jira:api2:GET:serverInfo"
          requestPath="/rest/api/2/serverInfo"
          decompiler="vineflower"
          onDecompiler={() => undefined}
          onOpenClass={onOpenClass}
        />
      </div>,
      document.body,
    );

    expect(await waitUntil(() => !!document.querySelector('[data-testid=java-nav-filters]'))).toBe(true);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/code/filters'))).toBe(false);

    (document.querySelector('[data-testid=java-nav-filters]') as HTMLButtonElement).click();
    expect(await waitUntil(() => !!document.querySelector('[data-testid=java-filters] table'))).toBe(true);

    const filterCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/code/filters'));
    expect(String(filterCall?.[0])).toContain('url=%2Frest%2Fapi%2F2%2FserverInfo');
    expect(document.querySelector('[data-testid=java-filters]')?.textContent).toContain('before-login');
    expect(document.querySelector('[data-testid=java-filters]')?.textContent).toContain('AuthServletFilter');

    const classBtn = document.querySelector('[data-testid=java-filters] [data-class-ref="com.example.AuthServletFilter"]') as HTMLButtonElement;
    expect(classBtn).toBeTruthy();
    classBtn.click();
    expect(onOpenClass).toHaveBeenCalledWith(expect.objectContaining({
      target: 'com.example.AuthServletFilter',
      fromBundle: 42,
    }));
  });
});
