# Request log lines from another cluster node

Status: later · Area: backend, Log tab, CLI · Effort: M (3–4 days) · Added: 2026-12-11

## Goal

On a cluster, the Log tab, `GET /log` and `rab.py log` show a request's log lines whichever node the log is read on,
not only on the node that served the request.

## Why

Each node writes its own application log, and `RequestLogRegistry` is in memory on the node that served the request.
When `/log` reaches another node, the answer is `known: false` with no lines. What covers it today:

- Data Center load balancers must keep a session on one node, so the browser's log calls usually reach the node
  that served the request.
- The UI compares the node in the response headers (`X-ANODEID`, `X-Confluence-Cluster-Node`) with the answer's
  `node`, and says so when they differ (`nodeMismatch` in `src/main/frontend/src/core/requestlog.ts`).
- `rab.py` keeps the session cookies, so its log calls follow the request too.

What is still missing: clients that keep no cookies (curl, MCP clients with a token), a node that failed over between
the request and the log call, and load balancers set to pin by something other than the cookies we keep. The user
then gets a warning with no lines.

## Approach

1. When a tagged request ends, the node that served it keeps reading its log for the slack window (`LogLines.SLACK_MS`)
   and writes the matched, already redacted entries to one file under the shared home
   (`<shared home>/rest-api-browser/request-log/<id>.json`), together with its node id, `matchedBy` and `done`.
   Only for requests carrying `X-RAB-Request-Id` from a system administrator, the same as today.
2. In `LogResource`, when the registry does not know the id and the instance is clustered, read that file instead,
   and say which node wrote it (`node`, plus `servedBy`).
3. Delete files older than 10 minutes, matching the registry's lifetime, and cap their number and size (500 requests,
   512 KiB each).
4. Update the `/log` row in [AGENT-API.md](../AGENT-API.md), the Log tab's mismatch banner (drop it when the lines
   came from the shared home), `rab.py log`, and the tests.

## Risks and open questions

- Log lines, though redacted, land on shared storage for up to 10 minutes. Decide whether that is acceptable, or keep
  the feature behind a system property that is off by default.
- The shared home is often on network storage: the write must stay off the request thread and must not slow the
  request down.
- Alternatives that were set aside: cluster messages (Jira's `ClusterMessagingService` and Confluence's cluster events
  carry no answer back), and calling the other node over HTTP (it needs the node's internal address and would pass
  the administrator's credentials between nodes).

## Done when

- Unit tests cover the writer and the reader with a temporary shared home: written once, read from another
  "node", expired after 10 minutes, capped.
- On a two-node cluster, a request served by one node shows its lines when `/log` is asked on the other, in the
  Log tab and in `rab.py log`.
