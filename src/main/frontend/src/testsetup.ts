import { afterEach, vi } from 'vitest';
import { clearDetails } from './core/details';
import { clearEscapeStack } from './lib/overlay';

// The test files share one module graph (vitest.config.ts: isolate off, for speed): what a test leaves behind in
// module state is reset here, after every test of every file, so no test depends on the order the files ran in.
afterEach(() => {
  vi.useRealTimers();
  clearDetails();
  clearEscapeStack();
});
