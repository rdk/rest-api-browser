# Report where a class really comes from

Status: later · Area: backend, code intelligence · Effort: M (2–3 days) · Added: 2026-12-10

## Goal

For any class, as seen from a given bundle, an agent learns in one call which class loader serves it (a bundle, the
host application or the JDK), the jar or bundle it was read from, and that jar's library coordinates and version.
"Which copy of library X does plugin Y run?" then needs one call and no guessing.

## Why

In 2026-12, an investigation asked which parser library version a plugin used on Confluence 10. The answers misled:

- `GET /code/class?class=org.jsoup.Jsoup` (no `fromBundle`) named another app's bundle, which embeds a private,
  unexported copy of the library.
- `GET /code/source?class=…&fromBundle=<plugin bundle>` returned `bundleId` of that other app too, although the plugin
  is wired to the host's copy.
- Only `GET /code/class?…&fromBundle=<id>` told the truth, and only by leaving the bundle out: no bundle meant "host
  class loader". Neither endpoint gave the jar or the library version, so the host's version had to be inferred from
  the platform's dependency BOMs.

The class bytes are found by looking through bundles, not through the class loader that actually serves the class.

## Approach

1. In `OsgiClassResolver` (`src/main/java/com/atlassian/labs/restbrowser/inspect/osgi/`), when `fromBundle` is set,
   load the class with `Class.forName(name, false, bundleLoader)` and take the defining loader from the loaded class:
   `OsgiBundleInspector.bundleOf(cls)`, or the host or platform loader when there is no bundle.
2. Read the bytes for decompilation from that defining loader
   (`cls.getProtectionDomain().getCodeSource()`, or `definingLoader.getResource(name.replace('.', '/') + ".class")`),
   so `code/source` decompiles exactly what runs.
3. Add an `origin` object to `code/class` and `code/source`: `servedBy` (bundle id and symbolic name, or `host` or
   `jdk`), `location` (jar path or bundle entry), `library` (from the jar's `META-INF/maven/*/pom.properties` or its
   manifest's `Implementation-Version`), and `alsoCarriedBy` (other bundles holding a copy, as a count plus the first
   few).
4. Optional: a `code/package?name=org.jsoup` view listing exporters with versions, each importer's wiring, and private
   copies.
5. Update [AGENT-API.md](../AGENT-API.md), section 4 of [AGENT-PLAYBOOK.md](../AGENT-PLAYBOOK.md) (drop the pitfall),
   the MCP tool descriptions, `client/rab.py` and the tests.

## Risks and open questions

- `Class.forName` with `initialize=false` still loads the class. Check that loading a class nobody has loaded yet is
  acceptable, or limit the call to classes that are already loaded and say so in the answer.
- Host jars inside `WEB-INF/lib` may have no Maven metadata; fall back to the manifest, then to the jar name.

## Done when

- Unit tests cover the resolver with a fake loader chain: bundle-served, host-served and a private copy elsewhere.
- On Confluence and Jira, `code/class` and `code/source` with `fromBundle` for a host library name the host jar and
  its version, and `smoke.py` checks it.
