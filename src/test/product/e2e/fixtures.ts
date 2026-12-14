import { expect, request as playwrightRequest, test as base, type APIRequestContext, type Cookie, type Page } from '@playwright/test';

export type ProductId = 'jira' | 'confluence';

export interface ProductProfile {
  id: ProductId;
  name: string;
  baseUrl: string;
  contextPath: string;
  search: string;
  title: string;
  templated: string;
  param: string;
  coreName: string;
  coreRe: RegExp;
  answerRe: RegExp;
  methodName: string;
  url: (path: string) => string;
}

const DEFAULTS: Record<ProductId, string> = {
  jira: 'http://localhost:2992/jira',
  confluence: 'http://localhost:1992/confluence',
};

export function getProductConfig(): {
  product: ProductProfile;
  user: string;
  password: string;
  authHeader: string;
} {
  const rawProd = (process.env.RAB_PRODUCT || 'jira').toLowerCase();
  if (rawProd !== 'jira' && rawProd !== 'confluence') {
    throw new Error(`Unsupported RAB_PRODUCT=${rawProd}; expected jira or confluence`);
  }
  const baseUrl = (process.env.RAB_URL || DEFAULTS[rawProd]).replace(/\/+$/, '');
  const contextPath = new URL(baseUrl).pathname.replace(/\/+$/, '');
  const user = process.env.RAB_USER || 'admin';
  const password = process.env.RAB_PASSWORD || 'admin';
  const authHeader = 'Basic ' + Buffer.from(`${user}:${password}`, 'utf-8').toString('base64');
  const url = (p: string) => `${baseUrl}${p.startsWith('/') ? p : `/${p}`}`;

  const profile: ProductProfile = rawProd === 'jira'
    ? {
      id: 'jira',
      name: 'Jira',
      baseUrl,
      contextPath,
      search: 'serverInfo',
      title: 'api/2/serverInfo',
      templated: 'api/2/issue/{issueIdOrKey}',
      param: 'issueIdOrKey',
      coreName: 'api/2',
      coreRe: /^api\/2\//,
      answerRe: /"baseUrl"|"version"/,
      methodName: 'getServerInfo',
      url,
    }
    : {
      id: 'confluence',
      name: 'Confluence',
      baseUrl,
      contextPath,
      search: 'user current',
      title: 'api/user/current',
      templated: 'api/content/{id}',
      param: 'id',
      coreName: 'api',
      coreRe: /^api\//,
      answerRe: /"username"|"userKey"/,
      methodName: 'getCurrent',
      url,
    };

  return { product: profile, user, password, authHeader };
}

export async function openNewUi(page: Page, product: ProductProfile): Promise<void> {
  await page.goto(product.url('/plugins/servlet/rest-api-browser'));
  await expect(page.getByTestId('search')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('status')).toContainText(/operations/, { timeout: 90_000 });
}

interface CatalogModule { id: string; path: string; state: string; reason?: string }
interface CatalogSummary { complete: boolean; modules: CatalogModule[] }

const trimPath = (p: string) => p.replace(/^\/+|\/+$/g, '');

/** The module that serves `opPath` (the longest path that is a prefix of it) when it waits to start. */
export function waitingModuleOf(modules: CatalogModule[], opPath: string): CatalogModule | undefined {
  return modules
    .filter((m) => m.state === 'failed' && m.reason === 'not-started')
    .filter((m) => opPath === trimPath(m.path) || opPath.startsWith(trimPath(m.path) + '/'))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

/**
 * On a node that has just started, the product has not started most REST modules yet, its core API among them, and
 * the catalog lists no operation of theirs until it notices (CatalogService's sweep, within about a minute of the
 * first request to the module). Waits for a complete catalog, then starts the module of `opPath` when it waits, as a
 * click on it in the list does: one OPTIONS request to a path it does not have, then `POST catalog/started`.
 */
async function startWaitingModule(
  read: () => Promise<CatalogSummary | null>,
  start: (path: string, id: string) => Promise<void>,
  opPath: string,
): Promise<CatalogModule | undefined> {
  let catalog: CatalogSummary | null = null;
  await expect
    .poll(async () => (catalog = await read())?.complete ?? false, { timeout: 90_000, message: 'waiting for a complete catalog' })
    .toBe(true);
  const waiting = waitingModuleOf((catalog as CatalogSummary | null)?.modules ?? [], opPath);
  if (waiting) await start(trimPath(waiting.path), waiting.id);
  return waiting;
}

/** startWaitingModule in the page's session (the node it is on), then a reload to show the module. */
export async function startModuleOf(page: Page, opPath: string): Promise<boolean> {
  const { product } = getProductConfig();
  const base = product.baseUrl;
  const waiting = await startWaitingModule(
    () => page.evaluate(async (base) => {
      const res = await fetch(`${base}/rest/restbrowser/1/catalog`, { headers: { Accept: 'application/json' } });
      return res.ok ? ((await res.json()) as CatalogSummary) : null;
    }, base),
    (path, id) => page.evaluate(async ({ base, path, id }) => {
      await fetch(`${base}/rest/${path}/rest-api-browser-start`, { method: 'OPTIONS' }).catch(() => undefined);
      await fetch(`${base}/rest/restbrowser/1/catalog/started?module=${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { 'X-Atlassian-Token': 'no-check' },
      });
    }, { base, path, id }),
    opPath,
  );
  if (!waiting) return false;
  await openNewUi(page, product);
  return true;
}

/** startWaitingModule over an API context, then waits until the catalog has read the module. */
export async function startModuleByApi(api: APIRequestContext, opPath: string): Promise<boolean> {
  const { product } = getProductConfig();
  const read = async () => {
    const res = await api.get(product.url('/rest/restbrowser/1/catalog'));
    return res.ok() ? ((await res.json()) as CatalogSummary) : null;
  };
  const waiting = await startWaitingModule(read, async (path, id) => {
    await api.fetch(product.url(`/rest/${path}/rest-api-browser-start`), { method: 'OPTIONS' });
    await api.post(product.url(`/rest/restbrowser/1/catalog/started?module=${encodeURIComponent(id)}`), {
      headers: { 'X-Atlassian-Token': 'no-check' },
    });
  }, opPath);
  if (!waiting) return false;
  await expect
    .poll(async () => (await read())?.modules.find((m) => m.id === waiting.id)?.state, {
      timeout: 60_000,
      message: `waiting for the catalog to read ${waiting.path}`,
    })
    .toBe('ok');
  return true;
}

export async function openOperation(
  page: Page,
  search: string,
  opPath: string,
  method = 'GET',
): Promise<void> {
  await startModuleOf(page, opPath);
  const searchBox = page.getByTestId('search');
  await searchBox.fill(search);
  const row = page.locator(`[data-testid="op"][data-method="${method}"][data-path="${opPath}"]`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
  await expect(page.getByTestId('operation-path')).toHaveText(opPath, { timeout: 15_000 });
}

interface RabFixtures {
  product: ProductProfile;
  rabApi: APIRequestContext;
  rabPage: Page;
}

interface RabWorkerFixtures {
  workerCookies: Cookie[];
}

export const test = base.extend<RabFixtures, RabWorkerFixtures>({
  product: async ({}, use) => {
    await use(getProductConfig().product);
  },

  workerCookies: [
    async ({}, use) => {
      const cfg = getProductConfig();
      const ctx = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
      let cookies: Cookie[] = [];
      try {
        if (cfg.product.id === 'jira') {
          await ctx.post(cfg.product.url('/rest/auth/1/session'), {
            headers: { 'Content-Type': 'application/json', 'X-Atlassian-Token': 'no-check' },
            data: { username: cfg.user, password: cfg.password },
          });
        } else {
          await ctx.post(cfg.product.url('/dologin.action'), {
            headers: { 'X-Atlassian-Token': 'no-check' },
            form: {
              os_username: cfg.user,
              os_password: cfg.password,
              login: 'Log in',
              os_destination: '/plugins/servlet/rest-api-browser',
            },
            maxRedirects: 0,
          });
        }
        let check = await ctx.get(cfg.product.url('/plugins/servlet/rest-api-browser'), { maxRedirects: 0 });
        if (check.status() !== 200) {
          // Establish a single sequential JSESSIONID when session endpoints are blocked (e.g. Crowd/SSO/403).
          await ctx.get(cfg.product.url('/plugins/servlet/rest-api-browser'), {
            headers: { Authorization: cfg.authHeader },
            maxRedirects: 0,
          });
          check = await ctx.get(cfg.product.url('/plugins/servlet/rest-api-browser'), { maxRedirects: 0 });
        }
        if (check.status() === 200) {
          const state = await ctx.storageState();
          if (state.cookies.some((c) => /JSESSIONID/i.test(c.name))) {
            cookies = state.cookies;
          }
        }
      } catch {
        cookies = [];
      } finally {
        await ctx.dispose();
      }
      await use(cookies);
    },
    { scope: 'worker' },
  ],

  rabApi: async ({}, use) => {
    const cfg = getProductConfig();
    const ctx = await playwrightRequest.newContext({
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: {
        Authorization: cfg.authHeader,
      },
    });
    try {
      await use(ctx);
    } finally {
      await ctx.dispose();
    }
  },

  rabPage: async ({ context, page, workerCookies }, use) => {
    const cfg = getProductConfig();
    const targetOrigin = new URL(cfg.product.baseUrl).origin;
    const exceptions: string[] = [];
    const failedRequests: string[] = [];
    const cspViolations: string[] = [];
    const consoleErrors: string[] = [];
    // Jira's resource loader throws the Response of a failed POST /rest/wrm/2.0/resources as an uncaught rejection: a
    // page error that is just "Response", with no stack (seen after Jira's own 500 "Session already invalidated", a
    // session race, for other apps' resources). Such an error is allowed only within 5 s of such a 500.
    const bareResponseErrors: number[] = [];
    const wrmFailures: number[] = [];
    const isPluginUrl = (url: string) => /rest-api-browser|restbrowser/i.test(url);
    // Inline scripts that broke the policy on a plugin page, with the start of their text: see the teardown.
    const inlineScripts: { text: string; entry: string }[] = [];

    if (workerCookies.length > 0) {
      // Reuse the worker-level JSESSIONID cookie across tests so concurrent fetch() calls don't race Seraph login invalidation.
      await context.addCookies(workerCookies);
    } else {
      // Fallback when session cookies are unavailable: attach Basic auth only to same-origin document/XHR/Fetch calls.
      await context.route('**/*', async (route) => {
        const req = route.request();
        const url = req.url();
        if (url.startsWith(targetOrigin) && ['document', 'xhr', 'fetch'].includes(req.resourceType())) {
          const headers = { ...req.headers(), authorization: cfg.authHeader };
          await route.continue({ headers });
        } else {
          await route.continue();
        }
      });
    }

    page.on('pageerror', (err) => {
      const text = `${err.message || err}\n${err.stack || ''}`;
      const isThirdParty = /_super\/batch\.js/.test(text) || /\$\(\.\.\.\)\.live is not a function/.test(text);
      if (!isThirdParty && (!page.url().includes('/restbrowser') || /rest-api-browser|restbrowser|next\.js/i.test(text))) {
        if (err.message === 'Response' && !(err.stack || '').trim()) {
          bareResponseErrors.push(Date.now());
        } else {
          exceptions.push(text.split('\n')[0]);
        }
      }
    });

    // A Content Security Policy that blocks the plugin's own script or style (an inline script, for one) logs only a
    // console error, and the page then fails in ways a later assertion may not see. Products send strict ones (Confluence
    // 11). The init script runs in every document before the page's own scripts, whatever the page's policy.
    // Counted by source: the product's own scripts break their policy too (Confluence 10's report-only one: an eval in
    // its _super batch, on every page), the plugin's page included. An inline script or handler has the page as source.
    await page.exposeFunction('__rabCspViolation', (v: Record<string, string | number>) => {
      const source = String(v.source || '');
      const where = `${source || v.doc}:${v.line}`;
      if (isPluginUrl(source) || isPluginUrl(String(v.blocked)) || (!source && isPluginUrl(String(v.doc)))) {
        const entry = `${v.disposition} ${v.directive}: ${v.blocked || 'inline'} at ${where.replace(targetOrigin, '')}`;
        if (v.script) inlineScripts.push({ text: String(v.script), entry });
        else cspViolations.push(entry);
      }
    });
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) => {
        const report = (window as unknown as { __rabCspViolation?: (v: Record<string, string | number>) => void })
          .__rabCspViolation;
        // the start of a blocked inline <script>'s text, to tell the product's own inline scripts from the plugin's
        const script = e.blockedURI === 'inline' && e.target instanceof HTMLScriptElement
          ? (e.target.textContent || '').trim().slice(0, 120)
          : '';
        report?.({
          script,
          directive: e.effectiveDirective,
          blocked: e.blockedURI,
          source: e.sourceFile,
          line: e.lineNumber,
          doc: e.documentURI,
          disposition: e.disposition,
        });
      });
    });

    // Errors the plugin's scripts log (AngularJS reports the exceptions it catches this way, not as page errors).
    // Failed requests are the response gate's, with its allow-list; blocked scripts the CSP gate's.
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (text.startsWith('Failed to load resource') || text.includes('Content Security Policy')) return;
      const { url, lineNumber } = msg.location();
      if (!isPluginUrl(url || '')) return;
      consoleErrors.push(`${text.split('\n')[0]} (${(url || '').replace(targetOrigin, '')}:${lineNumber})`);
    });

    page.on('response', (res) => {
      if (res.status() < 400) return;
      const url = res.url();
      if (res.status() >= 500 && /\/rest\/wrm\/2\.0\/resources/.test(url)) wrmFailures.push(Date.now());
      if (!isPluginUrl(url)) return;
      if (/op=no\.such(%3A|:)module/i.test(url) || /rest-api-browser-start/.test(url)) return;
      if (res.status() === 409 && /\/catalog\/started/.test(url)) return;
      // the catalog moved on between its summary and its index (a node reading modules that started): the page asks
      // for the summary again, by design
      if (res.status() === 404 && /\/catalog\/index\//.test(url)) return;
      failedRequests.push(`${res.status()} ${url}`);
    });

    await use(page);

    // The product puts inline scripts of its own into every page, the plugin's included: an admin's Custom HTML or
    // announcement banner, another app's decorator. Such a script is not the plugin's when the product's dashboard
    // carries it too (the plugin's own pages have none: a unit test keeps them out of its templates).
    if (inlineScripts.length > 0) {
      const dashboard = cfg.product.url(cfg.product.id === 'jira' ? '/secure/Dashboard.jspa' : '/dashboard.action');
      const auth = workerCookies.length > 0 ? {} : { headers: { authorization: cfg.authHeader } };
      const res = await context.request.get(dashboard, auth).catch(() => null);
      // the parser turns CRLF into LF in a script's text; a textarea's Custom HTML is often saved with CRLF
      const productHtml = res?.ok() ? (await res.text()).replace(/\r\n?/g, '\n') : '';
      for (const s of inlineScripts) {
        if (!productHtml.includes(s.text)) cspViolations.push(s.entry);
      }
    }
    for (const at of bareResponseErrors) {
      if (!wrmFailures.some((failedAt) => Math.abs(failedAt - at) < 5_000)) exceptions.push('Response');
    }
    expect(exceptions, 'uncaught plugin JS exceptions').toEqual([]);
    expect(failedRequests, 'unexpected plugin HTTP >= 400 responses').toEqual([]);
    expect(cspViolations, 'Content Security Policy violations on plugin pages or by plugin assets').toEqual([]);
    expect(consoleErrors, "console errors from the plugin's scripts").toEqual([]);
  },
});

export { expect };
