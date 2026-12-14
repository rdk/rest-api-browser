import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  test: {
    // One module graph for all the test files: about 4 s instead of 7 for the suite. What tests leave behind is
    // reset after each one: stubbed globals and spies here, the app's module state in src/testsetup.ts.
    isolate: false,
    unstubGlobals: true,
    restoreMocks: true,
    setupFiles: ['src/testsetup.ts'],
  },
});
