import { render } from 'preact';
import { act } from 'preact/test-utils';

/**
 * Unmounts what a test rendered into `document.body` and runs the effect cleanups now. Preact 11 runs an unmounted
 * component's cleanups after the next frame; outside `act()` they can run after the test file's jsdom is gone and
 * throw "document is not defined" (a `document` listener removed in a cleanup).
 */
export function unmountAll(): void {
  act(() => render(null, document.body));
}
