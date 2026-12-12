import fs from 'node:fs/promises';
import { expect, getProductConfig, openNewUi, openOperation, startModuleOf, test } from './fixtures';

test.describe('Catalog, requests, downloads, and forms', () => {
  test('sends live GET, toggles Wrap in the Reply tab, and downloads response + OpenAPI 3.1', async ({ rabPage, product }) => {
    await openNewUi(rabPage, product);

    await expect(rabPage.locator('#header')).toBeHidden();
    const docOverflowY = await rabPage.evaluate(
      () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
    );
    expect(docOverflowY).toBeLessThanOrEqual(2);

    await openOperation(rabPage, product.search, product.title, 'GET');
    await expect(rabPage.getByTestId('copy-link')).toBeVisible();
    await expect(rabPage.getByTestId('copy-link')).toBeEnabled();
    const scalpelLink = rabPage.getByTestId('trace-in-scalpel');
    if ((await scalpelLink.count()) > 0) {
      await expect(scalpelLink).toHaveAttribute('href', /\/plugins\/servlet\/live-scalpel\?path=.*&method=GET#traces$/);
    }
    await rabPage.getByTestId('send').click();

    await expect(rabPage.getByTestId('response-status')).toContainText(/^200\b/, { timeout: 25_000 });
    await expect(rabPage.getByTestId('response')).toContainText(product.answerRe);

    // the Reply tab's Wrap switches between the virtualized view and the wrapped one
    await rabPage.getByRole('tab', { name: 'Reply', exact: true }).click();
    await rabPage.getByTestId('toggle-wrap').click();
    await expect(rabPage.getByTestId('pretty-wrapped')).toBeVisible();
    await rabPage.getByTestId('toggle-wrap').click();
    await expect(rabPage.getByTestId('pretty-wrapped')).toBeHidden();

    // Response download produces valid formatted JSON
    const [respDownload] = await Promise.all([
      rabPage.waitForEvent('download'),
      rabPage.getByTestId('download').click(),
    ]);
    const respPath = await respDownload.path();
    expect(respPath).toBeTruthy();
    const respJson = JSON.parse(await fs.readFile(respPath!, 'utf-8'));
    expect(respJson).toBeTruthy();

    // OperationHeader OpenAPI button downloads a valid OpenAPI 3.1 document
    const openApiBtn = rabPage.getByTestId('export-module-openapi');
    const [apiDownload] = await Promise.all([
      rabPage.waitForEvent('download'),
      openApiBtn.click(),
    ]);
    await expect(openApiBtn).toHaveAttribute('data-state', 'done');
    const apiPath = await apiDownload.path();
    expect(apiPath).toBeTruthy();
    const spec = JSON.parse(await fs.readFile(apiPath!, 'utf-8')) as { openapi?: string; paths?: Record<string, unknown> };
    expect(spec.openapi).toBe('3.1.0');
    expect(Object.keys(spec.paths || {}).length).toBeGreaterThan(0);

    // Navigating back to Welcome renders Recent requests and restores the sent request without auto-sending
    await rabPage.goto(product.url('/plugins/servlet/rest-api-browser'));
    const recent = rabPage.getByTestId('welcome-recent');
    await expect(recent).toBeVisible({ timeout: 45_000 });
    await expect(recent).toContainText(product.title);
    await recent.locator('.rab-n-welcome-recent-item').first().click();
    await expect(rabPage.getByTestId('operation-path')).toHaveText(product.title);
    await expect(rabPage.getByTestId('response')).toHaveCount(0);
  });

  test('generates DTO JSON example on Body tab without sending writes', async ({ rabPage, product, workerCookies }) => {
    // the page's own session picks the operation: a cluster node that started fewer modules lists fewer operations, and
    // a request without the session's cookie may reach the other node (without a session, Basic auth as the page uses)
    const viaPage = (path: string) => rabPage.request.get(product.url(path),
      workerCookies.length > 0 ? {} : { headers: { Authorization: getProductConfig().authHeader } });
    // the current index: a hash read first may move on meanwhile (the node reads modules that traffic started)
    const idxResp = await viaPage('/rest/restbrowser/1/catalog/index/current');
    expect(idxResp.ok()).toBe(true);
    const idx = (await idxResp.json()) as {
      operations: Array<{
        key: string;
        method: string;
        bodyType?: string;
        bodyJavaType?: string;
        params?: Array<{ in: string }>;
        consumes?: string[];
      }>;
    };

    // The Body tab starts with the first concrete type the operation consumes (JSON when none is concrete) and offers
    // Generate example only for JSON, so an operation that lists XML first rightly shows no button.
    const jsonFirst = (consumes?: string[]) => {
      const first = (consumes || []).find((c) => !c.includes('*'));
      return !first || /json/i.test(first);
    };
    const dtoOp = idx.operations.find((op) => {
      const bt = op.bodyJavaType || op.bodyType || '';
      return ['POST', 'PUT'].includes(op.method)
        && bt.length > 0
        && !['java.', 'javax.', 'jakarta.', 'byte['].some((p) => bt.startsWith(p))
        && !['String', 'Object', 'Map', 'InputStream'].includes(bt)
        && !(op.params || []).some((p) => p.in === 'form')
        && jsonFirst(op.consumes);
    });

    test.skip(!dtoOp, 'No JSON DTO body operation found in this catalog');

    await rabPage.goto(product.url(`/plugins/servlet/rest-api-browser?op=${encodeURIComponent(dtoOp!.key)}`));
    await expect(rabPage.getByTestId('operation')).toBeVisible({ timeout: 45_000 });
    await rabPage.locator('.rab-n-request [role="tab"]', { hasText: 'Body' }).click();

    const genBtn = rabPage.getByTestId('generate-example');
    await expect(genBtn).toBeVisible();
    await genBtn.click();

    const bodyArea = rabPage.getByTestId('body');
    await expect(bodyArea).not.toHaveValue(/^\s*$/, { timeout: 20_000 });
    const rawBody = await bodyArea.inputValue();
    expect(() => JSON.parse(rawBody)).not.toThrow();
    await expect(rabPage.getByTestId('response')).toHaveCount(0);
  });

  test('supports /, Escape, and More actions menu keyboard behavior', async ({ rabPage, product }) => {
    await openNewUi(rabPage, product);
    await startModuleOf(rabPage, product.title); // a node that has just started may not have started it yet

    await rabPage.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await rabPage.keyboard.press('/');
    const search = rabPage.getByTestId('search');
    await expect(search).toBeFocused();

    await search.fill(product.search);
    await expect(rabPage.getByTestId('status')).toContainText(/\bof\b/);
    await expect(rabPage.locator(`[data-testid="op"][data-method="GET"][data-path="${product.title}"]`)).toBeVisible();
    await rabPage.keyboard.press('ArrowDown');
    await rabPage.keyboard.press('Enter');
    await expect(rabPage.getByTestId('operation-path')).toBeVisible();

    await search.focus();
    await rabPage.keyboard.press('Escape');
    await expect(search).toHaveValue('');

    await rabPage.getByTestId('menu-button').click();
    const issueLink = rabPage.getByTestId('report-issue');
    await expect(issueLink).toBeVisible();
    await expect(issueLink).toHaveAttribute('target', '_blank');
    await expect(issueLink).toHaveAttribute('href', /github\.com\/.*\/issues\/new/);
    await rabPage.keyboard.press('Escape');
    await expect(rabPage.getByTestId('menu')).toHaveCount(0);
  });
});
