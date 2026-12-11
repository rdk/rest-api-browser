# The catalog notices modules that started later

Status: later · Area: catalog, backend, new UI, tests · Effort: M (2–3 days) · Added: 2026-12-11

## Goal

On a cluster node that has just started, the catalog shows a REST module's operations once traffic has started the
module, within about a minute, without anyone clicking "start".

## Why

Jira 11, like Confluence, starts a REST module's Jersey application on the node's first request to it. The catalog
reads every module when it is built and marks the ones not running yet as `not-started`. It reads such a module again
only when someone clicks it (`POST /catalog/started?module=`), or when the catalog is rebuilt.

Seen on 2026-12-11, after a two-node Jira was restarted and the plugin was installed on it: the freshly started node
had 202 of 209 modules `not-started`, Jira's own `api/2` among them. Its catalog listed 942 operations, against 8,338
on the node that had served traffic all along. `smoke.py`'s fetch of every WADL did not change that. On Confluence's
nodes it was 787 and 959 operations against 2,625 when warm.

What users and checks then get:
- A user on that node sees most modules as "not started · click to start", even after other traffic has started them.
- A Playwright run that lands on that node fails every test that looks for `api/2/serverInfo` (8 of 17 tests that day).
- An agent's `search_operations` finds nothing for modules the node is actually serving.

## Approach

1. `CatalogService` (`src/main/java/com/atlassian/labs/restbrowser/catalog/CatalogService.java`): a sweep of the modules still waiting. When
   `current()` serves a complete snapshot that has `not-started` modules, and the last sweep is more than 30 s old,
   queue one sweep on the catalog's executor, never in the request's thread.
   - For each waiting module, `JerseyModelSource.started(module)` (a reflective read of its servlet container) says
     whether it runs now.
   - Each one that does goes through the existing `readOne(moduleId)`, which describes it and publishes a new snapshot
     with a new hash.
   - Keep the existing guards: `startedReads` (no double reads), the `not-startable` TTL, and the interruption on
     `destroy()`.
   - Don't call `discovery.discover()` while holding a monitor that `destroy()` needs (a suspect from 2026-12-10, not
     proven).
2. The new UI's `CatalogStore` (`src/main/frontend/src/core/catalog.ts`) polls only while the catalog is incomplete.
   Also poll slowly, about every 60 s while the tab is visible, while some modules wait to start, so an open page
   picks up what the sweep read.
3. `llms.txt` (`LlmsTxtServlet`) and `docs/AGENT-API.md`: say that `not-started` modules are read again by themselves
   once they run, and that `POST /catalog/started` still does it at once.
4. The live Playwright suite: `openOperation` in `src/test/product/e2e/fixtures.ts` could click "start" on the
   operation's module when it waits. Then the suite passes on a cold node whatever the sweep's timing.

## Risks and open questions

- Cost of a sweep: about 200 reflective reads on a large Jira, every 30 s at most while modules wait, and only when
  someone reads the catalog. Measure on a large instance before choosing the interval.
- Modules that never start with a plain request (Confluence's `token-auth/*`) stay waiting: the sweep keeps checking
  them, and it should stay cheap.
- The sweep publishes snapshots while a build or a refresh queue runs (`stalePlugins`, `publishDone`). Keep a single
  writer, as `readOne` does today.
- Each node sweeps only its own modules: the nodes' catalogs still differ until traffic reaches both.

## Done when

- `CatalogServiceTest`:
  - a module that reports not started, then started, gets its operations and a new hash after a sweep;
  - no second sweep within the interval;
  - a sweep never runs in the calling thread.
- `catalog.test.ts`: the store polls while modules wait, and stops when none does.
- On a freshly restarted node of both products: after a request reaches a module, the catalog shows its operations
  within a minute without a click. `ui_next.js` and the Playwright suite pass there after `smoke.py`.
