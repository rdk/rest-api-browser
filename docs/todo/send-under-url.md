# Send button under the URL

Status: next · Area: new UI · Effort: S (half a day) · Added: 2026-12-10

## Goal

The button that sends the request sits on its own line under the URL, so the URL gets the whole width of the
operation header and Send stays in the same place whatever the URL's length.

## Why

Requested by the maintainer (2026-12-10). Today Send (or Cancel while a request runs) is at the right end of the URL
bar, next to Copy URL (`.rab-n-urlbar` in `src/main/frontend/src/ui/operation/OperationHeader.tsx`): a long URL
pushes against it and is cut off sooner.

## Approach

1. In `OperationHeader.tsx`, keep `.rab-n-url-group` (the URL and Copy URL) as the URL bar's only content and move the
   Send / Cancel button into a new row under it (`.rab-n-sendbar`), left-aligned under the URL, with its shortcut
   (`Ctrl+Enter`) as quiet text beside it.
2. Keep everything that hangs on the button: `data-testid="send"`, the write and DELETE colours (`.write`,
   `.danger`), the warning icon, the tooltips, disabled with the reason while a value is missing, and Cancel in its
   place while running.
3. CSS in `src/main/frontend/src/ui/styles/operation.css`; check the narrow layout, the request maximized
   (whole-screen) mode and every skin in light and dark.

## Risks and open questions

- Left-aligned under the URL, or right-aligned under Copy URL? Left is closer to where the eye ends reading the URL's
  start; decide on a screenshot of both.
- The header grows by one row; check that the form and the response still fit on a 1366×768 screen.

## Done when

- `Operation.test.tsx` checks that Send renders under the URL bar, not inside it, and still sends with `Ctrl+Enter`.
- Playwright (mock and product) keep finding `send` and pass; `ui_next.js`'s contrast check of Send's text passes in
  each skin and mode.
- A new README screenshot if the header looks different enough.
