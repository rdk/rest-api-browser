# Log tab with the request's own log lines

Status: next · Area: backend, new UI · Effort: L (1–2 weeks) · Added: 2026-12-10

## Goal

A **Log** tab in the response panel follows the product's application log while the request runs and shortly
after, and shows only the lines that belong to that request: what the endpoint and the apps it called logged,
warnings and stack traces included. For system administrators.

## Why

Requested by the maintainer (2026-12-10). When an endpoint answers 500 or behaves oddly, the explanation is usually
in `atlassian-jira.log` or `atlassian-confluence.log` on the node that served it, mixed with everything else the
instance logs. Today the plugin cannot read logs at all, and finding the right lines by hand means file access to the
node, the right node in a cluster, and matching by time.

## Approach

1. **Tag the request**: the UI sends a random `X-RAB-Request-Id` header with each request. A servlet filter of the
   plugin (`<servlet-filter>`, location before-dispatch, sysadmin requests only, a no-op without the header) records
   the ID with the thread name, node, URL and start and end time in a small bounded in-memory map (a few minutes, a
   few hundred entries).
2. **Find the log**: the application log of the product on this node: from the logging configuration's file
   appenders when the host exposes them, else the known places (Jira `<local home>/log/atlassian-jira.log`,
   Confluence `<local home>/logs/atlassian-confluence.log`).
3. **Read it**: `GET /rest/restbrowser/1/log?request=<id>&after=<offset>` (`@SystemAdminOnly`, `no-store`). It reads
   from the file length recorded when the request started (and the rotated file if it rolled over), keeps the lines
   of the request's thread between its start and end (continuation lines and stack traces with them), and returns
   them with the next offset. It never scans the whole file, and returns at most a few hundred KiB per call.
4. **Narrow further when the product helps**: Jira's log lines carry the request ID that its `X-AREQUESTID` response
   header names; match on it when present (it also catches lines logged after the response).
5. **UI**: `ui/response/LogView.tsx` polls every second while the tab is open, until a few seconds after the answer;
   the levels coloured, a level filter, find, Copy and Download.
6. **Secrets**: redact what looks like tokens, passwords and `Authorization` values in the returned lines.

## Risks and open questions

- **Cluster**: the log is per node. The log call must reach the node that served the request (same session, so the
  same node behind a sticky balancer); the endpoint checks the recorded node and says so when it is another one.
- **Thread matching misses** work done on other threads (async executors, scheduled jobs the request started). The
  request ID (step 4) helps on Jira; on Confluence check what its log lines carry (a trace ID?) before relying on it.
- **Log pattern**: thread names must be in the lines; both products' default patterns have them, a customised
  pattern may not. Say so in the tab when no line matches the format.
- **OSGi**: reading the logging configuration may need host packages the plugin does not import; the fallback paths
  must be enough.
- **Security review**: logs hold other users' data. Sysadmin only, the request's own lines only, redaction, no
  caching; the filter must not change requests in any way.
- Check first whether Live Scalpel's traces already capture log events per request; if so, link to them rather than
  build a second mechanism.

## Done when

- Unit tests: line grouping with stack traces, thread and time filtering, rotation, offsets, redaction, the bounded
  map.
- `smoke.py` sends a tagged request that logs a known line (an echo-style test endpoint) and finds exactly it.
- The product Playwright suite opens the tab after a request on Jira and Confluence, including a two-node Jira.
