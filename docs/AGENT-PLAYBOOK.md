# Investigating with REST API Browser: a playbook for agents

[AGENT-API.md](AGENT-API.md) is the reference: every endpoint, parameter and role. This playbook covers the rest:
which call answers which question, in what order, how to keep the answers small, what can mislead you, and how to
report what you found. Read it before your first investigation. Agents who change the plugin should read the last
two sections too: they say how to keep this playbook and the plugin's self-description true.

All examples use `https://example.invalid/confluence`. Tool names are the MCP tools. The same features exist as REST
endpoints (`/rest/restbrowser/1/...`) and as `client/rab.py` subcommands.

## 1. Before you start

**What it sees.** Everything loaded in the JVM of the node that answers: the REST catalog, the classes of every OSGi
bundle and of the host application, bundle resources (descriptors, Spring XML, manifests, templates), plugins and
their modules, and servlet filters. It only reads. It never changes the instance.

**What it does not see.** Runtime values, what a request actually did, timing, data in the database or in content.
For those, use Live Scalpel (threads, traces, jobs, caches, database), the product's own REST API (content, version
history) and the logs. RAB tells you what the code *does*. Check what actually *happened* somewhere else before you
claim it.

**Roles.** Catalog tools need a licensed user. Code tools (`/code/*`, 17 of the 21 MCP tools) need a system
administrator. Start the product with `-Drest.api.browser.decompile=false` to turn decompilation off.

**Pick a surface.**

| Surface | Use it when | Output control |
|---|---|---|
| MCP (`POST /rest/restbrowser/1/mcp`) | Your client speaks MCP and reaches the instance directly | Markdown; every tool takes `maxChars` (200–200000); a JSON-RPC batch takes at most 20 messages, and requests past 1 MiB of answers are not run |
| `client/rab.py` | Scripts, CI, a jump host or a VM that reaches the instance | `--max-chars` (default 6000; cuts text, never JSON), `--json` only when a script parses it |
| REST + `format=markdown` or `text` | curl, a guest script, anything else | `maxLines`, `startLine`, `limit`; `format=json` only for parsing |

**Open every session with one cheap call:** `get_catalog_summary format=brief` (or `rab.py brief`, or
`GET /catalog/brief`). It gives the product version, the node, the catalog state and whether Live Scalpel is present,
in about 300 tokens.

**Clusters.** Each answer comes from one node. The catalog, class loaders and plugin builds are per node, and during a
rolling deploy two nodes can run different builds. Keep cookies between calls (MCP clients and scripts on one
session; `rab.py` keeps them only within one run, such as `log --get`), note the node id from the brief, and ask the
other node before you conclude that something is missing or different.

## 2. Which call answers which question

| Question | Approach | Tool (REST · CLI) |
|---|---|---|
| Which endpoint serves this URL? | Resolve the URL to an operation key, then read that operation | `resolve_url` (`GET /catalog/resolve?url=&method=` · `rab.py resolve <url>`) |
| What does this endpoint accept, who may call it, what does it return? | One call: metadata, DTO schemas, handler source, implementations | `investigate_operation_context` (`POST /code/context` · `rab.py context --url <url>`) |
| What runs for this endpoint? | Read the handler method, then follow its collaborators one at a time | `inspect_operation`, then `decompile_source scope=method` |
| What does method M of class C do, as deployed? | Decompile one method, not the class | `decompile_source class=C method=M scope=method maxLines=150` (`rab.py source --class C --method M --scope method`) |
| The decompile failed: what now? | The error code says. `method-not-found` (404): `suggestions` lists the methods the class declares. `decompile-timeout` (503) and `decompile-empty` (500): `decompilerFallback` names the other decompiler to try. `decompile-busy` (503): every slot open to that decompiler is taken; try again shortly, or use the other decompiler, which the `hint` names and which always has a slot | `decompile_source` again with a `method=` from `suggestions`, or with `decompiler=` set to the one `decompilerFallback` names |
| Is the deployed build what the repository says? | Compare plugin version and enabled time, the manifest's build date and the decompiled method with your checkout | `inspect_plugin view=full`, `read_bundle_resource path=META-INF/MANIFEST.MF`, `decompile_source` |
| Where does this log line or error text come from? | Search string literals, open the class, then find callers | `grep_bytecode q=<text>` → `inspect_class outline=true` → `find_callers` |
| Who calls this method? | Callers, narrowed to a package or plugin | `find_callers class= method= packagePrefix=` |
| Who implements this interface? Which service is live? | Live OSGi services plus concrete subtypes | `find_implementations` |
| Who listens to this event? | Annotated listener methods for the event or a supertype, and legacy listeners, in the bundles wired to its packages. The host application's own listeners are not listed | `find_event_listeners class=<event>` (`rab.py listeners --class <event>`); narrow with `plugin=` when `truncated` |
| Which plugin owns this class, filter or URL? | The class gives its bundle and plugin; filters can be matched to a URL | `inspect_class`, `find_servlet_filters url=` |
| How is a plugin wired (modules, components, scheduled jobs, config)? | Read its descriptor and Spring XML | `inspect_plugin view=full`, `read_bundle_resource path=atlassian-plugin.xml` |
| Which version of a library does a plugin embed? | List the bundle's Maven metadata | `read_bundle_resource prefix=META-INF/maven/`, then the `pom.properties` |
| Who exports package P, at which version, and which copy does bundle X get? | The wiring: every export with its version and importers, private copies, and what X is wired to | `inspect_package name=P fromBundle=X` (`rab.py package --name P --from-bundle X`) |
| Which copy of a shared library does bundle X load, and which version? | Inspect one of the library's classes as seen from that bundle: `loadedFrom` names the loader that serves it (bundle, host or JDK), its jar and library version, and the other bundles that carry their own copy | `inspect_class class= fromBundle=X` (`loadedFrom`) |
| What did the server log while serving my request? | Send the request with a fresh `X-RAB-Request-Id` (sysadmin), then read the lines that node wrote for it | `rab.py log --get /rest/...`, or `GET /log?request=<id>` (in the UI: the Log tab) |
| Which line of code is this Live Scalpel frame (`Class.method:42`)? | Decompile the class with its line map, or open the deep link | `decompile_source scope=class format=json` (`lineMap`), or `?class=&method=&line=` in the UI |
| What surrounds this class? | Typed dependency graph without JDK noise | `traverse_graph preset=domain depth=1` (2 at most) |
| I only know part of a class name | Class-name search | `search_classes q=` (`GET /code/search` · `rab.py classes <q>`) |
| How do I build a valid request body? | Schema plus an example payload | `get_dto_schema op=` |
| A module is missing from the catalog (Confluence, or Jira right after a node started) | The product starts REST modules lazily, per node: probe one of its URLs, then re-read it. Once traffic has started it, the catalog also reads it by itself within about a minute | `POST /catalog/started?module=<id>` (the `not-started` error names the probe URL) |
| What is this node (version, cluster, heap, paths)? | Environment snapshot | `get_environment format=brief` |

A typical investigation needs 3 to 6 calls: brief → resolve → context → one or two `decompile_source scope=method` →
`find_callers` or `grep_bytecode`.

## 3. Keep answers small

- **Narrow before wide.** `scope=method` before `scope=class`: a class can run to thousands of lines, a method rarely
  past 150.
- **Slice.** Use `startLine` and `maxLines` windows. Ask for `lineNumbers=true` only when you will cite lines.
- **Cap.** Set `maxChars` (MCP) or `--max-chars` (CLI) on every call that can grow.
- **Search before you decompile.** `grep_bytecode` decompiles nothing and tells you which class to open.
- **Scope searches.** Give `packagePrefix`, `plugin` or `bundleId` to `find_callers`, `find_event_listeners` and
  `grep_bytecode` (`plugin` or `bundleId` to `find_implementations`), so they don't scan the whole JVM. An unscoped
  scan reads up to 8,000 classes: `find_callers`, `grep_bytecode` and `find_implementations` read user-installed
  apps first, `find_event_listeners` the bundles that use atlassian-event first. On `truncated`, narrow it. Classes
  in jars a bundle embeds (`META-INF/lib/*.jar`) are not read.
- **Batch known lists.** `POST /code/batch` takes up to 10 classes or items in one call (`rab.py batch A B …`).
- **Cache in scripts.** Send `If-None-Match`; unchanged answers come back as `304`.
- **Don't paste whole sources into a report.** Quote the lines that matter and give the call that shows the rest.

## 4. What can mislead you (verified)

- **Where a shared library's class comes from.** `bundleId` and `bundle` name the bundle whose bytes were read,
  which is not always the loader that serves the class. Seen in 2026-12, before `loadedFrom` existed: an app
  embedded a private copy of a parser library that the host also provides, and the private copy was reported. Now
  `inspect_class` and `decompile_source` answer `loadedFrom` as seen from `fromBundle`: trust
  `loadedFrom.servedBy` and its `library` version; `bytesFrom` and `note` appear when the bytes shown come from
  another copy. Without `fromBundle`, the class is seen from the operation's or the first bundle's loader.
- **The same version is not the same build.** A snapshot reinstalled under the same version is a different jar.
  Check the manifest (`Bnd-LastModified`, and `Atlassian-Build-Date` when the build sets it) and the plugin's
  `enabled` time.
- **Decompiled is not source.** Local names, comments and generics may differ. Lambdas appear as `lambda$name$N`.
  Line numbers in the decompiled text are not the source's lines: translate them with `lineMap`. When the answer has
  `warnings` or `decompilerFallback`, try `decompiler=cfr`.
- **A timed-out decompile may still be running.** After `503 decompile-timeout`, asking again with the same
  decompiler gets the same answer at once until it ends. Use the decompiler `decompilerFallback` names (CFR with
  `scope=method` reads that method alone), or `inspect_class` for the outline.
- **Per-node answers.** See section 1. A class or module that "does not exist" may only be missing on that node.
- **Lazy modules.** In Confluence, a module that hasn't started looks absent until one of its URLs is called.
- **Code is not behaviour.** What the decompiled code would do depends on the libraries it runs against and on data.
  Pin down the library versions (embedded: `META-INF/maven`; host: the product's platform version), and confirm the
  effect with logs, version history or Live Scalpel before you name a cause.

## 5. Working with Live Scalpel

Live Scalpel answers "what ran and where the time went": traces, stacks, jobs, caches. RAB answers "what that code
does". The loop:

1. Find the hot or failing frame with Live Scalpel (`scalpel_trace`, `scalpel_stacks`, `scalpel_jobs`).
2. Decompile that frame's method with `decompile_source`. Translate the line with `lineMap` if you need the exact
   statement.
3. Read the owning plugin's wiring (`inspect_plugin`, `read_bundle_resource`).
4. Change one thing, then prove the change with a Live Scalpel diff (`/traces/diff/{a}/{b}`).

## 6. Reporting what you found

- **Verdict first**, in one or two sentences.
- **Then the evidence.** One bullet per claim: the claim, where it comes from, how to check it again (the exact call).
- **Cite code precisely:** `fully.qualified.Class#method`, the decompiled line or the bytecode line from `lineMap`,
  and the bundle's symbolic name, version and build date. Example: `com.example.Sync#copy` (bundle
  `com.example.sync-plugin` 2.3.0-SNAPSHOT, built 2026-12-08), decompiled line 41.
- **Separate the deployed code from the repository.** If they differ, say so and base the conclusion on the deployed
  code.
- **Say what you did not verify**, and what would settle it.
- **Leave out secrets and data.** No tokens, no user names from logs and no content, unless the reader needs them.
  Nothing private goes into public places.

## 7. Keeping this playbook and the agent surfaces true (for agents changing RAB)

Agents decide what to call from what the plugin says about itself. When you add or change an endpoint or a tool,
update all of these in the same change:

| What | Where |
|---|---|
| Reference (parameters, roles, formats, errors) | [AGENT-API.md](AGENT-API.md) |
| Recipes: a row here when it answers a new question; fix rows whose calls changed | this file, section 2 |
| What an agent reads first on the instance | `llms.txt` and `llms-full.txt` ([LlmsTxtServlet.java](../src/main/java/com/atlassian/labs/restbrowser/servlet/LlmsTxtServlet.java)) |
| MCP `initialize` instructions, tool descriptions, prompts | [McpProtocolCatalog.java](../src/main/java/com/atlassian/labs/restbrowser/rest/McpProtocolCatalog.java), [McpResource.java](../src/main/java/com/atlassian/labs/restbrowser/rest/McpResource.java) |
| Copyable prompts on the admin intro page | [AdminIntroServlet.java](../src/main/java/com/atlassian/labs/restbrowser/servlet/AdminIntroServlet.java) |
| CLI subcommand and its test | [client/rab.py](../client/rab.py), `client/test_rab.py` |
| Live checks | `src/test/product/smoke.py`, `mcp_pat_check.py` |

How to write them:

- **Tool descriptions decide.** Write each as "Use when …; not for …; returns …; costs …" in one or two
  sentences. A model picks the tool from that text alone.
- **One question per recipe row**, worded the way an agent would ask it, with the exact tool, parameters and a default
  that works (`maxLines=150`).
- **State costs and limits**: role, size caps, time, what makes it slow.
- **Date facts that can go stale** and say where they were measured. Record a pitfall with the date, the symptom, how
  to detect it and the workaround; remove it when it's fixed.
- **One canonical place per fact.** Elsewhere, link to it.
- **Public repository.** No host names, accounts, customer names or screenshots.

## 8. How agents find all this

Layered, from the instance outwards:

1. **On the instance.** `llms.txt`, the MCP `initialize` instructions and prompts, the admin intro page. The
   instructions carry a short "question → tool" routing table (from section 2) that reaches every MCP client; keep
   them under 1,500 characters and in step with that section.
2. **In repositories whose code runs on an instance with RAB.** Add one line to `AGENTS.md` (or to an untracked
   `AGENTS.local.md` when the instance name is private): "To read the deployed code or plugin wiring, use REST API
   Browser; see its docs/AGENT-PLAYBOOK.md".
3. **In the agent's own setup.** An MCP server entry, paired with Live Scalpel (the admin page prints the JSON). Where
   the agent supports skills, add a short skill that points to `llms.txt` and this playbook.
4. **Instance facts** (which instances run RAB, their versions, how to reach them) belong in private notes, not here.
