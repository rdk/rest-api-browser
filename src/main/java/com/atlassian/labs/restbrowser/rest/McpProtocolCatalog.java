package com.atlassian.labs.restbrowser.rest;

import com.atlassian.labs.restbrowser.catalog.AgentMarkdown;
import com.atlassian.labs.restbrowser.catalog.OperationDetails.Result;
import com.atlassian.labs.restbrowser.json.Json;
import com.atlassian.labs.restbrowser.servlet.AdminIntroServlet;
import jakarta.ws.rs.core.Response;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

/**
 * Static MCP JSON-RPC 2.0 tool/resource/prompt catalog definitions, prompt renderer, response wrappers,
 * and typed argument extraction helpers for {@link McpResource}.
 */
final class McpProtocolCatalog {

    static final String PROTOCOL_VERSION = "2025-03-26";
    static final int MAX_RPC_BODY_BYTES = 65_536;

    /** What the endpoint does with a batch, a notification and a wrongly typed argument (McpResource). */
    private static final String BATCH_INSTRUCTION = "A batch takes at most 20 messages, and requests past 1 MiB of"
            + " answers are not run; notifications get 202; a wrongly typed argument is error -32602.";

    /**
     * What every MCP client shows the model before its first call: which tool answers which question, and how to keep
     * answers small. Kept under about 1,500 characters; the full recipes are in docs/AGENT-PLAYBOOK.md section 2.
     */
    static final String SYSADMIN_INSTRUCTIONS = String.join("\n",
            "Read-only REST catalog and JVM inspection of this Atlassian node. Which tool answers which question:",
            "- Endpoint for a URL: resolve_url. Endpoints by keyword, path or module: search_operations.",
            "- What an endpoint accepts, returns and who may call it: investigate_operation_context (one call).",
            "- What deployed code does: decompile_source scope=method method=M maxLines=150, not whole classes.",
            "- Where a message or log text comes from: grep_bytecode, then inspect_class outline=true, then find_callers.",
            "- Callers and implementations: find_callers, find_implementations. Who handles an event: find_event_listeners.",
            "- Plugin wiring and filters: inspect_plugin view=full, read_bundle_resource, find_servlet_filters.",
            "- Library versions: inspect_class class=C fromBundle=B; its loadedFrom names the copy that bundle runs, its jar and version.",
            "- Who exports a package, at which version, and which copy bundle B is wired to: inspect_package name=P fromBundle=B.",
            "- This node (version, cluster, heap): get_environment format=brief.",
            "Keep answers small: scope=method, maxLines, maxChars, format=brief.",
            "Several bundles can carry their own copy of a class: trust loadedFrom.servedBy, not the bundle the bytes came from.",
            BATCH_INSTRUCTION,
            "More recipes and errors: resource rab://llms-full.txt.");

    /** The licensed-user version: the catalog tools only. */
    static final String LICENSED_INSTRUCTIONS = String.join("\n",
            "Read-only REST catalog of this Atlassian node. Which tool answers which question:",
            "- Endpoint for a URL: resolve_url. Endpoints by keyword, path or module: search_operations.",
            "- Catalog state and modules: get_catalog_summary format=brief.",
            "- One module as an OpenAPI 3.1 document: export_module_openapi.",
            "Java bytecode and source tools need the system administrator role.",
            BATCH_INSTRUCTION,
            "More: resource rab://llms-full.txt.");

    private McpProtocolCatalog() {
    }

    static String buildInitializeResult(boolean sysadmin, String pluginVersion) {
        return new Json().beginObject()
                .field("protocolVersion", PROTOCOL_VERSION)
                .name("capabilities").beginObject()
                .name("tools").beginObject().field("listChanged", false).endObject()
                .name("resources").beginObject().field("subscribe", false).field("listChanged", false).endObject()
                .name("prompts").beginObject().field("listChanged", false).endObject()
                .endObject()
                .name("serverInfo").beginObject()
                .field("name", "rest-api-browser")
                .field("version", pluginVersion == null || pluginVersion.isEmpty() ? "unknown" : pluginVersion)
                .endObject()
                .field("instructions", sysadmin ? SYSADMIN_INSTRUCTIONS : LICENSED_INSTRUCTIONS)
                .endObject().toString();
    }

    static String buildResourcesList() {
        return buildResourcesList(false);
    }

    static String buildResourcesList(boolean sysadmin) {
        Json j = new Json().beginObject().name("resources").beginArray();
        resourceEntry(j, "rab://llms.txt", "llms-txt",
                "Compact llmstxt.org Markdown discovery guide for all REST API Browser endpoints.", "text/markdown");
        resourceEntry(j, "rab://llms-full.txt", "llms-full-txt",
                "Complete Markdown agent reference with curl examples, MCP client config, and error recovery hints.", "text/markdown");
        resourceEntry(j, "rab://catalog/summary", "catalog-summary",
                "Current REST catalog hash, product metadata, completeness progress, and modules.", "application/json");
        resourceEntry(j, "rab://catalog/brief", "catalog-brief",
                "Compact ~200-token plain-text overview of node, catalog hash, top modules, and failures.", "text/plain");
        resourceEntry(j, "rab://openapi/self", "openapi-self",
                "OpenAPI 3.1.0 specification of REST API Browser's own agent and catalog endpoints.", "application/json");
        if (sysadmin) {
            resourceEntry(j, "rab://environment", "environment",
                    "Instance, Data Center cluster topology, JVM heap, runtime paths, and OSGi/plugin counts.", "application/json");
        }
        return j.endArray().endObject().toString();
    }

    private static void resourceEntry(Json j, String uri, String name, String description, String mimeType) {
        j.beginObject()
                .field("uri", uri)
                .field("name", name)
                .field("description", description)
                .field("mimeType", mimeType)
                .endObject();
    }

    static String buildResourceTemplatesList(boolean sysadmin) {
        Json j = new Json().beginObject().name("resourceTemplates").beginArray();
        templateEntry(j, "rab://catalog/openapi/{module}", "module-openapi",
                "OpenAPI 3.1.0 specification for an indexed REST module (URL-encoded module ID).", "application/json");
        if (sysadmin) {
            templateEntry(j, "rab://code/class/{fqcn}", "class-metadata",
                    "Class reflection metadata, fields, enums, bytecode outline, and OSGi bundle/plugin ownership.", "application/json");
            templateEntry(j, "rab://code/source/{fqcn}", "class-source",
                    "Decompiled Java class source (Vineflower default with CFR fallback diagnostics).", "application/json");
            templateEntry(j, "rab://code/plugin/{pluginKey}", "plugin-metadata",
                    "Atlassian plugin metadata, dependencies, modules, and backing OSGi bundle.", "application/json");
        }
        return j.endArray().endObject().toString();
    }

    private static void templateEntry(Json j, String uriTemplate, String name, String description, String mimeType) {
        j.beginObject()
                .field("uriTemplate", uriTemplate)
                .field("name", name)
                .field("description", description)
                .field("mimeType", mimeType)
                .endObject();
    }

    static String buildPromptsList(boolean sysadmin, boolean liveScalpel) {
        Json j = new Json().beginObject().name("prompts").beginArray();
        promptEntry(j, "explore-endpoint-payload",
                "Document a REST endpoint's permissions, parameters, and request/response DTO payload.",
                "query", "Search keyword or /rest/... path (optional)");
        if (sysadmin) {
            promptEntry(j, "debug-stuck-endpoint",
                    "Investigate why a REST endpoint is slow or stuck (read-only).",
                    "target", "Endpoint URL, operation key, or thread-dump symptom (optional)");
            promptEntry(j, "trace-rest-error",
                    "Trace an unexpected REST error message or status code back to bytecode and handlers.",
                    "error", "Error text, message fragment, or HTTP status symptom (optional)");
            if (liveScalpel) {
                promptEntry(j, "dual-profile-and-decompile",
                        "Diagnose a slow or failing REST endpoint across Live Scalpel runtime traces and REST API Browser bytecode.",
                        "target", "Target /rest/... URL or symptom (optional)");
            }
        }
        return j.endArray().endObject().toString();
    }

    private static void promptEntry(Json j, String name, String description, String argName, String argDescription) {
        j.beginObject()
                .field("name", name)
                .field("description", description)
                .name("arguments").beginArray()
                .beginObject()
                .field("name", argName)
                .field("description", argDescription)
                .field("required", false)
                .endObject()
                .endArray()
                .endObject();
    }

    static Response renderPromptGet(Object id, Object rawParams, boolean sysadmin, String base) {
        if (!(rawParams instanceof Map<?, ?> params)) {
            return rpcErrorResponse(id, -32602, "Invalid params: expected object");
        }
        Object rawName = params.get("name");
        if (!(rawName instanceof String name) || name.isBlank()) {
            return rpcErrorResponse(id, -32602, "Invalid params: missing prompt name");
        }
        @SuppressWarnings("unchecked")
        Map<String, Object> args = params.get("arguments") instanceof Map<?, ?> m
                ? (Map<String, Object>) m : Map.of();
        String apiBase = base + "/rest/restbrowser/1";
        String uiBase = base + "/plugins/servlet/rest-api-browser";

        String description;
        String promptText;
        switch (name) {
            case "explore-endpoint-payload" -> {
                description = "Document a REST endpoint's permissions, parameters, and DTO payload.";
                promptText = substitutePlaceholder(
                        AdminIntroServlet.buildPromptExplorePayload(apiBase),
                        "<PASTE KEYWORD OR /rest/... URL HERE>",
                        strArg(args, "query"));
            }
            case "debug-stuck-endpoint" -> {
                if (!sysadmin) {
                    return rpcErrorResponse(id, -32003, "Forbidden: system administrator privileges required for " + name);
                }
                description = "Investigate why a REST endpoint is slow or stuck (read-only).";
                promptText = substitutePlaceholder(
                        AdminIntroServlet.buildPromptDebugStuck(apiBase, uiBase),
                        "<PASTE REQUEST URL / THREAD DUMP SYMPTOM HERE>",
                        strArg(args, "target"));
            }
            case "trace-rest-error" -> {
                if (!sysadmin) {
                    return rpcErrorResponse(id, -32003, "Forbidden: system administrator privileges required for " + name);
                }
                description = "Trace an unexpected REST error message or status code back to bytecode and handlers.";
                promptText = substitutePlaceholder(
                        AdminIntroServlet.buildPromptTraceError(apiBase),
                        "<PASTE ERROR STRING / LOG FRAGMENT HERE>",
                        strArg(args, "error"));
            }
            case "dual-profile-and-decompile" -> {
                if (!sysadmin) {
                    return rpcErrorResponse(id, -32003, "Forbidden: system administrator privileges required for " + name);
                }
                description = "Diagnose a slow or failing REST endpoint across Live Scalpel runtime traces and REST API Browser bytecode.";
                promptText = substitutePlaceholder(
                        AdminIntroServlet.buildPromptDualWorkflow(apiBase, base + "/rest/scalpel/1"),
                        "<PASTE /rest/... URL HERE>",
                        strArg(args, "target"));
            }
            default -> {
                return rpcErrorResponse(id, -32602, "Unknown prompt: " + name);
            }
        }
        String out = new Json().beginObject()
                .field("description", description)
                .name("messages").beginArray()
                .beginObject()
                .field("role", "user")
                .name("content").beginObject()
                .field("type", "text")
                .field("text", promptText)
                .endObject()
                .endObject()
                .endArray()
                .endObject().toString();
        return rpcResultResponse(id, out);
    }

    private static String substitutePlaceholder(String template, String placeholder, String value) {
        if (value == null || value.isBlank()) {
            return template;
        }
        return template.replace(placeholder, value.trim());
    }

    static String buildToolsList(boolean sysadmin) {
        Json j = new Json().beginObject().name("tools").beginArray();
        tool(j, "search_operations", "Use when you need endpoints by keyword, HTTP method, path, module, plugin, access or DTO class (usesClass); not for a concrete URL (resolve_url). Returns operation keys with method, path and access.",
                Map.ofEntries(
                        Map.entry("q", "string"), Map.entry("method", "string"), Map.entry("path", "string"),
                        Map.entry("module", "string"), Map.entry("plugin", "string"), Map.entry("access", "string"),
                        Map.entry("deprecated", "boolean"), Map.entry("usesClass", "string"),
                        Map.entry("limit", "integer"), Map.entry("offset", "integer"), Map.entry("fields", "string"),
                        Map.entry("format", "string")),
                List.of());
        tool(j, "resolve_url", "Use when you have a concrete URL (full or /rest/...) and need the operation that serves it; not for keyword search (search_operations). Returns matching operation keys and the extracted pathParams; a path over 2,000 characters or 64 segments is refused (url-too-long).",
                Map.of("url", "string", "method", "string", "limit", "integer", "format", "string"),
                List.of("url"));
        tool(j, "get_catalog_summary", "Use first to see the catalog's state: hash, completeness and REST modules (format='brief' is about 200 tokens); not for single endpoints. Returns modules and progress.",
                Map.of("format", "string", "top", "integer"), List.of());
        tool(j, "export_module_openapi", "Use when a client or reviewer needs one REST module as an OpenAPI 3.1.0 document; not for one operation (get_dto_schema). Returns the spec; big modules are large, so set includeSchemas=false or a low schemaDepth.",
                Map.of("module", "string", "includeSchemas", "boolean", "schemaDepth", "integer"),
                List.of("module"));

        if (sysadmin) {
            tool(j, "investigate_operation_context", "Use when you need to understand one endpoint in a single call (op or url): metadata, access, DTO schemas, decompiled handler source and the live implementations of its injected services; not for other classes (decompile_source). Costs a decompile: keep maxLines small.",
                    Map.of("op", "string", "url", "string", "method", "string", "maxLines", "integer",
                            "schemaDepth", "integer", "includeSchemas", "boolean", "includeImplementations", "boolean",
                            "includeSource", "boolean", "lineNumbers", "boolean", "decompiler", "string"),
                    List.of());
            tool(j, "inspect_operation", "Use when you need one operation's reflection details, bundle provenance and handler source (view, scope=method, maxLines); investigate_operation_context gives more in one call. Returns JSON or Markdown.",
                    Map.of("op", "string", "scope", "string", "decompiler", "string", "view", "string",
                            "startLine", "integer", "maxLines", "integer", "lineNumbers", "boolean"),
                    List.of("op"));
            tool(j, "get_dto_schema", "Use when you need to build a valid request body or read a response shape: Draft 2020-12 JSON Schema plus an example payload for a DTO class or an operation's request/response; not for behaviour (decompile_source).",
                    Map.of("class", "string", "op", "string", "fromBundle", "integer", "depth", "integer", "includeExample", "boolean"),
                    List.of());
            tool(j, "inspect_class", "Use when you need a class's fields, methods, enum constants, line-number outline (outline=true) and provenance without decompiling; with fromBundle=B its loadedFrom names the copy bundle B runs, its jar and library version. Not for method bodies (decompile_source scope=method).",
                    Map.of("class", "string", "op", "string", "fromBundle", "integer", "view", "string",
                            "outline", "boolean", "includeImplementations", "boolean"),
                    List.of());
            tool(j, "find_implementations", "Use when you need who implements an interface or abstract class: live OSGi service providers and concrete subtypes (user apps read first); not for callers (find_callers). Returns providers with their bundles; on truncated, narrow with plugin or bundleId.",
                    Map.of("class", "string", "op", "string", "fromBundle", "integer", "bundleId", "integer",
                            "plugin", "string", "includeAbstract", "boolean", "limit", "integer"),
                    List.of());
            tool(j, "find_callers", "Use when you need who calls a class or method (method=, narrowed by packagePrefix or plugin): scans the constant pools of bundles wired to the class's package (user apps first; embedded META-INF/lib jars not read), no decompiling; not for text search (grep_bytecode). Returns calling classes.",
                    Map.of("class", "string", "method", "string", "op", "string", "fromBundle", "integer",
                            "bundleId", "integer", "plugin", "string", "packagePrefix", "string", "limit", "integer"),
                    List.of());
            tool(j, "find_event_listeners", "Use when you need who handles an event class: @EventListener methods (atlassian-event or Spring) for it or, with includeSupertypes (default), a supertype, and legacy listeners, in the bundles wired to its packages; not for who publishes it (find_callers on its constructor). Returns listener classes and methods; host-application listeners are not listed.",
                    Map.of("class", "string", "op", "string", "fromBundle", "integer", "bundleId", "integer",
                            "plugin", "string", "packagePrefix", "string", "includeSupertypes", "boolean", "limit", "integer"),
                    List.of());
            tool(j, "inspect_package", "Use when you need who exports a Java package and at which version, who imports each export, which bundles carry a private copy, and (fromBundle=B) which copy bundle B is wired to; no class loading. Not for one class (inspect_class). Returns exporters, private copies, B's view and the package's classes.",
                    Map.of("name", "string", "fromBundle", "integer", "limit", "integer"),
                    List.of("name"));
            tool(j, "grep_bytecode", "Use when you need where a log line, error message or other text comes from: searches string constants (includeUtf8=true adds UTF-8 names) across active bundles, user apps first (embedded META-INF/lib jars not read), without decompiling; then inspect_class outline=true and find_callers. Returns matching classes.",
                    Map.of("q", "string", "bundleId", "integer", "plugin", "string", "packagePrefix", "string",
                            "caseSensitive", "boolean", "includeUtf8", "boolean", "limit", "integer"),
                    List.of("q"));
            tool(j, "decompile_source", "Use when you need what deployed code does: decompile one method (scope=method, method=, maxLines=150) rather than a whole class; not for fields or signatures (inspect_class). Returns source and loadedFrom; costs seconds and many tokens on big classes. Errors: method-not-found (404, suggestions lists the declared methods), decompile-timeout and decompile-busy (503), decompile-empty (500); decompilerFallback names the other decompiler to try. After decompile-timeout the decompiler may still be running: do not retry the same decompiler, use the one decompilerFallback names.",
                    Map.of("class", "string", "op", "string", "method", "string", "scope", "string", "decompiler", "string",
                            "fromBundle", "integer", "startLine", "integer", "maxLines", "integer",
                            "includeMeta", "boolean", "lineNumbers", "boolean"),
                    List.of());
            tool(j, "traverse_graph", "Use when you need what surrounds a class: typed references across bundle wires (preset='domain', depth 1, 2 at most); not for callers (find_callers). Deeper graphs are slow and large.",
                    Map.ofEntries(
                            Map.entry("class", "string"), Map.entry("op", "string"), Map.entry("fromBundle", "integer"),
                            Map.entry("depth", "integer"), Map.entry("maxNodes", "integer"), Map.entry("includeJdk", "boolean"),
                            Map.entry("excludeLibraries", "boolean"), Map.entry("preset", "string"), Map.entry("edgeKinds", "string"),
                            Map.entry("packagePrefix", "string"), Map.entry("includeSources", "boolean"), Map.entry("decompiler", "string")),
                    List.of());
            tool(j, "search_classes", "Use when you know part of a class name: searches class names across active bundles; not for text inside classes (grep_bytecode). Returns fully qualified names and bundles.",
                    Map.of("q", "string", "limit", "integer", "bundleId", "integer"),
                    List.of("q"));
            tool(j, "inspect_plugin", "Use when you need a plugin's modules, dependencies, bundle, version and enabled time (view='full'); not for its files (read_bundle_resource).",
                    Map.of("key", "string", "view", "string"),
                    List.of("key"));
            tool(j, "list_plugins", "Use when you need installed plugins by name, origin (user|product|bundled) or enabled state. Returns keys, names and versions.",
                    Map.of("q", "string", "origin", "string", "enabled", "boolean", "limit", "integer", "format", "string"),
                    List.of());
            tool(j, "find_servlet_filters", "Use when you need which servlet filters run for a URL and in which order (url=), or a plugin's filters. Returns filters with their plugin and order.",
                    Map.of("url", "string", "plugin", "string", "q", "string", "includeRest", "boolean",
                            "limit", "integer", "format", "string"),
                    List.of());
            tool(j, "get_environment", "Use when you need what this node is: product version, Data Center cluster nodes, JVM and heap, safe paths, plugin and bundle counts (format='brief').",
                    Map.of("format", "string"),
                    List.of());
            tool(j, "read_bundle_resource", "Use when you need a bundle's text files: atlassian-plugin.xml, Spring XML, templates, properties, META-INF/maven/ pom.properties (prefix= lists, path= reads, maxLines slices); not for classes (decompile_source).",
                    Map.of("bundleId", "integer", "plugin", "string", "path", "string", "prefix", "string",
                            "startLine", "integer", "maxLines", "integer", "lineNumbers", "boolean", "limit", "integer"),
                    List.of());
        }
        return j.endArray().endObject().toString();
    }

    private static void tool(Json j, String name, String description, Map<String, String> props, List<String> required) {
        j.beginObject()
                .field("name", name)
                .field("description", description)
                .name("annotations").beginObject()
                .field("readOnlyHint", true)
                .field("destructiveHint", false)
                .field("idempotentHint", true)
                .field("openWorldHint", false)
                .endObject()
                .name("inputSchema").beginObject()
                .field("type", "object")
                .name("properties").beginObject();
        for (Map.Entry<String, String> e : props.entrySet()) {
            j.name(e.getKey()).beginObject().field("type", e.getValue()).endObject();
        }
        if (!props.containsKey("maxChars")) {
            j.name("maxChars").beginObject().field("type", "integer").endObject();
        }
        j.endObject();
        if (!required.isEmpty()) {
            j.strings("required", required);
        }
        j.endObject().endObject();
    }

    static boolean isKnownSysadminTool(String name) {
        return List.of(
                "investigate_operation_context", "inspect_operation", "get_dto_schema", "inspect_class",
                "find_implementations", "find_callers", "find_event_listeners", "inspect_package",
                "grep_bytecode", "decompile_source",
                "traverse_graph", "search_classes", "inspect_plugin", "list_plugins",
                "find_servlet_filters", "get_environment", "read_bundle_resource"
        ).contains(name);
    }

    static String decodeSegment(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            String decoded = URLDecoder.decode(raw, StandardCharsets.UTF_8);
            return decoded.isBlank() ? null : decoded;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    static Response rpcResourceText(Object id, String uri, String mimeType, String text) {
        String out = new Json().beginObject()
                .name("contents").beginArray()
                .beginObject()
                .field("uri", uri)
                .field("mimeType", mimeType)
                .field("text", text == null ? "" : text)
                .endObject()
                .endArray()
                .endObject().toString();
        return rpcResultResponse(id, out);
    }

    static Response rpcToolResult(Object id, Result res, Integer maxChars) {
        return rpcToolText(id, res.json(), res.status() >= 400, maxChars);
    }

    static Response rpcToolText(Object id, String text, boolean isError, Integer maxChars) {
        String capped = AgentMarkdown.truncateToChars(text == null ? "" : text, maxChars);
        Json result = new Json().beginObject()
                .name("content").beginArray()
                .beginObject().field("type", "text").field("text", capped).endObject()
                .endArray()
                .field("isError", isError)
                .endObject();
        return rpcResultResponse(id, result.toString());
    }

    static Response rpcResultResponse(Object id, String rawResultJson) {
        Json j = new Json().beginObject().field("jsonrpc", "2.0");
        writeId(j, id);
        j.name("result").raw(rawResultJson).endObject();
        return Response.ok(j.toString(), RestAuth.JSON_MEDIA_TYPE).header("Cache-Control", "no-store").build();
    }

    static Response rpcErrorResponse(Object id, int code, String message) {
        Json j = new Json().beginObject().field("jsonrpc", "2.0");
        writeId(j, id);
        j.name("error").beginObject()
                .field("code", code)
                .field("message", message)
                .endObject().endObject();
        return Response.ok(j.toString(), RestAuth.JSON_MEDIA_TYPE).header("Cache-Control", "no-store").build();
    }

    private static void writeId(Json j, Object id) {
        j.name("id");
        if (id == null) {
            j.value((String) null);
        } else if (id instanceof Long n) {
            j.value(n.longValue());
        } else if (id instanceof Number n) {
            j.raw(Double.toString(n.doubleValue()));   // echoed as sent, not truncated
        } else {
            j.value(String.valueOf(id));
        }
    }

    /** A tool argument of the wrong type: answered as JSON-RPC -32602, naming the argument. */
    static final class InvalidArgument extends IllegalArgumentException {
        InvalidArgument(String key, String expected) {
            super("argument '" + key + "' must be " + expected);
        }
    }

    static String strArg(Map<String, Object> args, String key) {
        Object v = args.get(key);
        return v instanceof String s ? s : (v == null ? null : String.valueOf(v));
    }

    static String nonBlank(String s, String fallback) {
        return s == null || s.isBlank() ? fallback : s;
    }

    /**
     * A whole number: a JSON integer, a number without a fraction, or a string holding one ({@code "5"}, as many model
     * clients send). Anything else is an {@link InvalidArgument}, never silently the default.
     */
    static Long whole(Map<String, Object> args, String key) {
        Object v = args.get(key);
        if (v == null) {
            return null;
        }
        if (v instanceof Long l) {
            return l;
        }
        if (v instanceof Double d && Double.isFinite(d) && d == Math.rint(d) && Math.abs(d) <= Long.MAX_VALUE) {
            return d.longValue();
        }
        if (v instanceof String s) {
            try {
                return Long.parseLong(s.trim());
            } catch (NumberFormatException ignored) {
                // falls through to the error below
            }
        }
        throw new InvalidArgument(key, "an integer");
    }

    static int intArg(Map<String, Object> args, String key, int fallback) {
        Integer v = intObjArg(args, key);
        return v == null ? fallback : v;
    }

    static Integer intObjArg(Map<String, Object> args, String key) {
        Long v = whole(args, key);
        if (v == null) {
            return null;
        }
        if (v < Integer.MIN_VALUE || v > Integer.MAX_VALUE) {
            throw new InvalidArgument(key, "an integer in int range");
        }
        return v.intValue();
    }

    static long longArg(Map<String, Object> args, String key, long fallback) {
        Long v = whole(args, key);
        return v == null ? fallback : v;
    }

    static Long longObjArg(Map<String, Object> args, String key) {
        return whole(args, key);
    }

    static boolean boolArg(Map<String, Object> args, String key, boolean fallback) {
        Boolean v = boolObjArg(args, key);
        return v == null ? fallback : v;
    }

    /** A boolean, or the string {@code "true"}/{@code "false"}; anything else is an {@link InvalidArgument}. */
    static Boolean boolObjArg(Map<String, Object> args, String key) {
        Object v = args.get(key);
        if (v == null) {
            return null;
        }
        if (v instanceof Boolean b) {
            return b;
        }
        if (v instanceof String s && (s.trim().equalsIgnoreCase("true") || s.trim().equalsIgnoreCase("false"))) {
            return Boolean.parseBoolean(s.trim());
        }
        throw new InvalidArgument(key, "true or false");
    }
}
