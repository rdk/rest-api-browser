# Guidelines

Rules for changing the plugin, most of them learned from bugs that reviews found. Each rule has a test, a shared
helper or a CSS token behind it; use those rather than solving the same problem again.

## Code layout

- Logic that can be pure goes into `src/main/frontend/src/core/` or `src/main/frontend/src/lib/` with a unit test (vitest); `ui/` renders it. A fix
  gets a test that fails without it: a unit test or a Playwright spec (`src/test/product/e2e-mock/` for offline UI
  behaviour and `src/test/product/e2e/` for real Jira/Confluence behaviour, following
  [PLAYWRIGHT-GUIDELINES.md](PLAYWRIGHT-GUIDELINES.md)). The zero-dependency CDP scripts
  ([ui.js](../src/test/product/ui.js), [ui_next.js](../src/test/product/ui_next.js)) are frozen as emergency fallbacks
  for npm-free hosts; do not duplicate new test assertions into them.
- What a tab shows, copies and downloads comes from one function (`textOf` and `downloadOf` in
  `core/responseviews.ts`), so the three never differ. Credentials stay masked there unless the user reveals them.
- Formatting a large answer must not freeze the page: line models are built as time-sliced jobs (`Job<T>` in
  `lib/json-lines`, about 8 ms a slice, synchronous below 512 KiB) and show their progress; no Web Worker.

## State, effects, listeners

- A promise that resolves after the component is gone must not set state or start timers: use a live flag, or
  `useFlash` in `bits.tsx` for the short "Copied" and "Failed" states (`CopyButton` for every copy, `useBusyFlash` with
  `BusyButton` for every save). Nor does it copy or download: the click was for what the user saw then (`useLive`
  before a clipboard write or `download()`).
- Every `document` listener is removed in a cleanup, including those added during a drag: keep the detach function in a
  ref and call it on unmount.
- A component that keeps local state (a filter, a fold) gets a `key` when what it shows changes: two pages with the
  same component in the same place otherwise share the state.
- Effects list everything they read, or read it through a ref on purpose. Values the first paint needs (skin, colour
  mode, layout) are read synchronously in `useState` initialisers, not in an effect.
- An action a user can repeat runs once at a time (one promise per id, `CatalogStore.startModule`), and a wait follows
  the thing itself (that module's entry) against a real-time deadline, never a global flag such as `complete`.
  Nothing restarts a stopped store.
- A pending timer cleared because the data changed takes its guard with it, or is scheduled again (the list's card
  after its rows change); a guard left behind blocks the next attempt.

## Keyboard, focus, accessibility

- One owner per key: lists, find boxes and menus leave modified keys (Ctrl, Cmd, Alt) alone unless their shortcut uses
  them. Ctrl+Enter sends the request from anywhere.
- Escape closes the innermost thing first: an open menu or tooltip, then the text of a search box, then a running
  request, then a box on the whole screen. Whatever handles it stops it (capture phase on `document` for menus and
  tooltips), and a search box clears itself explicitly; browsers differ there.
- What an overlay covers is `inert`, and what is covered takes no keys (a pinned tooltip lets go). A tooltip can be
  dismissed with Escape. Rich tooltips use `useTip` (`bits.tsx`): pinnable, shown on hover or `:focus-visible` (not a
  click), never inside a live region. A list has one tab stop (roving `tabIndex`, kept rendered while the list scrolls), the
  keyboard's position follows the focus, and rows have stable keys (`keyOf`), so the focus stays on its row when
  rows are added above it.
- What runs as the pointer moves (`mouseover`, `mousemove`) reads its own target and module state only (`pinnedKind`,
  `isClassCardShown`): no search of the page, which costs milliseconds on a long log, and no measuring until something
  shows. A long list is virtualized (`VirtualList`) or lets the browser skip what is off screen
  (`content-visibility: auto`, like the Log tab's entries).
- Every control has an accessible name: `aria-label` when its label is in another cell. Tabs point to their panel
  (`Tabs` with `panelId`), separators have `aria-valuemin` and `aria-valuemax`, outcomes are in a live region.

## Data from the server and from links

- JSON is never round-tripped through `JSON.parse` for display, copy or format: big numbers and duplicate keys
  change. Use `formatJson` and `buildLines` (`lib/json-lines/index.ts`).
- Downloads save the bytes as received. Text is decoded with the response's charset.
- Dictionaries built from URL input are null-prototype objects (`?toString=1` must not throw). A URL from a
  plugin descriptor is a link only when it is http(s) (`safeHref`).
- Validation and request building agree on what is sent (whitespace, required values), and only declared parameters
  are sent. A URL kept for later (history) is built from the template (`historyUrl`), never by searching the built
  URL for a value.
- Pointer handlers start a drag on the primary button only, and one drag at a time.
- A failed module, a module left out on purpose (`excluded`, `rest-v1`) and one waiting to start look different: one
  classifier, `moduleReason` in `core/explain.ts`, gives the kind; every explanation shown lives there.
- An endpoint any licensed user may call is cheap and narrow: it checks first (does the module run now?) and then does
  only what was asked; it never reuses an administrator's operation that rebuilds or invalidates for everyone.

## Secrets

- Header names: one rule of whole words plus run-together endings (HTTP/2 lowercases `X-AccessToken` to one word),
  the same in `EchoResource.secret` and `lib/http-redact/redact.ts` (`isCredentialHeader`). Change both together, with their tests.
- Parameter names: a narrow list, so that `pageToken` or `author` are still stored. Request bodies are stored with
  secret values removed (any JSON value, a form field), or not at all when they cannot be read and look secret.
  History is kept per user.
- What history writes in place of a secret (`PLACEHOLDER`, "(hidden)") is never sent as a value: an entry records the
  names of what it left out (`leftOut`), a form restored from it carries them (`restoredForm`), shows what is still
  missing (`stillLeftOut`), and `tryBuild` refuses while the body holds a placeholder. Typed by hand into a form that
  was not restored, the same text is a value.

## CSS and skins

- Colours come from tokens (`--rab-*`, defined from `--ds-*` with fallbacks). Literal colours appear only in token
  definitions.
- A skin's rule (`html .rab-n[data-skin=…]`, 0,2,1) beats the base dark theme (`[data-color-mode="dark"] .rab-n`,
  0,2,0). So every token a skin sets for light mode gets a dark value in the skin's dark block, unless it is built
  from tokens that switch by themselves.
- Text on a bold fill keeps 4.5:1 at both ends of its gradient. In dark mode the product's bold fills are light: pair
  them with `--ds-text-inverse`.
- A detail one skin wants different becomes a token with the old value as its fallback (`--rab-spinner-accent`,
  `--rab-grad-side-head`), not an override per skin.
- Two rules with the same specificity: the later one wins. Prefer a more specific selector to relying on order.
  Delete the rules a restyle replaces (for example `lozenges.css` replaced the old `.rab-n-tag` rules).
- The same control looks and behaves the same everywhere: all copy buttons show done and failed, every icon in a
  toolbar is a `.rab-n-tool`, every count goes through `plural()`. A state class (done, failed, on) beats `:hover`:
  the pointer is still on the button that was just clicked.
- The list's module headers are tree nodes (a chevron that turns, an icon in the module's kind colour, the path, a
  plain count), not filled bands: most rows of a folded list are headers, and fills turn it into a block of colour.
- Check a visual change in all three skins, in light and dark (`ui_next.js` switches them), at a narrow width.

## Before a commit

- **Fast default (everyday commits)** — run only the suite covering the files you changed:
  - Frontend / Playwright files: `cd src/main/frontend && npm run lint:all && npx tsc --noEmit -p . && npx vitest run` (plus `cd src/test/product && npm run typecheck` if touching E2E tests).
  - Java files: `mvn -q -B test-compile -Dskip.npm -Dskip.installnodenpm && mvn -q -B surefire:test`.
  - Python CLI: `python -B -m unittest discover -s client -v`.
- **Before a release or cross-layer / dependency upgrade**:
  Run `mvn -B package`, `cd src/test/product && npm run typecheck && npm run test:mock`, and real Jira/Confluence checks (`src/test/product/e2e/`, `smoke.py`, and `mcp_pat_check.py`, see [PLAYWRIGHT-GUIDELINES.md](PLAYWRIGHT-GUIDELINES.md) and [src/test/product/README.md](../src/test/product/README.md)). During feature iteration on a live product, prefer targeted `npx playwright test -g "<spec>"`.
