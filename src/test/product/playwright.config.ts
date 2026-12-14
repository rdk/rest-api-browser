import fs from 'node:fs';
import { defineConfig } from '@playwright/test';

const PRODUCT_URLS: Record<string, string> = {
  jira: 'http://localhost:2992/jira',
  confluence: 'http://localhost:1992/confluence',
};

const BROWSER_CANDIDATES = [
  process.env.RAB_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/microsoft-edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((p): p is string => Boolean(p));

const productId = (process.env.RAB_PRODUCT || 'jira').toLowerCase();
const baseUrl = (process.env.RAB_URL || PRODUCT_URLS[productId] || PRODUCT_URLS.jira).replace(/\/+$/, '');
const headed = /^(1|true|yes)$/i.test(process.env.RAB_HEADED || '');
const extraArgs = (process.env.RAB_BROWSER_ARGS || '').split(/\s+/).filter(Boolean);
const executablePath = BROWSER_CANDIDATES.find((p) => fs.existsSync(p));
// Three workers on a local product.sh instance (each logs in once; the specs only read); one on any other host, which
// other people use.
const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(baseUrl);
const workers = Number(process.env.RAB_WORKERS) || (isLocal ? 3 : 1);
// RAB_REPORTER: list (default), line or dot for shorter output; the summary reporter adds one line and summary.json.
// RAB_OUTPUT_DIR / RAB_REPORT_DIR: a folder per run, so that check.sh can run two products side by side.
const outputDir = process.env.RAB_OUTPUT_DIR || 'test-results';

export default defineConfig({
  testDir: './e2e',
  workers,
  retries: 0,
  // A test.only left in a spec would make CI run that test alone and pass.
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [
    [process.env.RAB_REPORTER || 'list'],
    ['html', { open: 'never', outputFolder: process.env.RAB_REPORT_DIR || 'playwright-report' }],
    ['./e2e/summary-reporter.ts'],
  ],
  outputDir,
  use: {
    baseURL: baseUrl,
    viewport: { width: 1500, height: 1000 },
    ignoreHTTPSErrors: true,
    acceptDownloads: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    headless: !headed,
    ...(executablePath ? {} : { channel: 'chrome' }),
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      ...(extraArgs.length ? { args: extraArgs } : {}),
    },
  },
});
