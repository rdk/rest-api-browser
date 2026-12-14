# Request log lines from another cluster node

Status: limitation · Area: backend, Log tab, CLI · Effort: M (3–4 days) · Added: 2026-12-11

**Not planned** (decided 2026-12-12): the gap is accepted, because the browser and `rab.py log --get` follow the
request's node through the session cookie. The design below is worked out, should the gap start to hurt.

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
- `rab.py` keeps the session cookies within one run, so `rab.py log --get` (the request and its log in one run)
  follows the request too. Each run starts without cookies, so `rab.py log --request <id>` for a request sent
  earlier reaches whichever node the load balancer picks.

What is still missing: clients that keep no cookies (curl, MCP clients with a token, separate `rab.py` runs), a node
that failed over between the request and the log call, and load balancers set to pin by something other than the
cookies we keep. The user then gets a warning with no lines.

## Approach

The node that served a request publishes its lines to the shared home, and any node reads them from there.

1. **Writing, on the serving node.** When a tagged request ends (`RequestLogFilter`'s `finally`, after
   `RequestLogRegistry.end`), queue a job on one background thread with a bounded queue: never on the request thread,
   since the shared home is often network storage, and a full queue drops the job. The job:
   - waits out the window in which the request's lines may still arrive (`LogResource.GRACE_MS` plus
     `LogLines.SLACK_MS`);
   - reads them with exactly what `GET /log` does today (`LogTail.read`, `LogLines.group`, `LogLines.matches`,
     `LogLines.redact`), moved out of `LogResource` into one reader class that both use;
   - writes `<shared home>/rest-api-browser/request-log/<id>.json` (node id, `matchedBy`, file name, `done`, the
     entries) to a temporary file, then renames it, so a reader never sees half a file. The first request with an id
     wins (a rename that does not replace), as `RequestLogRegistry.start` does on one node, so a request with copied
     headers cannot replace the file.
   - A tiny file written by the same thread when the request starts lets the other node answer "running on node X,
     its lines come when it ends" instead of "unknown".
   - Only on a cluster (`ClusterInfoCollector`) with a shared home (SAL's `getSharedHomeDirectory`, as
     `EnvironmentInspector` reads it); standalone instances do not change. Only for requests carrying
     `X-RAB-Request-Id` from a system administrator, the same as today. A system property turns it off.
2. **Reading, in `LogResource`.** When this node served the request, nothing changes. Otherwise read the shared file
   and answer with its entries, `node` (this node) and a new `servedBy` (the node that wrote them); `after` then
   counts entries, as there is no file offset. With no file yet, answer `done: false` rather than `known: false`: the
   Log tab and `rab.py log` keep asking for about 20 seconds, which covers the wait for late lines and network storage
   that shows a new file on another node a few seconds late.
3. **Cleanup.** Each write deletes files older than 10 minutes (`RequestLogRegistry.TTL_MS`), and caps them at 500
   files, 512 KiB each and about 50 MiB in all, oldest first (without the total cap the worst case is 250 MiB). The
   ids are already checked (`[A-Za-z0-9-]{8,64}`), so a file name cannot leave the folder.
4. **The rest.** The Log tab drops its mismatch banner (`nodeMismatch` in `src/main/frontend/src/core/requestlog.ts`)
   when the lines come with `servedBy`, and names the node that wrote them; `rab.py log` prints the same; the `/log`
   row in [AGENT-API.md](../AGENT-API.md), `llms.txt` and the playbook say so.

Rough plan: a day for the shared reader, the writer and their tests; a day for `/log`, the Log tab, `rab.py` and the
docs; a day to prove it on two-node Jira and Confluence clusters; the rest for what the live clusters show.

## Risks and open questions

- Log lines, though redacted, land on shared storage for up to 10 minutes: accepted by the maintainer (2026-12-12),
  so the feature can be on by default, with a system property to turn it off.
- Lines a request writes more than a few seconds after it ends do not reach the other node (the same cut-off as
  `GET /log` on the serving node), and a long request's lines reach it only once the request ends.
- The shared home is often on network storage: the write must stay off the request thread and must not slow the
  request down.
- Alternatives that were set aside: cluster messages (Jira's `ClusterMessagingService` and Confluence's cluster events
  carry no answer back), and calling the other node over HTTP (it needs the node's internal address and would pass
  the administrator's credentials between nodes).

## Done when

- Unit tests cover the writer and the reader with a temporary shared home: written once, read from another
  "node", expired after 10 minutes, capped.
- Unit tests also cover: the first writer wins, a half-written file is never read, a bad id is refused, the total
  cap holds, and `LogResource` falls back to the shared file; Vitest covers the banner and the retries.
- On a two-node cluster, a request served by one node shows its lines when `/log` is asked on the other, in the
  Log tab and in `rab.py log`. A local two-node cluster is not practical: prove it on a shared one, a tagged GET
  pinned to one node and `/log` pinned to the other (the plugin then writes its file to that instance's shared home).
