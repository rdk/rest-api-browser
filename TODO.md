# TODO

The short list: one line per item, the details in [`docs/todo/`](docs/todo/). How to add, start and finish an item:
[docs/todo/README.md](docs/todo/README.md).

## Next

_None right now._

## Later

- [ ] [The catalog notices modules that started later](docs/todo/catalog-notices-started-modules.md) — on a freshly started cluster node most modules stay "not started" in the catalog after traffic has started them, so users, agents and the live checks miss their operations.
- [ ] [Request log lines from another cluster node](docs/todo/cluster-request-log.md) — clients without the session cookie, and failovers, get `known: false` and no lines when the log is read on another node.
