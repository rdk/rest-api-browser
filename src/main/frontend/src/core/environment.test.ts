import { describe, expect, it, vi } from 'vitest';
import {
  computeCatalogStats, detectBaseUrlMismatch, environmentOf, extractHeaderNode, fetchEnvironment, formatEnvironmentSummaryText,
  formatHeapSummary, formatUptime, resolveNodeIdentity, splitSiteUrl, stripProtocol,
  type EnvironmentInfo,
} from './environment';
import type { Summary } from './types';

function sampleSummary(overrides: Partial<Summary> = {}): Summary {
  return {
    format: 1,
    product: { name: 'Confluence', version: '10.2.20', build: '23584' },
    baseUrl: '/confluence',
    nodeId: 'c0ffee01',
    hash: 'abc123def456',
    complete: true,
    progress: { done: 4, total: 4 },
    admin: true,
    sysadmin: true,
    liveScalpel: true,
    modules: [
      { id: 'm1', path: 'api', origin: 'product', stability: 'supported', state: 'ok', opCount: 10, plugin: { key: 'p1', name: 'P1' } },
      { id: 'm2', path: 'lazy', origin: 'bundled', stability: 'internal', state: 'failed', reason: 'not-started', opCount: 0, plugin: { key: 'p2', name: 'P2' } },
      { id: 'm3', path: 'v1', origin: 'bundled', stability: 'internal', state: 'failed', reason: 'rest-v1', opCount: 0, plugin: { key: 'p3', name: 'P3' } },
      { id: 'm4', path: 'bad', origin: 'user', stability: 'app', state: 'failed', reason: 'timeout', opCount: 0, plugin: { key: 'p4', name: 'P4' } },
    ],
    ...overrides,
  };
}

function sampleEnv(overrides: Partial<EnvironmentInfo> = {}): EnvironmentInfo {
  return {
    format: 1,
    ts: 1_700_000_000_000,
    baseUrl: 'https://wiki.example.com/confluence',
    contextPath: '/confluence',
    host: 'wiki-node-01',
    pid: 4242,
    uptimeMs: 9_060_000,
    startTimeMs: 1_699_990_940_000,
    product: { name: 'Confluence', version: '10.2.20', build: '23584' },
    plugin: { version: '1.2.3-SNAPSHOT' },
    vm: { name: 'OpenJDK 64-Bit Server VM', version: '21.0.5', vendor: 'Eclipse Adoptium', specVersion: '21' },
    os: { name: 'Linux', arch: 'amd64', cpus: 8 },
    heap: { used: 1024 * 1024 * 1024, committed: 2 * 1024 * 1024 * 1024, max: 4 * 1024 * 1024 * 1024 },
    cluster: {
      clustered: true,
      name: 'wiki-dc',
      nodeId: 'c0ffee01',
      nodeName: 'wiki-1',
      uptimeMs: 756_000_000,
      nodeCount: 2,
      nodes: [
        { id: 'c0ffee01', name: 'wiki-1', address: '10.0.0.11:5801', state: 'ACTIVE', local: true },
        { id: 'c0ffee02', name: 'wiki-2', address: '10.0.0.12:5801', state: 'ACTIVE', local: false },
      ],
    },
    paths: {
      home: '/var/atlassian/local-home',
      sharedHome: '/var/atlassian/shared-home',
      install: '/opt/atlassian/confluence',
      javaHome: '/usr/lib/jvm/temurin-21',
      tempDir: '/tmp',
    },
    runtime: { pluginsEnabled: 180, pluginsTotal: 192, bundlesActive: 310, bundlesTotal: 314 },
    companions: { liveScalpel: { enabled: true, version: '0.5.0' } },
    ...overrides,
  };
}

describe('core/environment', () => {
  it('strips protocols and splits host + context path without changing display semantics', () => {
    expect(stripProtocol('https://example.test:8443/confluence///')).toBe('example.test:8443/confluence');
    expect(splitSiteUrl('https://example.test:8443/confluence/')).toEqual({
      full: 'https://example.test:8443/confluence',
      display: 'example.test:8443/confluence',
      host: 'example.test:8443',
      path: '/confluence',
    });
    expect(splitSiteUrl('http://localhost:2990/')).toEqual({
      full: 'http://localhost:2990',
      display: 'localhost:2990',
      host: 'localhost:2990',
      path: '',
    });
  });

  it('formats uptimes across sub-second, seconds, minutes, hours, days, and invalid inputs', () => {
    expect(formatUptime(-1)).toBe('—');
    expect(formatUptime(Number.NaN)).toBe('—');
    expect(formatUptime(400)).toBe('< 1s');
    expect(formatUptime(42_000)).toBe('42s');
    expect(formatUptime(14 * 60_000 + 32_000)).toBe('14m 32s');
    expect(formatUptime(3 * 3_600_000 + 18 * 60_000)).toBe('3h 18m');
    expect(formatUptime(8 * 86_400_000 + 18 * 3_600_000)).toBe('8d 18h');
  });

  it('computes heap summary, committed fallback, and warning/critical tones', () => {
    expect(formatHeapSummary(undefined)).toBeNull();
    expect(formatHeapSummary({ used: -1, committed: 100, max: 100 })).toBeNull();

    const ok = formatHeapSummary({ used: 512 * 1048576, committed: 1024 * 1048576, max: 2048 * 1048576 });
    expect(ok).toEqual({ usedText: '512 MB', totalText: '2.0 GB', pct: 25, tone: 'ok', hasMax: true });

    const warn = formatHeapSummary({ used: 800, committed: 900, max: 1000 });
    expect(warn?.tone).toBe('warn');
    expect(warn?.pct).toBe(80);

    const crit = formatHeapSummary({ used: 950, committed: 1000, max: 1000 });
    expect(crit?.tone).toBe('crit');
    expect(crit?.pct).toBe(95);

    // When -Xmx is unset (max <= 0), fall back to committed and avoid false critical alarms
    const noMax = formatHeapSummary({ used: 95 * 1048576, committed: 100 * 1048576, max: -1 });
    expect(noMax).toEqual({ usedText: '95 MB', totalText: '100 MB', pct: 95, tone: 'ok', hasMax: false });
  });

  it('aggregates catalog module health and stability breakdown accurately', () => {
    const stats = computeCatalogStats(sampleSummary(), 42);
    expect(stats).toEqual({
      operations: 42,
      modules: 4,
      ok: 1,
      waiting: 1,
      failed: 1,
      pending: 0,
      excluded: 1,
      supported: 1,
      internal: 2,
      app: 1,
    });
  });

  it('resolves cluster node identity and HTTP response node headers cleanly', () => {
    const hdrs = new Headers({
      'X-Confluence-Cluster-Node': 'c0ffee02',
      'X-Confluence-Cluster-Node-Name': 'wiki-2',
    });
    expect(extractHeaderNode(hdrs)).toEqual({ nodeId: 'c0ffee02', nodeName: 'wiki-2' });

    expect(resolveNodeIdentity('sum-1', null, { nodeId: 'hdr-1', nodeName: 'node-hdr' })).toEqual({
      nodeId: 'sum-1',
      nodeName: 'node-hdr',
      label: 'node-hdr (sum-1)',
    });

    expect(resolveNodeIdentity('sum-1', sampleEnv(), null)).toEqual({
      nodeId: 'c0ffee01',
      nodeName: 'wiki-1',
      label: 'wiki-1 (c0ffee01)',
    });
  });

  it('fetches environment safely and returns null on auth redirects, 403s, or network failures', async () => {
    const env = sampleEnv();
    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(env), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-ANODEID': 'jira-node-1',
        },
      }),
    );
    const res = await fetchEnvironment('/jira/', okFetch);
    expect(okFetch).toHaveBeenCalledWith('/jira/rest/restbrowser/1/environment', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    expect(res?.env.host).toBe('wiki-node-01');
    expect(res?.env).toEqual(env);   // a full answer comes through as it is
    expect(res?.headerNode.nodeId).toBe('jira-node-1');

    const forbiddenFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 403 }));
    expect(await fetchEnvironment('/jira', forbiddenFetch)).toBeNull();

    const loginHtmlFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('<html>Login</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );
    expect(await fetchEnvironment('/jira', loginHtmlFetch)).toBeNull();

    const netErrFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline'));
    expect(await fetchEnvironment('/jira', netErrFetch)).toBeNull();
  });

  it('fills what an answer leaves out, so the dialog and the summary never read a missing part', () => {
    expect(environmentOf({ format: 2 })).toBeNull();
    expect(environmentOf(null)).toBeNull();
    const env = environmentOf({ format: 1, host: 'h', vm: null, cluster: { clustered: true, nodes: [null, { id: 'n1' }] }, heap: { used: 'x' } })!;
    expect(env.vm).toEqual({ name: '', version: '', vendor: '', specVersion: '' });
    expect(env.os.cpus).toBe(0);
    expect(env.pid).toBe(-1);
    expect(env.cluster.nodes.map((n) => n.id)).toEqual(['', 'n1']);
    expect(formatHeapSummary(env.heap)).toBeNull();
    // the summary reads env.vm, env.os and env.runtime without a check: with them missing it threw
    const text = formatEnvironmentSummaryText({ siteUrl: '', productLabel: 'Jira', version: '1', summary: null, operationsCount: 0, env });
    expect(text).toContain('Process: host h');
    expect(text).toContain('Cluster: Data Center');
  });

  it('formats plain-text environment summary for sysadmin and non-sysadmin users', () => {
    const sysText = formatEnvironmentSummaryText({
      siteUrl: 'https://wiki.example.com/confluence',
      productLabel: 'Confluence 10.2.20',
      version: '1.2.3-SNAPSHOT',
      summary: sampleSummary(),
      operationsCount: 2546,
      env: sampleEnv(),
      user: 'admin',
    });
    expect(sysText).toContain('Instance URL: https://wiki.example.com/confluence');
    expect(sysText).toContain('Cluster: Data Center (2 nodes, wiki-dc)');
    expect(sysText).toContain('Node: wiki-1 (c0ffee01)');
    expect(sysText).toContain('JVM Heap: 1.0 GB / 4.0 GB (25%)');
    expect(sysText).toContain('Local home: /var/atlassian/local-home');
    expect(sysText).toContain('Shared home: /var/atlassian/shared-home');
    expect(sysText).toContain('Session: admin (System admin)');

    const userText = formatEnvironmentSummaryText({
      siteUrl: 'https://wiki.example.com/confluence',
      productLabel: 'Confluence 10.2.20',
      version: '1.2.3-SNAPSHOT',
      summary: sampleSummary({ admin: false, sysadmin: false, nodeId: undefined }),
      operationsCount: 2546,
      env: null,
      user: 'alice',
    });
    expect(userText).toContain(`Catalog: ${(2546).toLocaleString()} ops in 4 modules`);
    expect(userText).toContain('Session: alice (Licensed user)');
    expect(userText).not.toContain('Local home:');
  });

  it('detects canonical vs browser origin mismatch while normalizing default ports and relative URLs', () => {
    expect(detectBaseUrlMismatch('https://jira.example.com/jira', 'https://jira.example.com')).toBeNull();
    expect(detectBaseUrlMismatch('https://JIRA.EXAMPLE.COM:443/jira', 'https://jira.example.com')).toBeNull();
    expect(detectBaseUrlMismatch('/jira', 'https://jira.example.com')).toBeNull();
    expect(detectBaseUrlMismatch('https://internal.proxy:8080/jira', 'https://jira.example.com')).toEqual({
      canonicalOrigin: 'https://internal.proxy:8080',
      browserOrigin: 'https://jira.example.com',
    });
  });
});
