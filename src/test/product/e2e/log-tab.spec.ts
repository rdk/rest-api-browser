import { expect, openNewUi, openOperation, test } from './fixtures';

/**
 * The Log tab against a real product: its decompiler, class search and colour tokens. The log endpoint's answer is
 * replaced by one entry naming the plugin's own classes, which every instance has: a request's real lines depend on
 * what the product logs.
 */
const PKG = 'com.atlassian.labs.restbrowser';
const ENTRY = [
  `2026-12-11 12:00:00,000+0000 http-nio-8080-exec-1 ERROR admin 720x1x1 - /rest/restbrowser/1/code/source [c.a.l.restbrowser.log.LogLines] Read failed in ${PKG}.catalog`,
  'java.lang.IllegalStateException: test entry',
  `\tat ${PKG}.rest.CodeResource.decompileSource(CodeResource.java:185) ~[rest-api-browser.jar:?]`,
  '\tat java.base/java.lang.Thread.run(Thread.java:1583)',
].join('\n');

test.describe('Log tab', () => {
  test('colours the Java in a log entry and opens its frame, logger and package in the decompiler', async ({ rabPage, product }) => {
    await rabPage.route((url) => url.pathname.endsWith('/rest/restbrowser/1/log'), (route) => route.fulfill({
      json: {
        request: new URL(route.request().url()).searchParams.get('request'), known: true, running: false, done: true,
        file: 'test.log', matchedBy: 'request-id', entries: [{ level: 'ERROR', time: Date.now(), text: ENTRY }],
      },
    }));
    await openNewUi(rabPage, product);
    await openOperation(rabPage, product.search, product.title, 'GET');
    await rabPage.getByTestId('send').click();
    await expect(rabPage.getByTestId('response-status')).toContainText('200', { timeout: 30_000 });
    await rabPage.locator('.rab-n-tabbar-response [role="tab"]', { hasText: /^Log$/ }).click();

    const entry = rabPage.locator('.rab-n-log-entry');
    await expect(entry).toContainText('IllegalStateException');
    await expect(entry.locator('[data-log-link]')).toHaveCount(5);
    const colourOf = (sel: string) => entry.locator(sel).first().evaluate((el) => getComputedStyle(el).color);
    const lightType = await colourOf('.rab-n-jc-type');
    expect(lightType).not.toBe(await entry.evaluate((el) => getComputedStyle(el).color));

    // Entries off screen are skipped by the browser's rendering.
    expect(await entry.evaluate((el) => getComputedStyle(el).contentVisibility)).toBe('auto');

    // Hovering a frame shows the class card with what the instance knows of the class; moving off hides it.
    const frame = entry.locator('[data-log-link]', { hasText: 'CodeResource.decompileSource' });
    const card = rabPage.getByTestId('class-hover-card');
    await frame.hover();
    await expect(card.locator('.rab-n-class-tip-fqcn')).toHaveText(`${PKG}.rest.CodeResource`);
    await expect(card.locator('.rab-n-class-kind')).toBeVisible({ timeout: 20_000 });
    await rabPage.getByTestId('log-status').hover();
    await expect(card).toHaveCount(0);

    // A frame opens its class at the frame's line
    const dlg = rabPage.getByTestId('source-dialog');
    const tab = (name: string) => dlg.getByRole('tab', { name, exact: true });
    await frame.click();
    await expect(tab('CodeResource')).toHaveAttribute('aria-selected', 'true', { timeout: 25_000 });
    await expect(dlg.locator('[data-testid="dialog-source-code"] [data-focus-line="true"]')).toContainText('decompile', { timeout: 25_000 });
    await expect(dlg.getByTestId('source-dialog-pos')).toContainText(/orig :\d+/);
    await rabPage.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);

    // A shortened logger name is found with the class search, then opened
    await entry.locator('[data-log-find="c.a.l.restbrowser.log.LogLines"]').click();
    await expect(tab('LogLines')).toHaveAttribute('aria-selected', 'true', { timeout: 25_000 });
    await rabPage.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);

    // A package opens the class search with the package typed in and its classes listed
    await entry.locator(`[data-log-package="${PKG}.catalog"]`).click();
    await expect(dlg.locator('[data-testid="source-dialog-quickopen"] input')).toHaveValue(`${PKG}.catalog.`);
    await expect(dlg.getByTestId('quickopen-suggestion').first()).toContainText(`${PKG}.catalog.`, { timeout: 20_000 });
    await rabPage.keyboard.press('Escape');
    await expect(dlg.getByTestId('quickopen-suggestions')).toHaveCount(0);
    await rabPage.keyboard.press('Escape');
    await rabPage.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);

    // The colours follow the product's dark mode
    await rabPage.getByTestId('log-view').screenshot({ path: test.info().outputPath('log-light.png') });
    await rabPage.getByTestId('menu-button').click();
    await rabPage.getByTestId('mode-dark').click();
    await expect(rabPage.locator('html')).toHaveAttribute('data-color-mode', 'dark');
    await rabPage.keyboard.press('Escape');
    await expect.poll(() => colourOf('.rab-n-jc-type')).not.toBe(lightType);
    await rabPage.getByTestId('log-view').screenshot({ path: test.info().outputPath('log-dark.png') });
  });
});
