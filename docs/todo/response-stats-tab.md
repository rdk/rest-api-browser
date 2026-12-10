# Stats tab first in the response panel

Status: next · Area: new UI · Effort: M (2 days) · Added: 2026-12-10

## Goal

The response panel opens on a new tab bar, **Stats · Reply · Raw · Request · Log · Export**, and its first tab,
**Stats**, sums up the exchange on one screen: the status and what it means, how long it took and where the time
went, how big the request and the answer were, which node answered, and the response's headers.

## Why

Requested by the maintainer (2026-12-10). Today the panel has *Pretty*, *Raw*, *Response headers (N)* and
*Request headers* (`src/main/frontend/src/ui/Response.tsx`); the status, time and size are three chips in the status
line, and the node, request ID, caching and compression have to be read out of the headers.

This item sets up the new tab bar; [response-reply-raw](response-reply-raw.md),
[response-request-tab](response-request-tab.md), [response-export-tab](response-export-tab.md) and
[response-log-tab](response-log-tab.md) fill the other tabs.

## Approach

1. `ResponseViewKind` (`src/main/frontend/src/core/responsetext.ts`) becomes
   `'stats' | 'reply' | 'raw' | 'request' | 'log' | 'export'`; *Response headers* moves into Stats, *Request headers*
   into Request. A tab not built yet stays hidden, so each item can ship alone.
2. A pure `core/responsestats.ts` (with a unit test) derives the facts from the `RunResult`:
   - status, its text and meaning (reuse `core/explain.ts`), session expired, error;
   - total time (`durationMs`) and, from the Resource Timing entry of the request's URL
     (`performance.getEntriesByName`), queueing, connection, waiting for the first byte (TTFB) and download, plus any
     `Server-Timing` header;
   - sizes: request body, response as read, as transferred (compression ratio from `encodedBodySize` /
     `decodedBodySize`), truncated at the 20 MiB read cap or not;
   - server: node (`X-ANODEID`, `X-Confluence-Cluster-Node`), the product's request ID (`X-AREQUESTID` on Jira),
     redirects, caching (`Cache-Control`, `ETag`, `Age`), content type and charset;
   - body shape for JSON: top-level type, item or key count, depth, lines.
3. `ui/response/StatsView.tsx` renders it as compact cards, then the response headers table (today's
   `ResponseHeadersView`, important ones first).
4. Which tab opens after Send: the last one chosen in this session, **Reply** at first.

## Risks and open questions

- The Resource Timing buffer (250 entries by default) fills up with the catalog's and WADLs' requests: raise it
  (`performance.setResourceTimingBufferSize`) or clear it before each send, or the breakdown goes missing.
- Default tab after Send: Reply (proposed above) or Stats? Stats first in the bar was asked for; opening on it every
  time would add a click to the most common case.

## Done when

- `responsestats.test.ts` covers JSON, empty, binary, truncated, failed (status 0), redirected and clustered answers.
- `Response.test.tsx` checks the new tab order and that headers show in Stats.
- Mock E2E and the product Playwright suite pass on Jira and Confluence; `ui_next.js` is updated for the renamed
  tabs (it looks for "Response headers" and "Request headers" today).
