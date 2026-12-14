import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readStyle = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('ui/styles', () => {
  it('takes colours from tokens: outside tokens.css and skins.css a literal is only a design token fallback', () => {
    const names = readdirSync(new URL('./', import.meta.url), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.css') && f !== 'tokens.css' && f !== 'skins.css');
    expect(names).toContain('layout.css');
    for (const name of names) {
      const css = stripComments(readStyle(name)).replace(/var\(--ds-[\w-]+,\s*#[0-9a-fA-F]{3,8}\)/g, '');
      expect(css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g), name).toBeNull();
    }
  });

  it('hides modal title-bar tabstrip scrollbars and avoids negative-bottom overhang', () => {
    const css = stripComments(readStyle('source-dialog.css'));

    const tabstrip = css.match(/\.rab-n-modal-tabstrip\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(tabstrip).toMatch(/overflow-x:\s*auto\b/);
    expect(tabstrip).toMatch(/overflow-y:\s*hidden\b/);
    expect(tabstrip).toMatch(/scrollbar-width:\s*none\b/);
    expect(tabstrip).not.toMatch(/scrollbar-width:\s*thin\b/);

    const webkitBar = css.match(/\.rab-n-modal-tabstrip::-webkit-scrollbar\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(webkitBar).toMatch(/display:\s*none\b/);

    const activeAfter = css.match(/\.rab-n-modal-tab\.on::after\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(activeAfter).not.toMatch(/bottom:\s*-/);
  });

  it('keeps request and response tabbars scrollbar-free without negative overhang', () => {
    const opCss = stripComments(readStyle('operation.css'));
    const opTabs = opCss.match(/\.rab-n-tabbar > \.rab-n-tabs\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(opTabs).toMatch(/overflow-x:\s*auto\b/);
    expect(opTabs).toMatch(/overflow-y:\s*hidden\b/);
    expect(opTabs).toMatch(/scrollbar-width:\s*none\b/);
    expect(opCss).toMatch(/\.rab-n-tabbar > \.rab-n-tabs::-webkit-scrollbar\s*\{[^}]*display:\s*none/);
    const opAfter = opCss.match(/\.rab-n-tab\.on::after,\s*\.rab-n-tab\[aria-selected="true"\]::after\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(opAfter).not.toMatch(/bottom:\s*-/);

    const resCss = stripComments(readStyle('response.css'));
    const resTabs = [...resCss.matchAll(/\.rab-n-tabbar-response > \.rab-n-tabs\s*\{([^}]*)\}/g)].map((m) => m[1]).join('\n');
    expect(resTabs).toMatch(/overflow-x:\s*auto\b/);
    expect(resTabs).toMatch(/overflow-y:\s*hidden\b/);
    expect(resTabs).toMatch(/scrollbar-width:\s*none\b/);
    expect(resCss).toMatch(/\.rab-n-tabbar-response > \.rab-n-tabs::-webkit-scrollbar\s*\{[^}]*display:\s*none/);

    const layoutCss = stripComments(readStyle('layout.css'));
    expect(layoutCss).toMatch(/grid-template-columns:\s*minmax\(max-content,\s*1fr\)\s+minmax\(0,\s*auto\)\s+minmax\(max-content,\s*1fr\)/);

    const statesCss = stripComments(readStyle('states.css'));
    expect(statesCss).toMatch(/\.rab-n-class-tip/);
    expect(statesCss).toMatch(/\.rab-n-uitip/);
  });

  it('keeps all stylesheets unlayered so RAB rules beat host AUI styles', () => {
    const indexCss = readStyle('index.css');
    const imports = [...indexCss.matchAll(/@import\s+['"]\.\/([^'"]+\.css)['"]\s*;/g)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThanOrEqual(10);

    for (const file of ['index.css', ...imports]) {
      const stripped = stripComments(readStyle(file));
      expect(stripped, `${file} must not declare @layer`).not.toMatch(/@layer\b/);
    }
  });

  it('keeps navy dark-mode contrast tokens, non-hardcoded brand mark, and visible modal find input', () => {
    const tokensCss = stripComments(readStyle('tokens.css'));
    expect(tokensCss).toMatch(/--rab-border-bold:/);
    expect(tokensCss).toMatch(/--rab-raised-hover:/);

    const skinsCss = stripComments(readStyle('skins.css'));
    expect(skinsCss).toMatch(/\[data-color-mode="dark"\]\s*\.rab-n\[data-skin="navy"\][^}]*--rab-on-brand:\s*var\(--rab-on-bold\)/);
    expect(skinsCss).not.toMatch(/\.rab-n\[data-skin="navy"\]\s+\.rab-n-brand-mark\s*\{[^}]*#[0-9a-f]/i);

    const dialogCss = stripComments(readStyle('source-dialog.css'));
    expect(dialogCss).toMatch(/\.rab-n-modal-bar\s+\.rab-n-find\s+input\s*\{[^}]*border-color:\s*var\(--rab-border\)/);
  });

  it('lays out the params form with CSS Grid + subgrid and non-collapsing name column', () => {
    const opCss = stripComments(readStyle('operation.css'));
    const params = opCss.match(/\.rab-n-params\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(params).toMatch(/display:\s*grid\b/);
    expect(params).toMatch(/grid-template-columns:/);

    const paramRow = opCss.match(/\.rab-n-param\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(paramRow).toMatch(/grid-template-columns:\s*subgrid\b/);

    const nameCol = opCss.match(/\.rab-n-param-name\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(nameCol).toMatch(/width:\s*max-content\b/);
    expect(nameCol).toMatch(/max-width:/);
    expect(nameCol).not.toMatch(/width:\s*1%/);

    const rowInput = opCss.match(/\.rab-n-param-row\s*>\s*\.rab-n-input\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rowInput).toMatch(/min-width:\s*0\b/);

    const inBadge = opCss.match(/\.rab-n-in\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(inBadge).toMatch(/white-space:\s*nowrap\b/);
  });

  it('hides host AUI flag banners on /next and keeps overlay z-index layers above AUI flags', () => {
    const baseCss = stripComments(readStyle('base.css'));
    expect(baseCss).toMatch(/body:has\(#rab-next\)\s*:is\([^)]*#aui-flag-container/);
    expect(baseCss).toMatch(/body\.rab-next-page\s*:is\([^)]*#aui-flag-container/);

    const tokensCss = stripComments(readStyle('tokens.css'));
    const readZ = (name: string) => {
      const m = tokensCss.match(new RegExp(`--rab-z-${name}:\\s*(\\d+)\\s*;`));
      expect(m, `--rab-z-${name}`).not.toBeNull();
      return Number(m![1]);
    };
    const maxZ = readZ('max');
    const modalZ = readZ('modal');
    const classTipZ = readZ('classtip');
    const uiTipZ = readZ('uitip');
    expect(maxZ).toBeGreaterThan(4000);
    expect(modalZ).toBeGreaterThan(maxZ);
    expect(classTipZ).toBeGreaterThan(modalZ);
    expect(uiTipZ).toBeGreaterThan(classTipZ);
  });

  it('uses tokens only in site-dialog.css and keeps outer hover bridge unclipped', () => {
    const css = stripComments(readStyle('site-dialog.css'));
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);

    const pop = css.match(/\.rab-n\s+\.rab-n-site-pop\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(pop).toMatch(/overflow:\s*visible\b/);
    expect(pop).toMatch(/width:\s*min\(760px,/);

    const bridge = css.match(/\.rab-n\s+\.rab-n-site-pop::after\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(bridge).toMatch(/top:\s*-\d+px/);
    expect(bridge).toMatch(/height:\s*\d+px/);

    const body = css.match(/\.rab-n-site-pop-body\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(body).toMatch(/overflow-y:\s*auto\b/);
    expect(body).toMatch(/max-height:\s*calc\(100vh\s*-/);
    expect(body).not.toMatch(/430px/);
  });
});
