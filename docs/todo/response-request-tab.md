# Request tab with everything that was sent

Status: next · Area: new UI · Effort: M (2–3 days) · Added: 2026-12-10

## Goal

A **Request** tab in the response panel shows the request that produced this answer, in one place and in the form
its type calls for: the method and full URL, path and query parameters as tables, form parameters as a table,
multipart parts with file names and sizes, or the JSON body formatted, then every header, the app's and those the
browser and proxies added.

## Why

Requested by the maintainer (2026-12-10). Today only the request's headers are shown, in the *Request headers* tab
(`RequestHeadersView` in `src/main/frontend/src/ui/response/HeadersView.tsx`, with the browser's own headers from
the echo resource). The parameters and the body that were sent are not kept with the answer at all: `RunResult`
(`src/main/frontend/src/core/responsetext.ts`) has the method, URL, the app's headers and the body's byte count only.
After the form is edited, nothing shows what produced the answer on screen.

## Approach

1. Keep a snapshot of the request with the result: `RunResult.request` with the path, query, header and form values
   as sent (from `RequestValues` and the operation), the content type, and the body: the JSON or text itself up to a
   cap (1 MiB), or for multipart the parts' names, file names, types and sizes, never the file contents.
2. A pure `core/requestview.ts` (unit tested) turns the snapshot into sections by type: URL (encoded and decoded),
   path parameters, query parameters, form parameters, multipart parts, body.
3. `ui/response/RequestView.tsx`: the sections, the JSON body in the Reply viewer
   ([response-reply-raw](response-reply-raw.md)), and today's headers view (app headers plus the echo's) at the end.
4. Secrets stay redacted as everywhere else: `Authorization`, cookies, tokens and anything the credential check of
   the history marks (`userstore.ts`).
5. Optional: the same view for a history entry (it keeps the values, not the body: say so).

## Risks and open questions

- Memory: a snapshot per result only while it is on screen; the history keeps what it keeps today.
- The browser's headers come from a second request to the echo resource; keep it lazy (only when the tab opens), as
  today.

## Done when

- `requestview.test.ts` covers GET with path and query parameters, form-urlencoded, multipart with a file, JSON body,
  and redaction.
- `Response.test.tsx` checks the tab replaces *Request headers*.
- Mock E2E checks a POST with a JSON body and a form POST; the product Playwright suite passes on both products.
