# Agent REST API & MCP Reference

REST API Browser exposes a scriptable REST API under `/rest/restbrowser/1`, machine-readable OpenAPI 3.1.0 documents, [`llmstxt.org`](https://llmstxt.org/) bootstrap guides, and a built-in strictly read-only Model Context Protocol (MCP) Streamable HTTP server.

All examples below use `https://example.invalid/jira` as the base URL.

## Discovery & Bootstrap

| Surface | URL | Auth | Purpose |
|---|---|---|---|
| Admin intro page | `/plugins/servlet/rest-api-browser/admin` | Admin / Sysadmin | Decorated administration landing page linked from Jira/Confluence admin menus: full-screen launch button, live agent URLs, MCP config, and copyable prompts. |
| Compact agent guide | `/plugins/servlet/rest-api-browser/llms.txt` | Optional (`@AnonymousSiteAccess`) | Concise entry point; returns generic relative URLs when anonymous, or instance product details + live catalog stats from `peek()` when logged in as a licensed user. |
| Full agent reference | `/plugins/servlet/rest-api-browser/llms-full.txt` | Optional (`@AnonymousSiteAccess`) | Extended guide with `curl` examples, MCP JSON config, `ETag` notes, and error recovery hints. |
| Self OpenAPI 3.1.0 | `/rest/restbrowser/1/openapi` (`/openapi.json`) | `@LicensedOnly` | OpenAPI 3.1.0 spec for REST API Browser's own endpoints (role-filtered to hide `/code/*` and `/catalog/refresh` from non-sysadmins; supports `ETag`). |
| Module OpenAPI 3.1.0 | `/rest/restbrowser/1/catalog/openapi?module={id}` | `@LicensedOnly` | On-demand OpenAPI 3.1.0 spec for any catalog REST module (adds DTO schemas when called by a sysadmin; supports `ETag`). |
| Built-in MCP server | `/rest/restbrowser/1/mcp` | `@LicensedOnly` | Streamable HTTP JSON-RPC 2.0 endpoint exposing `tools/*` (4 catalog / 21 sysadmin), `resources/*`, and `prompts/*`. |

> [!NOTE]
> Atlassian REST v2 runs Jersey's URI extension content negotiation (`UriConnegFilter`), stripping trailing `.json`. [`OpenApiResource.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/OpenApiResource.java) declares `@Path("/openapi")`, so both `/rest/restbrowser/1/openapi` and `/rest/restbrowser/1/openapi.json` resolve to it cleanly.

## Authentication, Roles & XSRF

- **Licensed users (`@LicensedOnly`)**: Catalog discovery (`/catalog`, `/catalog/operations`, `/catalog/resolve`, `/catalog/openapi`, `/catalog/index/*`, `/catalog/started`, `/openapi`, `/echo`) and the 4 catalog MCP tools. Unauthenticated calls return `401 login-required`; unlicensed accounts (such as service-desk portal users) return `403 licensed-user-required`.
- **System administrators (`@SystemAdminOnly`)**: Full catalog rebuild (`POST /catalog/refresh`), instance diagnostics (`GET /environment`), request log lines (`GET /log`), the UI reflection endpoints (`/catalog/details`, `/catalog/details/source`), all `/code/*` endpoints, and the 17 code-intelligence/environment MCP tools (21 total). Non-sysadmins receive `403 system-admin-only`.
- **Credentials**: Works with browser session cookies, HTTP Basic auth, or Jira/Confluence Personal Access Tokens (`Authorization: Bearer <token>`).
- **XSRF protection**: Browser/CLI `POST` calls to `/catalog/started`, `/catalog/refresh`, `/code/batch`, and `/code/context` require `X-Atlassian-Token: no-check`. `POST /mcp` is `@XsrfProtectionExcluded` so standard MCP clients work with `Authorization: Bearer <token>` alone; cross-origin cookie `POST` requests without `Authorization` or `X-Atlassian-Token: no-check` are rejected with `403 xsrf-check-failed`.
- **Disable decompilation**: Start the product with `-Drest.api.browser.decompile=false` if bytecode decompilation must be turned off globally.

## Catalog & OpenAPI Endpoints (`/rest/restbrowser/1`)

| Endpoint | Role | Params & Notes |
|---|---|---|
| `GET /catalog` | Licensed | Current `hash`, `complete`, `progress{done,total}`, product info, optional cluster `nodeId`, `sysadmin` & `liveScalpel` flags, and REST module states (`ok`, `pending`, `failed`). Pass `?format=brief` (with optional `top`) for plain-text triage output, or use `ETag` / `If-None-Match` (`304`) for JSON. |
| `GET /catalog/brief` | Licensed | Plain-text instance & catalog triage brief (`text/plain`; optional `top` module count, default `12`) showing product version, cluster node, catalog state, Live Scalpel availability, and top REST modules. Supports `ETag` / `304`. |
| `GET /catalog/operations` | Licensed | Server-side scored search & pagination across indexed operations: `q` (words; the first 16 different ones are used, any after them are ignored), `method`, `path` (case-insensitive substring of the full template path, a leading `/rest/` ignored; to match a concrete URL use `/catalog/resolve`), `module`, `plugin`, `access` (`anonymous`, `unlicensed`, `licensed`, `admin`, `sysadmin`), `deprecated` (`true`/`false`), `usesClass` (DTO/param type word-boundary filter), `limit` (`<= 200`), `offset`, `fields=compact|full`, `format=json|markdown`. Emits `X-Catalog-Hash`. |
| `GET /catalog/resolve` | Licensed | Matches a concrete URL (`?url=/rest/...` or full URL) plus optional `method` against JAX-RS URI templates; returns ranked candidate operations (`limit <= 25`) with extracted `pathParams` and `queryParams`. A template variable whose expression takes slashes (`{path: .+}`) may span segments anywhere in the path, `latest` matches a numeric version segment (`/rest/api/latest/...`), and `+` in a path segment stays a plus; the variables of one segment capture as in Jersey (`{a}-{b}` reads `x-y-z` as `x-y` and `z`). A path longer than 2,000 characters or with more than 64 segments (after `/rest/`, the query not counted) is refused: `400 url-too-long`, with both limits and the path's own numbers in `hint` (the `resolve_url` tool answers the same error). Supports `format=json|markdown`. |
| `GET /catalog/openapi` | Licensed | Exports OpenAPI 3.1.0 JSON for `?module={moduleId}`. Optional `includeSchemas=true|false` and `schemaDepth` (`<= 2` default; sysadmin only, capped at 60 operations for deep DTO schemas). Paths are written `{name}`, one entry per template whatever its handlers call the variables: a path parameter is written under the name its path entry uses, and `x-jaxrs-path` gives a handler's own template when the entry is not it (a regex dropped, variables named otherwise); when one module has two handlers for the same method and path (told apart by media type), the first is the operation and the others are listed in its `x-other-handlers`. Supports `ETag` / `If-None-Match`. |
| `GET /catalog/index/current` | Licensed | Streams the latest node-local operation index with `ETag` / `If-None-Match` and `X-Catalog-Hash`. |
| `GET /catalog/index/{hash}` | Licensed | Immutable operation index (`Cache-Control: private, max-age=31536000, immutable` when complete); returns `404 unknown-hash` with recovery hint if another node/rebuild moved ahead. |
| `POST /catalog/started?module={id}` | Licensed | Requires `X-Atlassian-Token: no-check`. Re-reads a single lazy Confluence/Jira module after a probe request initializes it (`200`, `202`, `204`, `404`, or `409 still-not-started`). Without it, a read of the catalog has the node look for waiting modules that traffic started (at most every 30 s) and read them in the background: they show on a later read. The answer about a module stands for 5 s: asking again in that time gets the same answer (`409 still-not-started` as a rule) without another look at the module, unless a build read it meanwhile. |
| `POST /catalog/refresh[?module={id}]` | Sysadmin | Requires `X-Atlassian-Token: no-check`. Triggers full or single-module catalog rebuild (`204`). |
| `GET /environment` | Sysadmin | Live node/cluster topology, product version/build, JVM/OS/heap telemetry, runtime plugin/bundle counts, filesystem paths, and Live Scalpel companion status (`?format=json\|markdown\|brief`; `brief` is ~6 lines of plain text, no-store). |
| `GET /log?request={id}&after={next}` | Sysadmin | Application log lines this node wrote while serving one request. Send the request as a system administrator with header `X-RAB-Request-Id: {id}` (`[A-Za-z0-9-]{8,64}`; the UI sends a random 32-hex id); a servlet filter notes the thread, log file and its length, and adds ` rab:{id}` to the thread's name while the request runs (put back afterwards), so the lines its thread writes name it. The answer has `request`, `node`, `known` (`false`: another node served it, or it is older than 10 minutes or 500 requests), `running`, `matchedBy` (`request-id`: Jira's `X-AREQUESTID`; `thread-tag`: the ` rab:{id}` in the thread's name, Confluence and the other products; `thread`: when the thread could not be renamed, its full name within ±1 s of the request, or the pooled thread's base name only while it ran and not on lines whose thread name shows another URL or another request's tag), `file`, `next`, `done`, `entries[{level,time,text}]` (credentials, cookies and tokens redacted; at most 500 a call, the rest from `next`; 512 KiB of log read) and `note`. Poll with `after={next}` until `done` (also done once the log is past the request's end). Follows a rollover: the original file is found by its identity among `<log>.1` … `.9`, then the new file is read from its start; a negative `next` is an offset in that new file, so pass `next` back exactly as received. If that new file rolls over too, it is read to its end where it went, and the answer is `done` with a `note`. Log path: the product's known application log under its home, or `-Drest.api.browser.log.file`. `Cache-Control: private, no-store`. |
| `GET /echo` | Licensed | Echoes request headers as seen by the server with credential headers redacted (`Authorization`, `Cookie`, token headers). |

## Code Intelligence & Decompilation Endpoints (`/rest/restbrowser/1/code/*`)

All `/code/*` endpoints require a **system administrator** (`@SystemAdminOnly`).

| Endpoint | Method | Params & Behavior |
|---|---|---|
| `/code/context` | `POST` | Requires `X-Atlassian-Token: no-check`. Accepts JSON `{"op":"..."}` or `{"url":"...","method":"..."}` plus `maxLines` (default `400`), `maxChars` (optional `200..200000` Markdown char budget, also accepted as query param), `schemaDepth` (`3`), `includeSchemas`, `includeImplementations`, `includeSource`, `lineNumbers`, `decompiler` (`vineflower`|`cfr`), `format` (`json`|`markdown`). Returns resolved operation summary, details, request/response DTO schemas, line-budgeted handler source, and OSGi implementations for injected fields in one call (the first six interface or abstract-typed fields, five implementations each, user-installed apps' bundles read first; a bundle's classes are read once for all the fields). A field of the wrong type answers `400 invalid-field` naming it (`250.0` counts as an integer). |
| `/code/operation` | `GET` | `op`, `scope` (`method`|`class`), `decompiler`, `view` (`compact`|`full`), `startLine`, `maxLines`, `lineNumbers`, `format` (`json`|`markdown`). Combines reflection details, OSGi bundle/plugin provenance, handler source, and bytecode `refs`. |
| `/code/class` | `GET` | `class` / `op`, `fromBundle`, `view` (`compact`|`full`), `outline` (`true`/`false` for bytecode `LineNumberTable` method ranges), `includeImplementations` (`true`/`false` + inline service hints on interfaces/abstract types), `format` (`json`|`markdown`). Reads fields, annotations, and enum constants without decompiling. `loadedFrom` (also on `/code/source`) says which copy runs as seen from `fromBundle`: `servedBy` (`bundle`, `host`, `jdk` or `unknown`) with `bundle{id,symbolicName,version}`, `location` (bundle location, `…!/META-INF/lib/x.jar` for an embedded jar, the host jar path or `jrt:/module`), `library{groupId,artifactId,version,from}` (`from` is `pom.properties`, `manifest`, `file-name`, `bundle` or `jdk`), `alsoCarriedBy{count,bundles[≤5],truncated}` (other bundles holding their own copy, as of the last minute, also on a cached answer; the look stops after 2 s, then `truncated` and there may be more), and `bytesFrom` plus `note` when the bytes shown come from another copy than the one that runs. The older string `origin`, `bundleId` and `bundle` fields stay. Supports `ETag`. |
| `/code/schema` | `GET` | `class` / `op`, `fromBundle`, `depth` (default `3`), `includeExample` (`true`/`false`), `format` (`json`|`markdown`). Synthesizes Draft 2020-12 JSON Schema + representative example payloads from DTO bytecode/reflection (request body + typed return DTOs). A nullable value is `"type": [X, "null"]`, and a nullable enum also lists `null` among its `enum` values. Supports `ETag`. |
| `/code/source` | `GET` | `class` / `op`, `method`, `scope` (`class`\|`method`), `decompiler` (`vineflower`\|`cfr`), `fromBundle`, `startLine`, `maxLines`, `includeMeta`, `lineNumbers`, `format` (`json`\|`text`\|`markdown`). For `scope=class` on Vineflower, includes `lineMap` (`[origLine, decompLine, ...]`) mapping bytecode lines to decompiled output; includes `warnings` and `decompilerFallback` hints on partial output; JSON includes `loadedFrom` (see `/code/class`). A `startLine` past the last line answers an empty `source` (`endLine` = `startLine - 1`; `totalLines` says how many there are). `scope=method` gives the overload whose parameter count matches when the handler is known (`op`), else every overload of that name, in both decompilers; a `method` the class does not declare is `404 method-not-found` with the declared names in `suggestions`; one it declares but the decompiled text does not show answers the whole class with `scope: class` and a `note`. A decompile has 45 s for the whole class: then `503 decompile-timeout` (with `decompilerFallback`). The decompiler is not stopped then and may still be running: until it ends, every new decompile of that class with that decompiler gets `decompile-timeout` at once, and if it finishes after all, the same request is then answered from the cache. Four decompiles run at a time, one per class and decompiler and at most three per decompiler, so the other decompiler always has a slot; when every slot open to a decompiler stays taken for 25 s the answer is `503 decompile-busy`, and its `hint` names the other one. `decompiler=cfr` with `scope=method` reads that method alone; Vineflower reads the whole class whatever the scope. A decompiler that produces nothing is `500 decompile-empty` with its `warnings` and `decompilerFallback`, not `class-not-found`. Supports `ETag`. |
| `/code/plugin` | `GET` | `key` (plugin key), `view` (`compact`\|`full`). Returns plugin metadata, dependencies, modules, and backing OSGi bundle details. Supports `ETag`. |
| `/code/plugins` | `GET` | `q`, `origin` (`product`\|`bundled`\|`user`), `enabled` (`true`\|`false`), `limit` (`100`, max `500`), `format` (`json`\|`markdown`). Lists installed plugins with origin, state, module counts, and backing OSGi bundle IDs. |
| `/code/filters` | `GET` | `url`, `plugin`, `q`, `includeRest` (`false`), `limit` (`100`, max `200`), `format` (`json`\|`markdown`). Lists enabled Atlassian servlet filters in execution order (`location` + `weight`), optionally matched against a request URL path without instantiating lazy filter modules. |
| `/code/resource` | `GET` | `bundleId` / `plugin`, `path`, `prefix`, `startLine`, `maxLines`, `lineNumbers`, `limit` (`100`), `format` (`json`|`text`|`markdown`). Lists or reads non-binary UTF-8 bundle entries (`atlassian-plugin.xml`, Spring XML, `.vm`, `.properties`) with traversal and binary guards. Supports `ETag`. |
| `/code/graph` | `GET` | `class` / `op`, `fromBundle`, `depth` (`1`), `maxNodes` (`30`), `preset=domain`, `edgeKinds` (`extends,implements,field,signature,body`), `includeJdk`, `excludeLibraries`, `packagePrefix`, `includeSources`, `decompiler`. BFS traversal across OSGi bundle wires with typed edge kinds. |
| `/code/implementations` | `GET` | `class` / `op`, `fromBundle`, `bundleId`, `plugin`, `includeAbstract`, `limit` (`30`). Finds live OSGi registered services and concrete bytecode subtypes in the bundles wired to the type's package (the system bundle's importers for a class the host application serves; every bundle for `java.*`) and in the bundles that register it, then in the bundles wired to the package of each subtype found on the way, so a subclass of an abstract class in another bundle is found. User-installed apps' bundles are read first; `scannedClasses` and `scannedBundles` say how much was read. `truncated` when the limit, 8,000 classes or 4 s cut it, then with a `hint` to narrow the scan by `plugin` or `bundleId`. |
| `/code/callers` | `GET` | `class`, optional `method`, `op`, `fromBundle`, `bundleId`, `plugin`, `packagePrefix`, `limit` (`50`). Scans the constant pools of the bundles wired to the target's package (the system bundle's importers for a class the host application serves; every bundle for `java.*` and for a host class whose package no bundle imports, such as a boot-delegated `sun.*` or `org.apache.xerces.*`), user-installed apps first. Reads at most 8,000 classes in 4 s: `truncated` then comes with a `hint` to narrow the scan. A `note` says what is read; classes in jars a bundle embeds (`META-INF/lib/*.jar`) are not. |
| `/code/listeners` | `GET` | `class` (the event) / `op`, `fromBundle`, `bundleId`, `plugin`, `packagePrefix`, `includeSupertypes` (`true`), `limit` (`50`). Classes with an `@EventListener` method (atlassian-event or Spring) whose one parameter is the event class or, with `includeSupertypes`, one of its supertypes (`java.lang.Object` included), and legacy `com.atlassian.event.EventListener` classes that name it as a class literal (in `getHandledEventClasses()`). Scans the bundles wired to those types' packages (those using atlassian-event first), without loading or decompiling. Answers `event`, `eventTypes`, `results[{class, bundleId, bundle, plugin, methods[{method, event, via}]}]`, `scannedClasses`, `scannedBundles`, `truncated` (then a `hint`) and a `note`: listeners inside the host application itself, and listeners registered at runtime without an annotation, are not listed. |
| `/code/package` | `GET` | `name` (a package; `com.x.*` accepted), `fromBundle`, `limit` (`100`, at most 500 class names). One package from the OSGi wiring, no class loading: `exporters[{bundleId, bundle, plugin, version, host, importers, importedBy[], library}]` (`host`: the system bundle, i.e. the host application, exports it), `privateCopies{count, bundles[{bundleId, bundle, plugin, classes, shadowed}]}` (bundles that hold the classes without exporting them; `shadowed`: it imports the package anyway), `fromBundle{sees, provider, version, note}` (`imports`, `exports`, `private`, `jdk` or `none`), and `classes{from, library, count, names, truncated}`: the top-level classes of the copy `fromBundle` sees, else of the export most bundles use (from the host's jar when the host provides it). `400 invalid-package` for anything but a package name. |
| `/code/grep` | `GET` | `q`, `bundleId`, `plugin`, `packagePrefix`, `caseSensitive`, `includeUtf8`, `limit` (`50`). Scans constant-pool string and UTF-8 literals without decompiling, user-installed apps' bundles first, then the others in bundle id order. Reads at most 8,000 classes in 4 s: `truncated` then comes with a `hint` to narrow the scan. A `note` says what is read; classes in jars a bundle embeds (`META-INF/lib/*.jar`) are not. |
| `/code/search` | `GET` | `q`, `limit` (`30`), `bundleId`. Searches Java class names across active OSGi bundles. |
| `/code/batch` | `POST` | Requires `X-Atlassian-Token: no-check` (max body `16,384` bytes, up to `10` items). Accepts `{"classes":[...]}` or heterogeneous `{"items":[{class/op, fromBundle, scope, method, decompiler, includeSource, includeMeta, includeSchema, startLine, maxLines, lineNumbers}]}`. All of these but `class` are also read at the top level, as the defaults for every class and item, and an item's own value wins; without either: `scope` `class`, `decompiler` `vineflower`, `includeSource` `true`, `includeMeta`, `includeSchema` and `lineNumbers` `false`, every line. Answers `200` with `results[{requested, status, result}]`, where a class that fails has its own status and error. Errors of the call: `400 body-too-large`, `400 invalid-json` (malformed JSON, or a field of the wrong type, which the `hint` names) and `400 missing-classes` (neither list, or an empty one). |

## Built-in Read-Only MCP Server (`POST /rest/restbrowser/1/mcp`)

[`McpResource.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/McpResource.java) implements MCP Streamable HTTP JSON-RPC 2.0 (`protocolVersion`: `"2025-03-26"`), advertising `tools`, `resources`, and `prompts` capabilities and handling `initialize`, `notifications/*`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, and `prompts/get` (`GET /mcp` returns `405` with `Allow: POST`). A JSON-RPC batch gets one answer per request in an array; notifications (no `id`) and responses from the client get `202` and no body. A batch takes at most 20 messages (a longer one is a single `-32600` error that names the limit), and once its answers pass 1 MiB (1,048,576 characters) every remaining request is answered `-32000` under its own `id` and is not run: send fewer requests per batch. A tool argument of the wrong type is `-32602` naming it (numbers and booleans sent as strings, such as `"limit":"5"`, are read as such); a failure inside a tool is `-32603`, never an HTTP error. A cookie `POST` (no `Authorization`) must come from the request's own origin or the product's base URL's. Every tool sets `readOnlyHint: true`, `destructiveHint: false`, and `idempotentHint: true`. The `initialize` result's `instructions` (under 1,500 characters) route each question family to its tool for system administrators, and name only the 4 catalog tools for licensed users; each tool description reads "Use when …; not for …; returns …".

### MCP Client Configuration

```json
{
  "mcpServers": {
    "rest-api-browser": {
      "url": "https://example.invalid/jira/rest/restbrowser/1/mcp",
      "headers": {
        "Authorization": "Bearer <PERSONAL_ACCESS_TOKEN>"
      }
    }
  }
}
```

### Tools Exposed

All 21 tools accept an optional `maxChars` integer (`200..200000`) to cap returned text/Markdown payloads, at a line boundary when one lies in the last half of the budget (an open code block is closed before the note). JSON cut this way is no longer valid JSON: ask for less (`limit`, `maxLines`) when the answer must parse.

- **Licensed users (4 tools)**:
  - `search_operations` — search indexed operations (`q`, `method`, `path`, `module`, `plugin`, `access`, `deprecated`, `usesClass`, `limit`, `offset`, `fields`, `format`, `maxChars`)
  - `resolve_url` — match a concrete URL against JAX-RS URI templates (`url`, `method`, `limit`, `format`, `maxChars`)
  - `get_catalog_summary` — retrieve current catalog hash, build progress, and modules (`format=json|brief`, `top`, `maxChars`)
  - `export_module_openapi` — generate OpenAPI 3.1.0 JSON for one module (`module`, `includeSchemas`, `schemaDepth`, `maxChars`)
- Defaults that differ from the REST twin, chosen for agents (pass the argument to get the REST behaviour): `search_operations` has `limit` 30 (REST: 50); `inspect_operation` answers the compact view (`view=full` for all of it) with `lineNumbers=true`; `inspect_class` has `outline=true`; `decompile_source` has `lineNumbers=true`.
- **System administrators (+17 tools, 21 total)**:
  - `get_environment` — live instance/node/cluster, JVM heap, runtime paths, and companion snapshot (`format=json|markdown|brief`, where `brief` is a ~6-line plain-text summary; `maxChars`)
  - `investigate_operation_context` — one-shot context bundle (`POST /code/context`)
  - `inspect_operation` — combined reflection details, OSGi provenance, and handler source (`GET /code/operation`)
  - `get_dto_schema` — Draft 2020-12 JSON Schema + example payload (`GET /code/schema`)
  - `inspect_class` — fields, enums, annotations, and bytecode outlines (`GET /code/class`)
  - `find_implementations` — live OSGi services + concrete bytecode subtypes (`GET /code/implementations`)
  - `find_callers` — constant-pool caller lookup across wired bundles (`GET /code/callers`)
  - `find_event_listeners` — classes that listen for an event class or its supertypes (`GET /code/listeners`)
  - `inspect_package` — exporters and versions, importers, private copies, one bundle's view and the classes of a package (`GET /code/package`)
  - `grep_bytecode` — constant-pool string/UTF-8 grep (`GET /code/grep`)
  - `decompile_source` — Vineflower or CFR decompilation with line slicing (`GET /code/source`)
  - `traverse_graph` — typed BFS reference traversal (`GET /code/graph`)
  - `search_classes` — class name search across active bundles (`GET /code/search`)
  - `inspect_plugin` — plugin dependencies, modules, and OSGi bundle metadata (`GET /code/plugin`)
  - `list_plugins` — search/filter installed plugins by query, origin, or enabled state (`GET /code/plugins`)
  - `find_servlet_filters` — find matching servlet filters in execution order (`GET /code/filters`)
  - `read_bundle_resource` — list or read UTF-8 descriptors/templates inside a bundle (`GET /code/resource`)

### Resources & Templates Exposed

- **Static resources (`resources/list`)**:
  - `rab://llms.txt` (`text/markdown`) — compact discovery guide
  - `rab://llms-full.txt` (`text/markdown`) — full reference with `curl` & MCP config
  - `rab://catalog/brief` (`text/plain`) — concise cluster/module triage brief
  - `rab://catalog/summary` (`application/json`) — current catalog hash, product info, and module list
  - `rab://openapi/self` (`application/json`) — OpenAPI 3.1.0 spec for REST API Browser's own endpoints
  - `rab://environment` (`application/json`, `@SystemAdminOnly`) — live node/cluster topology, JVM heap, runtime paths, and Live Scalpel status
- **URI templates (`resources/templates/list`)**:
  - `rab://catalog/openapi/{module}` (`application/json`, all licensed users) — OpenAPI 3.1.0 spec for one URL-encoded module ID
  - `rab://code/class/{fqcn}` (`application/json`, `@SystemAdminOnly`) — reflection metadata & bytecode outline
  - `rab://code/source/{fqcn}` (`application/json`, `@SystemAdminOnly`) — decompiled Java source
  - `rab://code/plugin/{pluginKey}` (`application/json`, `@SystemAdminOnly`) — plugin metadata & OSGi bundle details
- **Errors of `resources/read`**: `-32002` for an unknown URI and for a resource that is not there (a `404`: no such class, plugin or module); `-32603` for a read that failed otherwise, with the status, the error code and the hint in the message (`503 decompile-timeout`, `503 decompile-busy`, `500 decompile-empty`); `-32003` without the role.

### Prompts Exposed

- `explore-endpoint-payload` (all licensed users, optional `query`) — document a REST endpoint's permissions, parameters, and DTO payload
- `debug-stuck-endpoint` (`@SystemAdminOnly`, optional `target`) — read-only investigation workflow for slow/stuck REST endpoints
- `trace-rest-error` (`@SystemAdminOnly`, optional `error`) — trace an unexpected REST error string back to bytecode callers and handlers
- `dual-profile-and-decompile` (`@SystemAdminOnly`, optional `target`, advertised when Live Scalpel is enabled) — combined Live Scalpel runtime trace + REST API Browser bytecode workflow

## Content Negotiation, ETag Caching & Error Recovery

- **Formats**: Endpoints with Markdown or text views accept `?format=markdown` (or `Accept: text/markdown`) and `?format=text` (or `Accept: text/plain`). An error in Markdown starts with `**Error**: ` and the code, followed by the hint and, when the answer has them, `suggestions`, `decompilerFallback` and `warnings`. The Markdown of a source slice gives the `startLine` to continue with while lines are left.
- **ETag / `304 Not Modified`**: `/catalog`, `/catalog/index/current`, `/catalog/openapi`, `/openapi` (`/openapi.json`), `/code/class`, `/code/plugin`, `/code/source`, `/code/schema`, and `/code/resource` emit strong `ETag` headers and return `304` on matching `If-None-Match` (ignoring volatile timing/cache telemetry like `inspectMs`, `decompileMs`, and `cached`).
- **Actionable errors**:
  - `unknown-hash` (`404`): suggests `/catalog/index/current` or `/catalog/operations`.
  - `not-started` (`503`): provides the exact probe URL and `POST /catalog/started?module={id}` recovery call. Once traffic has started the module, the node also reads it by itself (checked at most every 30 s while the catalog is read).
  - `unknown-operation` (`404`) and `class-not-found` (`404`): return `hint` and fuzzy `suggestions` with closest valid operation keys or class names.
  - `method-not-found` (`404`): `suggestions` lists the methods the class declares. `decompile-timeout` (`503`) and `decompile-empty` (`500`): `decompilerFallback` names the other decompiler to try. After `decompile-timeout` do not retry the same decompiler in a loop: it may still be running, and until it ends the answer is the same, at once. `decompile-busy` (`503`): the `hint` names the other decompiler, which always has a slot.
  - `xsrf-check-failed` (`403`): reminds callers to add `X-Atlassian-Token: no-check` on cookie/form `POST` requests.

## Quick `curl` Examples

```bash
# 1. Search endpoints cleanly (Markdown)
curl -H "Authorization: Bearer $PAT" -H "Accept: text/markdown" \
  "https://example.invalid/jira/rest/restbrowser/1/catalog/operations?q=issue&method=GET&limit=10"

# 2. Resolve a live URL to an operation key + pathParams
curl -H "Authorization: Bearer $PAT" \
  "https://example.invalid/jira/rest/restbrowser/1/catalog/resolve?method=GET&url=/rest/api/2/issue/PROJ-123"

# 3. Export OpenAPI 3.1.0 for one module
curl -H "Authorization: Bearer $PAT" \
  "https://example.invalid/jira/rest/restbrowser/1/catalog/openapi?module=com.atlassian.rest:api&includeSchemas=true"

# 4. One-call investigation context (metadata + schemas + decompiled method + impls)
curl -X POST -H "Authorization: Bearer $PAT" -H "X-Atlassian-Token: no-check" \
  -H "Content-Type: application/json" \
  -d '{"url":"/rest/api/2/issue/PROJ-123","maxLines":250,"format":"markdown"}' \
  "https://example.invalid/jira/rest/restbrowser/1/code/context"
```

## Example Agent Prompts

These ready-to-use prompts match what the Admin Intro page (`/plugins/servlet/rest-api-browser/admin`) pre-fills with the live instance base URL.

### Debug a Slow or Stuck REST Endpoint (Read-Only)

```text
Investigate why a REST endpoint on https://example.invalid/jira is slow or getting stuck (read-only).
Target URL or symptom: <PASTE REQUEST URL / THREAD DUMP SYMPTOM HERE>

Steps (use REST API Browser MCP tools, or REST endpoints with Authorization: Bearer <PAT>):
1. Resolve the endpoint to its operation key (`op`): call `resolve_url` (or `GET /rest/restbrowser/1/catalog/resolve?url=<path>`).
2. Fetch handler details, request/response schemas, handler source, and OSGi service implementations in one shot:
   call `investigate_operation_context` with `op`, `maxLines=400`, `lineNumbers=true` (or `POST /rest/restbrowser/1/code/context` with `X-Atlassian-Token: no-check`).
3. Trace downstream collaborators without JDK/library noise: inspect interfaces via `find_implementations` (`/code/implementations`) and walk domain call/field edges via `traverse_graph` (`preset=domain`, `depth=2`, `/code/graph`). Decompile suspicious classes/methods via `decompile_source` (`/code/source?decompiler=vineflower`, falling back to `cfr` if warnings appear).
4. Check bundle configuration and thread/timeout/filter wiring with `read_bundle_resource` (`/code/resource` on `atlassian-plugin.xml`, Spring XML, or `.properties`).
5. Summarize root-cause hypotheses with exact class/method/line references, lock/I-O/query bottlenecks, and safe remediation steps without executing mutating REST calls.
```

### Explore an Undocumented Endpoint & Generate Payload

```text
Document and construct a valid request for an undocumented or internal REST endpoint on https://example.invalid/jira.
Search term or URL: <PASTE KEYWORD OR /rest/... URL HERE>

1. Find candidate operations with `search_operations` (`GET /rest/restbrowser/1/catalog/operations?q=...&format=markdown`) or `export_module_openapi` (`/catalog/openapi?module=...`).
2. Inspect access requirements (`access` annotation), parameters, and synthesized request/response JSON Schema + example payload via `get_dto_schema` (`/code/schema?op=...`).
3. Read validation branches in the handler via `decompile_source` (`/code/source?op=...&scope=method&lineNumbers=true`).
4. Return required permissions, exact query/path/body fields, edge-case constraints, and a ready-to-run `curl` command.
```

### Trace an Error Message to Its Plugin & Handler

```text
Trace an unexpected REST error message, status code, or response header on https://example.invalid/jira back to its owning plugin and Java handler.
Error text or identifier: <PASTE ERROR STRING / LOG FRAGMENT HERE>

1. Search constant-pool string and UTF-8 literals across active OSGi bundles via `grep_bytecode` (`GET /rest/restbrowser/1/code/grep?q=...`).
2. Inspect matching classes and their owning plugin via `inspect_class` (`/code/class?outline=true`) and `inspect_plugin` (`/code/plugin?view=compact`).
3. Find upstream REST handlers calling the helper with `find_callers` (`/code/callers`) and cross-reference via `search_operations` (`usesClass=...`).
4. Explain the exact condition triggering the error and which REST endpoints can reach it.
```

## UI Deep Links & Dual-MCP Workflow with Live Scalpel

- **Direct browser deep links**: `?op=<key>` opens an operation (optionally prefilled with non-secret `path.*`, `q.*`, `form.*`, `h.*`), `?supportedOnly=1` enables the supported API filter, and sysadmin links `?class=<fqcn>&method=<name>&line=<n>&lineMode=<decompiled>&fromBundle=<bundleId>` open `SourceDialog` directly on that class/line (handy when jumping from Live Scalpel flame graphs or stack frames).
- **Companion integration (`liveScalpel` / `nodeId`)**: When Live Scalpel is enabled on the node, sysadmin catalog responses set `liveScalpel: true`, the UI header displays the cluster `nodeId` badge plus prefilled **Trace in Scalpel** (`?path=...&method=...#traces`), and `/plugins/servlet/rest-api-browser/admin` emits a ready-to-copy dual-MCP client configuration pairing `rest-api-browser` (static REST/bytecode intelligence) with `live-scalpel` (live thread/CPU/allocation traces).
- **Zero-dependency Python CLI**: [`client/rab.py`](../client/rab.py) wraps the catalog (except `/catalog/index/*`, `started` and `refresh`), environment, code, log and MCP endpoints (`python client/rab.py --url ... --token ... brief`, `catalog`, `search`, `resolve`, `openapi`, `context`, `operation`, `class`, `source`, `schema`, `impls`, `callers`, `listeners`, `package`, `grep`, `classes` (`/code/search`), `batch` (`/code/batch`, 10 classes at most), `graph`, `resource`, `plugin`, `env`, `plugins`, `filters`, `echo`, `log`, `mcp`; `log --get /rest/...` sends a GET with a fresh `X-RAB-Request-Id` and prints what the node logged for it). It follows a redirect only within the instance's origin, so the credentials never go to an SSO page, fails on an HTML answer (a login page) and on any answer that is not 2xx (a redirect it did not follow), prints a failed call's `error` with its `hint`, its `suggestions` and the other decompiler to try, and never cuts JSON output: `--max-chars` (default 6000) cuts text, and JSON longer than an explicit `--max-chars` is an error. `mcp` exits 1 on a JSON-RPC error or a tool result with `isError`.

## Implementation Map

- REST resources & auth: [`LogResource.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/LogResource.java) (with [`RequestLogFilter.java`](../src/main/java/com/atlassian/labs/restbrowser/log/RequestLogFilter.java) and the `log` package), [`CatalogResource.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/CatalogResource.java), [`CodeResource.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/CodeResource.java), [`EnvironmentResource.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/EnvironmentResource.java), [`OpenApiResource.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/OpenApiResource.java), [`McpResource.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/McpResource.java), [`EchoResource.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/EchoResource.java), [`RestAuth.java`](../src/main/java/com/atlassian/labs/restbrowser/rest/RestAuth.java)
- Servlets: [`LlmsTxtServlet.java`](../src/main/java/com/atlassian/labs/restbrowser/servlet/LlmsTxtServlet.java), [`AdminIntroServlet.java`](../src/main/java/com/atlassian/labs/restbrowser/servlet/AdminIntroServlet.java) (plus buffered rendering in [`RequiresLoginServlet.java`](../src/main/java/com/atlassian/labs/restbrowser/servlet/RequiresLoginServlet.java))
- Catalog queries, Markdown & OpenAPI export: [`CatalogQuery.java`](../src/main/java/com/atlassian/labs/restbrowser/catalog/CatalogQuery.java), [`OpenApiExporter.java`](../src/main/java/com/atlassian/labs/restbrowser/catalog/OpenApiExporter.java), [`AgentMarkdown.java`](../src/main/java/com/atlassian/labs/restbrowser/catalog/AgentMarkdown.java), [`OperationSource.java`](../src/main/java/com/atlassian/labs/restbrowser/catalog/OperationSource.java), [`PluginAndFilterInspector.java`](../src/main/java/com/atlassian/labs/restbrowser/catalog/PluginAndFilterInspector.java)
- Bytecode & OSGi inspection: [`ClassFileInspector.java`](../src/main/java/com/atlassian/labs/restbrowser/inspect/ClassFileInspector.java), [`ClassGraphTraverser.java`](../src/main/java/com/atlassian/labs/restbrowser/inspect/ClassGraphTraverser.java), [`DtoSchemaInspector.java`](../src/main/java/com/atlassian/labs/restbrowser/inspect/DtoSchemaInspector.java), [`OsgiImplementationFinder.java`](../src/main/java/com/atlassian/labs/restbrowser/inspect/osgi/OsgiImplementationFinder.java), [`OsgiBundleResourceReader.java`](../src/main/java/com/atlassian/labs/restbrowser/inspect/osgi/OsgiBundleResourceReader.java), [`OsgiBytecodeScanner.java`](../src/main/java/com/atlassian/labs/restbrowser/inspect/osgi/OsgiBytecodeScanner.java) (grep, callers, event listeners), [`OsgiPackageInspector.java`](../src/main/java/com/atlassian/labs/restbrowser/inspect/osgi/OsgiPackageInspector.java), [`ClassOrigin.java`](../src/main/java/com/atlassian/labs/restbrowser/inspect/osgi/ClassOrigin.java) (`loadedFrom`)
