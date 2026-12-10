import { expect, openNewUi, openOperation, test } from './fixtures';

test.describe('Skins, colour modes, fullscreen overlays, and sidebar controls', () => {
  test('switches skin and colour mode and persists skin across reload', async ({ rabPage, product }) => {
    await openNewUi(rabPage, product);

    const root = rabPage.locator('.rab-n');
    const html = rabPage.locator('html');

    await rabPage.getByTestId('menu-button').click();
    const menu = rabPage.getByTestId('menu');
    await expect(menu).toBeVisible();

    await rabPage.getByTestId('skin-vivid').click();
    await expect(menu).toBeVisible();
    await expect(root).toHaveAttribute('data-skin', 'vivid');

    await rabPage.getByTestId('mode-dark').click();
    await expect(html).toHaveAttribute('data-color-mode', 'dark');
    await expect(html).toHaveAttribute('data-theme', /dark:dark/);
    await expect(html).toHaveAttribute('data-theme', /light:light/);

    await rabPage.getByTestId('mode-light').click();
    await expect(html).toHaveAttribute('data-color-mode', 'light');

    // Skin preference survives page reload
    await rabPage.reload();
    await expect(rabPage.getByTestId('search')).toBeVisible({ timeout: 60_000 });
    await expect(rabPage.locator('.rab-n')).toHaveAttribute('data-skin', 'vivid');

    // Restore default balanced skin cleanly
    await rabPage.getByTestId('menu-button').click();
    await rabPage.getByTestId('skin-balanced').click();
    await expect(rabPage.locator('.rab-n')).toHaveAttribute('data-skin', 'balanced');
  });

  test('maximizes request and response panes with inert background and restores via Escape', async ({ rabPage, product }) => {
    await openNewUi(rabPage, product);
    await openOperation(rabPage, product.search, product.title, 'GET');

    const topBar = rabPage.locator('.rab-n-topbar');
    const sidebarSide = rabPage.locator('.rab-n-side');

    await rabPage.getByTestId('send').click();
    await expect(rabPage.getByTestId('response-status')).toContainText(/^200\b/, { timeout: 25_000 });

    await rabPage.getByTestId('max-top').click();
    await expect(topBar).toHaveAttribute('inert', '');
    await expect(sidebarSide).toHaveAttribute('inert', '');
    await rabPage.keyboard.press('Escape');
    await expect(topBar).not.toHaveAttribute('inert', '');

    await rabPage.getByTestId('max-bottom').click();
    await expect(topBar).toHaveAttribute('inert', '');
    await expect(sidebarSide).toHaveAttribute('inert', '');
    await rabPage.keyboard.press('Escape');
    await expect(topBar).not.toHaveAttribute('inert', '');
  });

  test('supports Supported only filter and fold/unfold all modules', async ({ rabPage, product }) => {
    await openNewUi(rabPage, product);

    const supportedBtn = rabPage.getByTestId('supported-only');
    await expect(supportedBtn).toHaveAttribute('aria-pressed', 'false');
    await supportedBtn.click();
    await expect(supportedBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(rabPage.getByTestId('status')).toContainText(/\bof\b/);

    await supportedBtn.click();
    await expect(supportedBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(rabPage.getByTestId('status')).toContainText(/operations in/);

    const methodSelect = rabPage.getByTestId('filter-method');
    await methodSelect.selectOption('POST');
    await expect(rabPage.getByTestId('status')).toContainText(/\bof\b/);
    await methodSelect.selectOption('');
    await expect(rabPage.getByTestId('status')).toContainText(/operations in/);

    const userAppsBtn = rabPage.getByTestId('filter-user-apps');
    await userAppsBtn.click();
    await expect(userAppsBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(rabPage.getByTestId('status')).toContainText(/\bof\b/);
    await userAppsBtn.click();
    await expect(userAppsBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(rabPage.getByTestId('status')).toContainText(/operations in/);

    const toggleModules = rabPage.getByTestId('toggle-modules');
    await expect(toggleModules).toHaveAttribute('data-state', 'expanded');
    await toggleModules.click();
    await expect(toggleModules).toHaveAttribute('data-state', 'collapsed');
    await toggleModules.click();
    await expect(toggleModules).toHaveAttribute('data-state', 'expanded');
  });

  test('shows rich Instance, Node & Cluster tooltip dialog on hovering titlebar URL, supports pin and Escape', async ({ rabPage, product }) => {
    await openNewUi(rabPage, product);

    const site = rabPage.getByTestId('site');
    await expect(site).toBeVisible();
    expect(await site.evaluate((el) => ({ tag: el.tagName, href: el.getAttribute('href') }))).toEqual({
      tag: 'BUTTON',
      href: null,
    });
    await site.hover();

    const dialog = rabPage.getByTestId('site-dialog');
    await expect(dialog).toBeVisible();
    const dialogUrlLink = rabPage.getByTestId('site-dialog-url');
    await expect(dialogUrlLink).toHaveAttribute('href', /^https?:\/\//);
    await expect(dialogUrlLink).toHaveAttribute('target', '_blank');
    await expect(dialog).toContainText(new RegExp(product.name, 'i'));
    await expect(rabPage.getByTestId('site-dialog-uptime')).toBeVisible();
    await expect(rabPage.getByTestId('site-dialog-heap')).toBeVisible();
    await expect(rabPage.getByTestId('site-dialog-paths')).toBeVisible();
    const hasScroll = await rabPage.locator('.rab-n-site-pop-body').evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(hasScroll).toBe(false);

    await site.click();
    await rabPage.mouse.move(10, 10);
    await expect(dialog).toBeVisible();

    await rabPage.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});
