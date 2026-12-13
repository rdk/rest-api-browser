import { expect, test } from './fixtures';

test.describe('Admin Intro landing page and Classic WADL UI', () => {
  test('renders decorated Admin Intro page with launch CTA, MCP config, and debugging prompt', async ({ rabPage, product }) => {
    await rabPage.goto(product.url('/plugins/servlet/rest-api-browser/admin'));
    const intro = rabPage.locator('#rab-admin-intro');
    await expect(intro).toBeVisible({ timeout: 30_000 });

    const cta = rabPage.locator('#rab-open-fullscreen');
    await expect(cta).toBeVisible();
    await expect(cta).toHaveAttribute('target', '_blank');
    await expect(cta).toHaveAttribute('href', /\/plugins\/servlet\/rest-api-browser$/);

    await expect(rabPage.locator('#rab-mcp-config')).toContainText('/rest/restbrowser/1/mcp');
    await expect(rabPage.locator('#rab-prompt-stuck')).toContainText('investigate_operation_context');
    await expect(rabPage.locator('#rab-safety-card')).toBeVisible();
    await expect(rabPage.locator('#rab-companion-card')).toBeVisible();
    await expect(rabPage.locator('#rab-dual-mcp-config')).toContainText('/rest/scalpel/1/mcp');

    const hasChrome = await rabPage.evaluate(() =>
      !!document.querySelector('#header, #admin-nav, #admin-menu, .aui-header, .aui-page-panel-nav, .acs-side-bar'),
    );
    expect(hasChrome).toBe(true);
  });

  test('renders decorated Classic WADL UI with public APIs or Confluence 10 fallback links', async ({ rabPage, product }) => {
    await rabPage.goto(product.url('/plugins/servlet/restbrowser'));
    await expect(rabPage.locator('#searchField')).toBeVisible({ timeout: 30_000 });
    await expect(rabPage.locator('#publicOnlyFilter')).toBeChecked();

    const hasAngular = await rabPage.evaluate(() => Boolean((window as unknown as { angular?: unknown }).angular));
    expect(hasAngular).toBe(true);

    // Wait for initial public WADL loading to complete (Angular renders the footer marker once all WADLs settle)
    await expect(rabPage.locator('#rab i', { hasText: /all the APIs/ })).toBeVisible({ timeout: 90_000 });
    // ng-hide hides: AngularJS runs in CSP mode and adds no CSS itself (angular-csp.css has it). On Confluence 11 the
    // loading text and the link for an empty search stayed on the page.
    await expect(rabPage.locator('#rab .rab-loading')).toBeHidden();
    await expect(rabPage.locator('#rab a', { hasText: 'Link to filtered results' })).toBeHidden();

    const publicItems = rabPage.locator('#searchTextResults li a');
    const fallbackBox = rabPage.locator('#rab-wadl-fallback');

    const count = await publicItems.count();
    if (count > 0) {
      await expect(publicItems.first()).toBeVisible();
      const names = await publicItems.allTextContents();
      expect(names.some((n) => product.coreRe.test(n.trim()))).toBe(true);
    } else {
      await expect(fallbackBox).toBeVisible({ timeout: 30_000 });
      await expect(fallbackBox.locator('a.rab-wadl-fallback-cta')).toContainText('Open in the new UI');
      const items = await fallbackBox.locator('.rab-wadl-fallback-list li a').allTextContents();
      expect(items.some((t) => t.trim() === product.coreName || product.coreRe.test(`${t.trim()}/`))).toBe(true);
    }

    // Enter in the search submits the form implicitly; AngularJS's form directive must prevent that (the page has no
    // inline onsubmit: Confluence 11's Content Security Policy blocks inline handlers). A submission would reload it.
    await rabPage.evaluate(() => {
      document.addEventListener('submit', (e) => {
        (window as unknown as { rabSubmitPrevented?: boolean }).rabSubmitPrevented = e.defaultPrevented;
      });
    });
    await rabPage.locator('#searchField').press('Enter');
    expect(await rabPage.evaluate(() => (window as unknown as { rabSubmitPrevented?: boolean }).rabSubmitPrevented)).toBe(true);
  });
});
