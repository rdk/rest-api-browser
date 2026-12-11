// @vitest-environment jsdom
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Summary } from '../core/types';
import { clearEscapeStack } from '../lib/overlay';
import { SiteTooltipDialog } from './SiteTooltipDialog';
import { unmountAll } from './testing';

const originalFetch = globalThis.fetch;

const waitUntil = async (fn: () => boolean, ms = 600) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
  return fn();
};

const flushEffects = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 20)));

function makeSummary(overrides: Partial<Summary> = {}): Summary {
  return {
    format: 1,
    product: { name: 'Confluence', version: '10.2.20', build: '23584' },
    baseUrl: '/confluence',
    nodeId: 'c0ffee01',
    hash: 'abc123def456',
    complete: true,
    progress: { done: 2, total: 2 },
    admin: true,
    sysadmin: true,
    liveScalpel: true,
    modules: [
      { id: 'm1', path: 'api', origin: 'product', stability: 'supported', state: 'ok', opCount: 20, plugin: { key: 'p1', name: 'Core' } },
      { id: 'm2', path: 'lazy', origin: 'bundled', stability: 'internal', state: 'failed', reason: 'not-started', opCount: 0, plugin: { key: 'p2', name: 'Lazy' } },
    ],
    ...overrides,
  };
}

function makeEnvPayload() {
  return {
    format: 1,
    ts: Date.now(),
    baseUrl: 'https://wiki.example.com/confluence',
    contextPath: '/confluence',
    host: 'wiki-host-1',
    pid: 9876,
    uptimeMs: 3 * 3_600_000 + 18 * 60_000,
    startTimeMs: Date.now() - 3 * 3_600_000,
    product: { name: 'Confluence', version: '10.2.20', build: '23584' },
    plugin: { version: '1.2.3-SNAPSHOT' },
    vm: { name: 'OpenJDK 64-Bit Server VM', version: '21.0.5', vendor: 'Eclipse Adoptium', specVersion: '21' },
    os: { name: 'Linux', arch: 'amd64', cpus: 8 },
    heap: { used: 1024 * 1048576, committed: 2048 * 1048576, max: 4096 * 1048576 },
    cluster: {
      clustered: true,
      name: 'wiki-cluster',
      nodeId: 'c0ffee01',
      nodeName: 'wiki-node-1',
      uptimeMs: 756_000_000,
      nodeCount: 2,
      nodes: [
        { id: 'c0ffee01', name: 'wiki-node-1', address: '10.0.0.11:5801', state: 'ACTIVE', local: true },
        { id: 'c0ffee02', name: 'wiki-node-2', address: '10.0.0.12:5801', state: 'ACTIVE', local: false },
      ],
    },
    paths: {
      home: '/var/atlassian/confluence-local',
      sharedHome: '/var/atlassian/confluence-shared',
      install: '/opt/atlassian/confluence',
      javaHome: '/usr/lib/jvm/jdk-21',
      tempDir: '/tmp',
    },
    runtime: { pluginsEnabled: 180, pluginsTotal: 192, bundlesActive: 310, bundlesTotal: 315 },
    companions: { liveScalpel: { enabled: true, version: '0.5.0' } },
  };
}

describe('ui/SiteTooltipDialog', () => {
  beforeEach(() => {
    clearEscapeStack();
  });

  afterEach(() => {
    unmountAll();
    clearEscapeStack();
    document.body.innerHTML = '';
    globalThis.fetch = originalFetch;
  });

  it('preserves exact protocol-free site pill textContent and external href while hydrating sysadmin environment info', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(makeEnvPayload()), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })));
    globalThis.fetch = fetchMock;

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(
      <div class="rab-n">
        <div class="rab-n-topbar">
          <SiteTooltipDialog
            siteUrl="https://wiki.example.com/confluence/"
            baseUrl="/confluence"
            product="Confluence"
            productLabel="Confluence 10.2.20"
            version="1.2.3-SNAPSHOT"
            summary={makeSummary()}
            operationsCount={2546}
            user="admin"
          />
        </div>
      </div>,
      document.body,
    );

    const sitePill = document.querySelector<HTMLButtonElement>('[data-testid=site]')!;
    expect(sitePill).toBeTruthy();
    expect(sitePill.tagName).toBe('BUTTON');
    expect(sitePill.getAttribute('href')).toBeNull();
    expect(sitePill.textContent).toBe('wiki.example.com/confluence');
    expect(sitePill.hasAttribute('title')).toBe(false);
    expect(sitePill.hasAttribute('data-tip')).toBe(false);

    expect(await waitUntil(() => !!document.querySelector('[data-testid=site-dialog-cluster]'))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const dialog = document.querySelector<HTMLElement>('[data-testid=site-dialog]')!;
    const dialogUrlLink = dialog.querySelector<HTMLAnchorElement>('[data-testid=site-dialog-url]')!;
    expect(dialogUrlLink).toBeTruthy();
    expect(dialogUrlLink.tagName).toBe('A');
    expect(dialogUrlLink.getAttribute('href')).toBe('https://wiki.example.com/confluence/');
    expect(dialogUrlLink.target).toBe('_blank');
    expect(dialog.textContent).toContain('Cluster · 2 nodes');
    expect(dialog.textContent).toContain('wiki-node-1');
    expect(dialog.textContent).toContain('wiki-node-2');
    expect(dialog.textContent).toContain('3h 18m');
    expect(dialog.textContent).toContain('1.0 GB / 4.0 GB');
    expect(dialog.textContent).toContain(`${(2546).toLocaleString()} ops`);
    expect(dialog.querySelector('[data-testid=site-dialog-paths]')?.textContent).toContain('/var/atlassian/confluence-shared');

    const scalpelLink = dialog.querySelector<HTMLAnchorElement>('[data-testid=site-dialog-scalpel]')!;
    expect(scalpelLink.getAttribute('href')).toBe('/confluence/plugins/servlet/live-scalpel');
    expect(scalpelLink.textContent).toContain('v0.5.0');
    const adminLink = dialog.querySelector<HTMLAnchorElement>('[data-testid=site-dialog-admin]')!;
    expect(adminLink.getAttribute('href')).toBe('/confluence/plugins/servlet/rest-api-browser/admin');

    // Clicking URL badge itself pins and unpins; Pin button also works and Escape releases
    const pinBtn = dialog.querySelector<HTMLButtonElement>('[data-testid=site-dialog-pin]')!;
    const wrap = document.querySelector<HTMLElement>('.rab-n-site-wrap')!;
    sitePill.click();
    expect(await waitUntil(() => wrap.classList.contains('pinned'))).toBe(true);
    await flushEffects();
    expect(pinBtn.getAttribute('aria-pressed')).toBe('true');
    expect(sitePill.getAttribute('aria-pressed')).toBe('true');

    pinBtn.click();
    expect(await waitUntil(() => !wrap.classList.contains('pinned'))).toBe(true);
    pinBtn.click();
    expect(await waitUntil(() => wrap.classList.contains('pinned'))).toBe(true);

    const copyUrlBtn = dialog.querySelector<HTMLButtonElement>('[data-testid=site-dialog-copy-url]')!;
    copyUrlBtn.click();
    expect(await waitUntil(() => copyUrlBtn.dataset.state === 'done')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('https://wiki.example.com/confluence');

    const copySumBtn = dialog.querySelector<HTMLButtonElement>('[data-testid=site-dialog-copy-summary]')!;
    copySumBtn.click();
    expect(await waitUntil(() => copySumBtn.dataset.state === 'done')).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('Cluster: Data Center (2 nodes, wiki-cluster)'));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(await waitUntil(() => !wrap.classList.contains('pinned'))).toBe(true);
  });

  it('never fetches /environment for non-sysadmin users and still renders catalog and session details', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    globalThis.fetch = fetchMock;

    render(
      <div class="rab-n">
        <div class="rab-n-topbar">
          <SiteTooltipDialog
            siteUrl="https://jira.example.com/jira"
            baseUrl="/jira"
            product="Jira"
            productLabel="Jira 11.3.13"
            version="1.2.3-SNAPSHOT"
            summary={makeSummary({ admin: false, sysadmin: false, liveScalpel: false, nodeId: 'node-a' })}
            operationsCount={512}
            user="alice"
          />
        </div>
      </div>,
      document.body,
    );

    await flushEffects();
    expect(fetchMock).not.toHaveBeenCalled();

    const dialog = document.querySelector<HTMLElement>('[data-testid=site-dialog]')!;
    expect(dialog.textContent).toContain('Jira 11.3.13');
    expect(dialog.textContent).toContain('512 ops');
    expect(dialog.textContent).toContain('alice');
    expect(dialog.textContent).toContain('Licensed user');
    expect(dialog.querySelector('[data-testid=site-dialog-cluster]')).toBeNull();
    expect(dialog.querySelector('[data-testid=site-dialog-paths]')).toBeNull();
    expect(dialog.querySelector('[data-testid=site-dialog-scalpel]')).toBeNull();
    expect(dialog.querySelector('[data-testid=site-dialog-admin]')).toBeNull();
  });

  it('shows Base URL mismatch warning only when configured origin diverges from browser location.origin', () => {
    globalThis.fetch = vi.fn<typeof fetch>();

    // Same origin as browser location.origin -> no mismatch tag
    render(
      <div class="rab-n">
        <div class="rab-n-topbar">
          <SiteTooltipDialog
            siteUrl={`${location.origin}/jira`}
            baseUrl="/jira"
            product="Jira"
            productLabel="Jira 11.3.13"
            version="1.2.3-SNAPSHOT"
            summary={makeSummary({ sysadmin: false })}
            operationsCount={10}
          />
        </div>
      </div>,
      document.body,
    );
    expect(document.querySelector('[data-testid=site-dialog-url-mismatch]')).toBeNull();

    // Divergent canonical base URL origin -> mismatch tag shown inside dialog header
    render(
      <div class="rab-n">
        <div class="rab-n-topbar">
          <SiteTooltipDialog
            siteUrl="https://proxy-mismatch.example/jira"
            baseUrl="/jira"
            product="Jira"
            productLabel="Jira 11.3.13"
            version="1.2.3-SNAPSHOT"
            summary={makeSummary({ sysadmin: false })}
            operationsCount={10}
          />
        </div>
      </div>,
      document.body,
    );
    const badge = document.querySelector('[data-testid=site-dialog-url-mismatch]');
    expect(badge?.textContent).toBe('Base URL mismatch');
    expect(document.querySelector('.rab-n-site-pop-body [data-testid=site-dialog-url-mismatch]')).toBeNull();
  });
});
