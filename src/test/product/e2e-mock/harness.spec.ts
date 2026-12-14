import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const REPO_ROOT = path.resolve(__dirname, '../../../..');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

let server: http.Server;
let baseOrigin = '';

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const cleanRel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
    if (cleanRel === 'favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const resolved = path.resolve(REPO_ROOT, cleanRel);
    if (resolved !== REPO_ROOT && !resolved.startsWith(REPO_ROOT + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    fs.stat(resolved, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404).end('Not found');
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      const headers: Record<string, string> = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
      // Confluence 11's policy without its nonce: an inline script or eval in the new UI fails here, as there. The
      // browser logs the block as a console error, which trackPageErrors collects.
      if (ext === '.html') headers['Content-Security-Policy'] = "script-src 'self' 'wasm-unsafe-eval'; frame-ancestors 'self'";
      res.writeHead(200, headers);
      fs.createReadStream(resolved).pipe(res);
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      baseOrigin = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

function harnessUrl(query = ''): string {
  return `${baseOrigin}/src/test/harness/index.html${query ? `?${query}` : ''}`;
}

function trackPageErrors(page: Page, includeConsole = true): string[] {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  if (includeConsole) {
    page.on('console', (m) => {
      if (m.type() === 'error') errs.push(m.text());
    });
  }
  return errs;
}

test.describe('Offline mock harness UI & code intelligence', () => {
  test('renders node badge, Trace in Scalpel, live GET with Wrap + View full, OpenAPI export, and Generate example', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto(harnessUrl());

    await expect(page.getByTestId('search')).toBeVisible();
    await expect(page.getByTestId('node-id')).toHaveText('MOCK-NODE-1');

    // Titlebar URL badge is a non-link button; hovering opens enlarged Instance, Node & Cluster tooltip dialog with link inside and no scrollbar
    const sitePill = page.getByTestId('site');
    await expect(sitePill).toHaveText('127.0.0.1');
    expect(await sitePill.evaluate((el) => ({ tag: el.tagName, href: el.getAttribute('href') }))).toEqual({
      tag: 'BUTTON',
      href: null,
    });
    await sitePill.hover();
    const siteDialog = page.getByTestId('site-dialog');
    await expect(siteDialog).toBeVisible();
    const dialogUrlLink = page.getByTestId('site-dialog-url');
    await expect(dialogUrlLink).toHaveAttribute('href', 'http://127.0.0.1');
    await expect(dialogUrlLink).toHaveAttribute('target', '_blank');
    await expect(siteDialog).toContainText('Jira 11.3.13');
    await expect(siteDialog).toContainText('Cluster · 2 nodes');
    await expect(page.getByTestId('site-dialog-cluster')).toContainText('MOCK-NODE-1');
    await expect(page.getByTestId('site-dialog-cluster')).toContainText('MOCK-NODE-2');
    await expect(page.getByTestId('site-dialog-heap')).toContainText('512 MB / 2.0 GB');
    await expect(page.getByTestId('site-dialog-paths')).toContainText('/var/atlassian/mock-shared');
    await expect(page.getByTestId('site-dialog-scalpel')).toContainText('v0.5.0');
    const hasScroll = await page.locator('.rab-n-site-pop-body').evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(hasScroll).toBe(false);

    await sitePill.click();
    await page.mouse.move(10, 10);
    await expect(siteDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(siteDialog).toBeHidden();

    // Open GET serverInfo
    await page.locator('[data-testid="op"][data-path="api/2/serverInfo"]').click();
    await expect(page.getByTestId('operation-path')).toHaveText('api/2/serverInfo');
    const scalpelLink = page.getByTestId('trace-in-scalpel');
    await expect(scalpelLink).toHaveAttribute('href', '/ctx/plugins/servlet/live-scalpel?path=%2Frest%2Fapi%2F2%2FserverInfo&method=GET#traces');
    await expect(scalpelLink).toHaveCSS('text-decoration-line', 'none');

    // Send live mock GET
    await page.getByTestId('send').click();
    await expect(page.getByTestId('response-status')).toHaveText('200 OK');

    // Wrap toggle and View full long-line dialog
    const wrapBtn = page.getByTestId('toggle-wrap');
    await wrapBtn.click();
    await expect(page.getByTestId('pretty-wrapped')).toBeVisible();
    await expect(wrapBtn).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('view-full-line').first().click();
    await expect(page.getByTestId('full-value-dialog')).toBeVisible();
    await expect(page.getByTestId('full-value-textarea')).toHaveValue(/L{100}/);
    await page.getByTestId('full-value-close').click();
    await expect(page.getByTestId('full-value-dialog')).toHaveCount(0);

    // The response's other tabs: Stats, Raw, Request, Log (a system administrator's tagged request), Export
    const responseTab = (name: string) => page.locator('.rab-n-tabbar-response [role="tab"]', { hasText: new RegExp(`^${name}$`) });
    await expect(page.locator('.rab-n-tabbar-response [role="tab"]')).toHaveText(['Stats', 'Reply', 'Raw', 'Request', 'Log', 'Export']);
    await responseTab('Stats').click();
    await expect(page.getByTestId('stats-status')).toContainText('200 OK');
    await expect(page.getByTestId('response-headers')).toBeVisible();
    await responseTab('Raw').click();
    await expect(page.getByTestId('raw-facts')).toContainText('characters');
    await responseTab('Request').click();
    await expect(page.getByTestId('request-line')).toContainText('/ctx/rest/api/2/serverInfo');
    await expect(page.getByTestId('browser-headers')).toContainText('X-Mock-Harness');
    await responseTab('Log').click();
    await expect(page.locator('.rab-n-log-entry')).toHaveCount(2);
    await expect(page.getByTestId('log-status')).toContainText('2 entries from atlassian-jira.log');
    // Entries off screen are skipped by the browser's rendering
    expect(await page.locator('.rab-n-log-entry').first().evaluate((el) => getComputedStyle(el).contentVisibility)).toBe('auto');
    // Hovering a frame shows the class card with what the instance knows of the class; moving off hides it
    const frame = page.locator('.rab-n-log-entry [data-log-link]', { hasText: 'ServerInfoResource.java:42' });
    const card = page.getByTestId('class-hover-card');
    await frame.hover();
    await expect(card.locator('.rab-n-class-tip-fqcn')).toHaveText('com.example.ServerInfoResource');
    await expect(card.locator('.rab-n-class-kind')).toBeVisible();
    await page.getByTestId('log-status').hover();
    await expect(card).toHaveCount(0);
    // The Java in the log opens in the decompiler window: a frame at its line, a shortened logger name once found
    const sourceTab = (label: string) => page.getByTestId('source-dialog').getByRole('tab', { name: label, exact: true });
    await frame.click();
    await expect(sourceTab('ServerInfoResource')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('source-dialog-pos')).toContainText('orig :42');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('source-dialog')).toHaveCount(0);
    await page.locator('.rab-n-log-entry [data-log-find="c.e.ServerInfoService"]').click();
    await expect(sourceTab('ServerInfoService')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('source-dialog')).toHaveCount(0);
    await responseTab('Export').click();
    await expect(page.getByTestId('export-preview')).toContainText('GET /ctx/rest/api/2/serverInfo');
    await page.getByTestId('export-format-har').check();
    await expect(page.getByTestId('export-preview')).toContainText('"version": "1.2"');
    const [harDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-download').click()]);
    expect(harDl.suggestedFilename()).toBe('exchange.har');
    await responseTab('Reply').click();

    // Export module OpenAPI 3.1 JSON
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-module-openapi').click(),
    ]);
    expect(dl.suggestedFilename()).toMatch(/^openapi-.*\.json$/);

    // Switch to POST issue and test Generate example DTO synthesis
    await page.locator('[data-testid="op"][data-method="POST"][data-path="api/2/issue"]').click();
    await page.locator('.rab-n-request [role="tab"]', { hasText: 'Body' }).click();
    await page.getByTestId('generate-example').click();
    await expect(page.getByTestId('body')).toHaveValue(/"Mock issue summary"/);
    await expect(page.getByTestId('json-check')).toContainText('Valid JSON');

    expect(errors).toEqual([]);
  });

  test('auto-opens SourceDialog via ?class=...&method=...&line=... deep-link and exercises code-intel panels, CFR, tabs, ZIP, Escape', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto(harnessUrl('class=com.example.ServerInfoResource&method=getServerInfo&line=18&fromBundle=42'));

    const dialog = page.getByTestId('source-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('dialog-source-code')).toContainText('class ServerInfoResource');

    // Implementations panel
    await page.getByTestId('source-panel-implementations').click();
    await expect(page.getByTestId('implementations-panel')).toContainText('DefaultServerInfoService');

    // Callers panel
    await page.getByTestId('source-panel-callers').click();
    await expect(page.getByTestId('callers-panel')).toContainText('HealthCheckServlet');

    // Grep panel
    await page.getByTestId('source-panel-grep').click();
    await page.getByTestId('grep-query-input').fill('serverInfo');
    await page.getByTestId('grep-submit').click();
    await expect(page.getByTestId('grep-panel')).toContainText('ServerInfoResource');

    // Bundle resources + preview + Escape back to code
    await page.getByTestId('source-panel-resources').click();
    await page.getByTestId('bundle-resource-item').first().click();
    await expect(page.getByTestId('bundle-resource-preview')).toContainText('<atlassian-plugin');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('bundle-resource-preview')).toHaveCount(0);
    await expect(page.getByTestId('dialog-source-code')).toBeVisible();

    // Switch decompiler to CFR
    await page.getByTestId('decompiler-cfr').click();
    await expect(page.getByTestId('decompiler-cfr')).toHaveAttribute('aria-pressed', 'true');

    // Open a 2nd tab via quick-open
    await page.getByTestId('source-dialog-add').click();
    await page.locator('[data-testid="source-dialog-quickopen"] input').fill('com.example.ServerInfoService:3');
    await page.locator('[data-testid="source-dialog-quickopen"] button[type="submit"]').click();
    await expect(page.getByTestId('dialog-source-code')).toContainText('interface ServerInfoService');

    // Download all open tabs as ZIP
    const [zipDl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('source-dialog-download-zip').click(),
    ]);
    expect(zipDl.suggestedFilename()).toMatch(/\.zip$/);

    // Escape minimizes the dialog
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test('supports skins, colour modes, fullscreen inert, Supported only URL & toggle, and module fold/unfold', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto(harnessUrl('supportedOnly=1'));

    const supportedBtn = page.getByTestId('supported-only');
    await expect(supportedBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('status')).toContainText('4 of 5 operations');

    await supportedBtn.click();
    await expect(supportedBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('status')).toContainText('5 operations in 2 modules');

    const toggleModules = page.getByTestId('toggle-modules');
    await expect(toggleModules).toHaveAttribute('data-state', 'expanded');
    await toggleModules.click();
    await expect(toggleModules).toHaveAttribute('data-state', 'collapsed');
    await toggleModules.click();
    await expect(toggleModules).toHaveAttribute('data-state', 'expanded');

    // Skins + Dark mode + persistence
    await page.getByTestId('menu-button').click();
    await page.getByTestId('skin-vivid').click();
    await expect(page.locator('.rab-n')).toHaveAttribute('data-skin', 'vivid');

    await page.getByTestId('mode-dark').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-mode', 'dark');
    await page.getByTestId('mode-light').click();
    await expect(page.locator('html')).toHaveAttribute('data-color-mode', 'light');

    await page.reload();
    await expect(page.locator('.rab-n')).toHaveAttribute('data-skin', 'vivid');

    // Fullscreen inert + Escape
    await page.locator('[data-testid="op"][data-path="api/2/serverInfo"]').click();
    await page.getByTestId('max-top').click();
    await expect(page.locator('.rab-n-topbar')).toHaveAttribute('inert', '');
    await expect(page.locator('.rab-n-side')).toHaveAttribute('inert', '');
    await page.keyboard.press('Escape');
    await expect(page.locator('.rab-n-topbar')).not.toHaveAttribute('inert', '');

    // Verify browser popstate restores supportedOnly state
    await page.evaluate(() => {
      history.pushState(null, '', '?supportedOnly=1');
      history.pushState(null, '', '?supportedOnly=0');
      history.pushState(null, '', '?supportedOnly=1');
    });
    await page.goBack();
    await expect(supportedBtn).toHaveAttribute('aria-pressed', 'false');
    await page.goBack();
    await expect(supportedBtn).toHaveAttribute('aria-pressed', 'true');

    expect(errors).toEqual([]);
  });

  test('handles ?fail=login-required, ?fail=system-admin-only, ?fail=network, and ?scalpel=0 cleanly', async ({ page }) => {
    const errors = trackPageErrors(page, false);

    await page.goto(harnessUrl('scalpel=0'));
    await page.locator('[data-testid="op"][data-path="api/2/serverInfo"]').click();
    await expect(page.getByTestId('operation-path')).toHaveText('api/2/serverInfo');
    await expect(page.getByTestId('trace-in-scalpel')).toHaveCount(0);

    // Non-sysadmin cannot open SourceDialog via deep-link, see Trace in Scalpel, or open the Java tab
    await page.goto(harnessUrl('fail=system-admin-only&class=com.example.ServerInfoResource'));
    await expect(page.getByTestId('search')).toBeVisible();
    await expect(page.getByTestId('source-dialog')).toHaveCount(0);
    await page.getByTestId('site').hover();
    await expect(page.getByTestId('site-dialog')).toBeVisible();
    await expect(page.getByTestId('site-dialog')).toContainText('Jira 11.3.13');
    await expect(page.getByTestId('site-dialog-cluster')).toHaveCount(0);
    await expect(page.getByTestId('site-dialog-paths')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.move(10, 10);
    await page.locator('[data-testid="op"][data-path="api/2/serverInfo"]').click();
    await expect(page.getByTestId('trace-in-scalpel')).toHaveCount(0);
    await expect(page.locator('.rab-n-request [role="tab"]', { hasText: 'Java' })).toHaveCount(0);

    await page.goto(harnessUrl('fail=login-required'));
    await expect(page.locator('[data-testid="status"] .rab-n-error')).toBeVisible();

    await page.goto(harnessUrl('fail=network'));
    await expect(page.locator('[data-testid="status"] .rab-n-error')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('follows HATEOAS JSON links without auto-sending, shows Copy link, and restores Welcome recent requests', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto(harnessUrl());

    await page.locator('[data-testid="op"][data-path="api/2/serverInfo"]').click();
    await expect(page.getByTestId('copy-link')).toBeEnabled();
    await page.getByTestId('send').click();
    await expect(page.getByTestId('response-status')).toHaveText('200 OK');

    const hateoasBtn = page.getByTestId('json-rest-link').first();
    await expect(hateoasBtn).toContainText('/ctx/rest/api/2/issue/MOCK-42?fields=summary');
    await hateoasBtn.click();

    await expect(page.getByTestId('operation-path')).toHaveText('api/2/issue/{id}');
    await expect(page.locator('input[name="id"]')).toHaveValue('MOCK-42');
    await expect(page.locator('input[name="fields"]')).toHaveValue('summary');
    await expect(page.getByTestId('response-idle')).toBeVisible();

    await page.goto(harnessUrl());
    const recent = page.getByTestId('welcome-recent');
    await expect(recent).toBeVisible();
    await expect(recent).toContainText('/ctx/rest/api/2/serverInfo');
    await recent.locator('.rab-n-welcome-recent-item').first().click();
    await expect(page.getByTestId('operation-path')).toHaveText('api/2/serverInfo');

    expect(errors).toEqual([]);
  });

  test('filters sidebar by User apps, HTTP method select, and resets quick filters but keeps Supported only', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto(harnessUrl());

    await page.getByTestId('filter-user-apps').click();
    await expect(page.getByTestId('status')).toHaveText('1 of 5 operations');
    await expect(page.locator('[data-testid="op"][data-path="internal/1/ping"]')).toBeVisible();

    await page.getByTestId('supported-only').click();
    await expect(page.getByTestId('no-results')).toBeVisible();
    await page.getByTestId('reset-filters').click();
    await expect(page.getByTestId('filter-user-apps')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('supported-only')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('no-results')).toHaveCount(0);
    await page.getByTestId('supported-only').click();
    await expect(page.getByTestId('status')).toHaveText('5 operations in 2 modules');

    await page.getByTestId('filter-method').selectOption('POST');
    await expect(page.getByTestId('status')).toHaveText('2 of 5 operations');
    await expect(page.locator('[data-testid="op"][data-method="GET"]')).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test('discovers servlet filters in JavaTab, uses quick-open autocomplete + lineMap, and persists tabs across reloads', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto(harnessUrl());

    await page.locator('[data-testid="op"][data-path="api/2/serverInfo"]').click();
    await page.locator('.rab-n-request [role="tab"]', { hasText: 'Java' }).click();
    await page.getByTestId('java-nav-filters').click();
    const filtersSection = page.getByTestId('java-filters');
    await expect(filtersSection).toContainText('before-login');
    await expect(filtersSection).toContainText('AuthServletFilter');

    await filtersSection.locator('[data-class-ref="com.example.AuthServletFilter"]').click();
    await expect(page.getByTestId('source-dialog')).toBeVisible();

    await page.getByTestId('source-dialog-add').click();
    const quickInput = page.locator('[data-testid="source-dialog-quickopen"] input');
    await quickInput.fill('ServerInfo:42');
    const suggestions = page.getByTestId('quickopen-suggestions');
    await expect(suggestions).toBeVisible();
    await suggestions.locator('[data-testid="quickopen-suggestion"]', { hasText: 'ServerInfoResource' }).click();

    await expect(page.getByTestId('source-dialog-copy-link')).toBeVisible();
    await expect(page.getByTestId('source-dialog-pos')).toContainText('orig :42');

    await page.goto(harnessUrl());
    await expect(page.getByTestId('source-dialog')).toHaveCount(0);
    await expect(page.getByTestId('classes-tab-count')).toHaveText('2');

    expect(errors).toEqual([]);
  });

  test('an installed app\'s module shows as App API, with its plugin details from /code/plugin', async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.goto(harnessUrl('op=' + encodeURIComponent('com.example.app:internal:GET:ping')));
    await expect(page.getByTestId('operation-path')).toHaveText('internal/1/ping');

    await page.getByTestId('app-lozenge').hover();
    const tip = page.getByTestId('app-lozenge-tip');
    await expect(tip).toContainText('Installed app · App API');
    await expect(tip).toContainText('Example Vendor');
    await expect(tip).toContainText('3/3 modules enabled');
    await expect(tip).toContainText('#42 com.example.app 1.0.0');
    await expect(tip).not.toContainText('Extra details unavailable');

    expect(errors).toEqual([]);
  });
});
