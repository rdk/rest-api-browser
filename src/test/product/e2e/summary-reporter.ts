import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { FullConfig, FullResult, Reporter, Suite } from '@playwright/test/reporter';

// One line at the end of a run and summary.json in the output directory (counts, and each failed test's title,
// place and first error line): what check.sh, the shared-instance scripts and agents read instead of the report.
export default class SummaryReporter implements Reporter {
  private suite?: Suite;
  private outputDir = 'test-results';

  onBegin(config: FullConfig, suite: Suite): void {
    this.suite = suite;
    this.outputDir = config.projects[0]?.outputDir || this.outputDir;
  }

  printsToStdio(): boolean {
    return true;
  }

  onEnd(result: FullResult): void {
    const tests = this.suite?.allTests() || [];
    const count = (outcome: string) => tests.filter((t) => t.outcome() === outcome).length;
    const failures = tests
      .filter((t) => t.outcome() === 'unexpected')
      .map((t) => {
        const last = t.results[t.results.length - 1];
        const message = stripVTControlCharacters(last?.errors[0]?.message || last?.status || '');
        return {
          title: t.titlePath().filter(Boolean).slice(1).join(' > '),
          location: `${path.basename(t.location.file)}:${t.location.line}`,
          error: message.split('\n').find((l) => l.trim()) || '',
        };
      });
    const summary = {
      status: result.status,
      seconds: Math.round(result.duration / 100) / 10,
      passed: count('expected'),
      failed: count('unexpected'),
      flaky: count('flaky'),
      skipped: count('skipped'),
      failures,
    };
    fs.mkdirSync(this.outputDir, { recursive: true });
    const file = path.join(this.outputDir, 'summary.json');
    fs.writeFileSync(file, `${JSON.stringify(summary, null, 1)}\n`);
    console.log(
      `summary: ${summary.passed} passed, ${summary.failed} failed, ${summary.flaky} flaky, ${summary.skipped} skipped ` +
        `(${summary.seconds}s) -> ${path.relative(process.cwd(), file)}`,
    );
  }
}
