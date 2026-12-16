package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.labs.restbrowser.decompile.LineSlicer;
import com.atlassian.labs.restbrowser.json.JsonParser;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Renders concise, token-efficient Markdown representations of decompiled Java sources, class metadata, operation
 * bundles, and DTO JSON Schemas for AI coding agents ({@code format=markdown} or {@code Accept: text/markdown}).
 */
public final class AgentMarkdown {

    private AgentMarkdown() {
    }

    /** Caps long Markdown/tool text output cleanly on a line boundary to keep agent responses within context budgets. */
    public static String truncateToChars(String text, Integer maxChars) {
        if (text == null || maxChars == null || maxChars <= 0) {
            return text;
        }
        int limit = Math.max(200, Math.min(200_000, maxChars));
        if (text.length() <= limit) {
            return text;
        }
        String note = "\n\n… [truncated to " + limit + " chars; pass maxChars=0 or narrow scope/maxLines to inspect further]\n";
        // a code block left open would swallow the note: room for a line that closes it, as long as the fence that
        // opened it (four backticks or more when the code holds three)
        int longestFence = 3;
        for (int i = 0, run = 0; i < limit; i++) {
            run = text.charAt(i) == '`' ? run + 1 : 0;
            longestFence = Math.max(longestFence, run);
        }
        int cutMax = Math.max(80, limit - note.length() - 1 - longestFence);
        int nl = text.lastIndexOf('\n', cutMax);
        int cut = nl > cutMax / 2 ? nl : cutMax;
        if (cut > 0 && Character.isHighSurrogate(text.charAt(cut - 1))) {
            cut--;   // never half a character
        }
        String kept = text.substring(0, cut);
        String fence = openFence(kept);
        return kept + (fence == null ? "" : "\n" + fence) + note;
    }

    /**
     * The fence of the code block the text ends in, or null when it ends outside one. A block is opened by a line
     * that starts with three or more backticks and closed by a line of at least as many and nothing else: a line of
     * fewer, or one that goes on after them, is the block's own text.
     */
    private static String openFence(String text) {
        String open = null;
        for (int at = 0; at < text.length(); ) {
            int end = text.indexOf('\n', at);
            int stop = end < 0 ? text.length() : end;
            int from = skipIndent(text, at, stop);
            int to = from;
            while (to < stop && text.charAt(to) == '`') {
                to++;
            }
            if (to - from >= 3) {
                if (open == null) {
                    open = text.substring(from, to);
                } else if (to - from >= open.length() && text.substring(to, stop).isBlank()) {
                    open = null;
                }
            }
            at = stop + 1;
        }
        return open;
    }

    private static int skipIndent(String text, int at, int stop) {
        int i = at;
        while (i < stop && i - at < 3 && text.charAt(i) == ' ') {
            i++;
        }
        return i;
    }

    public static String renderSourceJson(String sourceJson) {
        Map<String, Object> m = safeObject(sourceJson);
        if (m == null || m.containsKey("error")) {
            return renderErrorJson(sourceJson);
        }
        String md = renderSource(
                str(m, "class"),
                str(m, "scope"),
                str(m, "method"),
                str(m, "decompiler"),
                numInt(m.get("startLine"), 1),
                numInt(m.get("endLine"), 1),
                numInt(m.get("totalLines"), 1),
                m.get("truncated") == Boolean.TRUE,
                str(m, "source"),
                m.get("lineNumbers") == Boolean.TRUE,
                false);
        String loaded = loadedFromLines(m);
        int head = md.indexOf("\n\n");
        return loaded.isEmpty() || head < 0 ? md : md.substring(0, head + 1) + loaded + md.substring(head + 1);
    }

    /** The {@code loadedFrom} object as Markdown lines: who serves the class, its jar and library, other copies. */
    @SuppressWarnings("unchecked")
    static String loadedFromLines(Map<String, Object> m) {
        if (!(m.get("loadedFrom") instanceof Map<?, ?> raw)) {
            return "";
        }
        Map<String, Object> o = (Map<String, Object>) raw;
        StringBuilder md = new StringBuilder("- **Served by**: ");
        String servedBy = str(o, "servedBy");
        if ("bundle".equals(servedBy) && o.get("bundle") instanceof Map<?, ?> b) {
            md.append("bundle #").append(b.get("id")).append(" `").append(b.get("symbolicName")).append('`');
        } else {
            md.append("host".equals(servedBy) ? "the host application" : "jdk".equals(servedBy) ? "the JDK" : nonEmpty(servedBy, "unknown"));
        }
        if (o.get("library") instanceof Map<?, ?> lib) {
            String coords = java.util.stream.Stream.of(lib.get("groupId"), lib.get("artifactId"), lib.get("version"))
                    .filter(java.util.Objects::nonNull).map(String::valueOf).collect(java.util.stream.Collectors.joining(":"));
            md.append(" · **Library**: `").append(coords).append("` (from ").append(lib.get("from")).append(')');
        }
        md.append('\n');
        if (!str(o, "location").isEmpty()) {
            md.append("- **Location**: `").append(str(o, "location")).append("`\n");
        }
        if (o.get("alsoCarriedBy") instanceof Map<?, ?> carriers && carriers.get("count") instanceof Number n && n.intValue() > 0) {
            md.append("- **Other copies**: ").append(n).append(" bundle").append(n.intValue() == 1 ? "" : "s").append(" carry their own");
            if (carriers.get("bundles") instanceof List<?> list && !list.isEmpty()) {
                md.append(" (").append(list.stream().filter(x -> x instanceof Map<?, ?>).map(x -> {
                    Map<?, ?> b = (Map<?, ?>) x;
                    return "#" + b.get("id") + " `" + b.get("symbolicName") + "`";
                }).collect(java.util.stream.Collectors.joining(", "))).append(n.intValue() > list.size() ? ", …" : "").append(')');
            }
            if (carriers.get("truncated") == Boolean.TRUE) {
                md.append(" (more may exist: the look ran out of time)");
            }
            md.append('\n');
        }
        if (!str(o, "note").isEmpty()) {
            md.append("- **Note**: ").append(str(o, "note")).append('\n');
        }
        return md.toString();
    }

    public static String renderSource(String className, String scope, String methodName, String decompiler,
                                      int startLine, int endLine, int totalLines, boolean truncated,
                                      String source, boolean alreadyNumbered, boolean lineNumbers) {
        StringBuilder md = new StringBuilder(source.length() + 256);
        md.append("# ").append(nonEmpty(className, "Java Source")).append('\n');
        md.append("- **Scope**: `").append(nonEmpty(scope, "class")).append('`');
        if (methodName != null && !methodName.isBlank()) {
            md.append(" (`").append(methodName).append("`)");
        }
        md.append(" · **Decompiler**: ").append(nonEmpty(decompiler, "Vineflower"));
        md.append(" · **Lines**: ").append(startLine).append('-').append(endLine).append(" / ").append(totalLines);
        if (truncated && endLine < totalLines) {
            md.append(" _(sliced; use `startLine=").append(endLine + 1).append("` to continue)_");
        } else if (truncated) {
            md.append(" _(sliced; no lines after these)_");
        }
        md.append("\n\n");
        String body = (lineNumbers && !alreadyNumbered)
                ? LineSlicer.formatWithLineNumbers(source, startLine)
                : source;
        appendCodeBlock(md, "java", body);
        return md.toString();
    }

    public static String renderClassJson(String classJson) {
        Map<String, Object> m = safeObject(classJson);
        if (m == null || m.containsKey("error")) {
            return renderErrorJson(classJson);
        }
        StringBuilder md = new StringBuilder(1024);
        String name = str(m, "name");
        md.append("# ").append(nonEmpty(name, "Class")).append("\n\n");
        String kind = str(m, "kind");
        String mods = str(m, "modifiers");
        md.append("- **Declaration**: `").append((mods.isEmpty() ? "" : mods + " ") + nonEmpty(kind, "class")).append(" ")
                .append(str(m, "simpleName")).append("` (`package`: `").append(str(m, "package")).append("`)\n");
        if (m.get("superclass") != null) {
            md.append("- **Extends**: `").append(m.get("superclass")).append("`\n");
        }
        List<String> ifaces = strList(m.get("interfaces"));
        if (!ifaces.isEmpty()) {
            md.append("- **Implements**: ").append(joinCode(ifaces)).append('\n');
        }
        appendProvenance(md, m);
        List<String> enums = strList(m.get("enumConstants"));
        if (!enums.isEmpty()) {
            md.append("\n## Enum Constants\n\n").append(joinCode(enums)).append('\n');
        }
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> fields = m.get("fields") instanceof List<?> l ? (List<Map<String, Object>>) l : List.of();
        if (!fields.isEmpty()) {
            md.append("\n## Fields\n\n| Name | Type | Serialized | Modifiers |\n| --- | --- | --- | --- |\n");
            for (Map<String, Object> f : fields) {
                md.append("| `").append(escPipe(str(f, "name"))).append("` | `")
                        .append(escPipe(nonEmpty(str(f, "shortType"), str(f, "type")))).append("` | `")
                        .append(escPipe(str(f, "serializedName"))).append("` | `")
                        .append(escPipe(str(f, "modifiers"))).append("` |\n");
            }
        }
        List<String> methods = strList(m.get("methods"));
        if (!methods.isEmpty()) {
            md.append("\n## Methods (").append(m.get("methodCount")).append(")\n\n");
            for (String sig : methods) {
                md.append("- `").append(sig).append("`\n");
            }
        }
        appendOutlineTable(md, m.get("outline"));
        appendServiceList(md, m.get("osgiServices"), "OSGi Services");
        appendImplList(md, m.get("implementations"));
        return md.toString();
    }

    public static String renderResourceJson(String resourceJson) {
        Map<String, Object> m = safeObject(resourceJson);
        if (m == null || m.containsKey("error")) {
            return renderErrorJson(resourceJson);
        }
        StringBuilder md = new StringBuilder(1024);
        md.append("# Bundle #").append(m.get("bundleId")).append(' ');
        if (m.containsKey("path")) {
            String path = str(m, "path");
            md.append('`').append(path).append("`\n\n");
            md.append("- **Lines**: ").append(numInt(m.get("startLine"), 1))
                    .append('-').append(numInt(m.get("endLine"), 1))
                    .append(" / ").append(numInt(m.get("totalLines"), 1)).append('\n');
            if (m.get("bundle") != null) {
                md.append("- **Bundle**: `").append(m.get("bundle")).append("`\n");
            }
            if (m.get("plugin") != null) {
                md.append("- **Plugin**: `").append(m.get("plugin")).append("`\n");
            }
            md.append('\n');
            appendCodeBlock(md, langForPath(path), str(m, "content"));
            return md.toString();
        }
        md.append("Resources (").append(m.get("count")).append(")\n\n");
        if (m.get("entries") instanceof List<?> list) {
            for (Object item : list) {
                if (item instanceof Map<?, ?> e) {
                    md.append("- [`").append(e.get("kind")).append("`] `").append(e.get("path")).append("`\n");
                }
            }
        }
        return md.toString();
    }

    @SuppressWarnings("unchecked")
    public static String renderContextJson(String contextJson) {
        Map<String, Object> root = safeObject(contextJson);
        if (root == null || root.containsKey("error")) {
            return renderErrorJson(contextJson);
        }
        StringBuilder md = new StringBuilder(2048);
        md.append("# Investigation Context `").append(str(root, "key")).append("`\n\n");
        if (root.get("catalog") instanceof Map<?, ?> catRaw) {
            Map<String, Object> cat = (Map<String, Object>) catRaw;
            md.append("- **Endpoint**: `").append(str(cat, "method")).append(' ').append(str(cat, "fullPath")).append("`\n");
            if (cat.get("access") != null) md.append("- **Access**: `").append(cat.get("access")).append("`\n");
            if (cat.get("summary") != null) md.append("- **Summary**: ").append(cat.get("summary")).append('\n');
        }
        if (root.get("details") instanceof Map<?, ?> detRaw) {
            appendProvenance(md, (Map<String, Object>) detRaw);
        }
        if (root.get("requestBody") instanceof Map<?, ?> reqRaw) {
            appendSchemaBlock(md, "Request Body (`" + ((Map<?, ?>) reqRaw).get("javaType") + "`)", (Map<String, Object>) reqRaw);
        }
        if (root.get("responseBody") instanceof Map<?, ?> respRaw) {
            appendSchemaBlock(md, "Response Body (`" + ((Map<?, ?>) respRaw).get("javaType") + "`)", (Map<String, Object>) respRaw);
        }
        if (root.get("source") instanceof Map<?, ?> srcRaw) {
            Map<String, Object> src = (Map<String, Object>) srcRaw;
            if (!src.containsKey("error")) {
                md.append("\n## Source (").append(str(src, "decompiler")).append(", lines ")
                        .append(numInt(src.get("startLine"), 1)).append('-').append(numInt(src.get("endLine"), 1))
                        .append(" / ").append(numInt(src.get("totalLines"), 1)).append(")\n\n");
                appendCodeBlock(md, "java", str(src, "source"));
            }
        }
        if (root.get("dependencies") instanceof List<?> deps && !deps.isEmpty()) {
            md.append("\n## Injected Dependencies\n\n");
            for (Object d : deps) {
                if (d instanceof Map<?, ?> dm) {
                    md.append("- `").append(dm.get("type")).append('`');
                    if (dm.get("field") != null) md.append(" (`").append(dm.get("field")).append("`)");
                    List<String> impls = strList(dm.get("implementations"));
                    if (!impls.isEmpty()) md.append(" → ").append(joinCode(impls));
                    md.append('\n');
                }
            }
        }
        return md.toString();
    }

    @SuppressWarnings("unchecked")
    private static void appendOutlineTable(StringBuilder md, Object raw) {
        if (!(raw instanceof List<?> list) || list.isEmpty()) {
            return;
        }
        md.append("\n## Bytecode Outline\n\n| Method | Lines | Signature |\n| --- | --- | --- |\n");
        for (Object item : list) {
            if (item instanceof Map<?, ?> m) {
                int s = numInt(m.get("startLine"), 0);
                int e = numInt(m.get("endLine"), 0);
                String range = s > 0 ? (s + "-" + Math.max(s, e)) : "-";
                md.append("| `").append(escPipe(String.valueOf(m.get("name")))).append("` | ")
                        .append(range).append(" | `").append(escPipe(String.valueOf(m.get("signature")))).append("` |\n");
            }
        }
    }

    @SuppressWarnings("unchecked")
    private static void appendServiceList(StringBuilder md, Object raw, String heading) {
        if (!(raw instanceof List<?> list) || list.isEmpty()) {
            return;
        }
        md.append("\n## ").append(heading).append("\n\n");
        for (Object item : list) {
            if (item instanceof Map<?, ?> m) {
                md.append("- Service #").append(m.get("serviceId")).append(" (bundle #").append(m.get("bundleId")).append(')');
                if (m.get("beanName") != null) md.append(" bean `").append(m.get("beanName")).append('`');
                md.append('\n');
            }
        }
    }

    @SuppressWarnings("unchecked")
    private static void appendImplList(StringBuilder md, Object raw) {
        if (!(raw instanceof List<?> list) || list.isEmpty()) {
            return;
        }
        md.append("\n## Implementations\n\n");
        for (Object item : list) {
            if (item instanceof Map<?, ?> m) {
                md.append("- `").append(m.get("class")).append("` (").append(m.get("via")).append(", bundle #")
                        .append(m.get("bundleId")).append(")\n");
            }
        }
    }

    private static String langForPath(String path) {
        int dot = path.lastIndexOf('.');
        String ext = dot >= 0 ? path.substring(dot + 1).toLowerCase(java.util.Locale.ROOT) : "";
        return switch (ext) {
            case "xml", "svg", "html", "htm" -> "xml";
            case "json" -> "json";
            case "yaml", "yml" -> "yaml";
            case "js", "mjs" -> "javascript";
            case "css" -> "css";
            case "properties" -> "properties";
            case "md" -> "markdown";
            default -> "text";
        };
    }

    public static String renderOperationBundle(String bundleJson) {
        Map<String, Object> root = safeObject(bundleJson);
        if (root == null || root.containsKey("error")) {
            return renderErrorJson(bundleJson);
        }
        StringBuilder md = new StringBuilder(2048);
        md.append("# Operation `").append(str(root, "key")).append("`\n\n");
        if (root.get("details") instanceof Map<?, ?> rawDet) {
            @SuppressWarnings("unchecked")
            Map<String, Object> det = (Map<String, Object>) rawDet;
            if (det.get("method") instanceof Map<?, ?> rawM) {
                @SuppressWarnings("unchecked")
                Map<String, Object> method = (Map<String, Object>) rawM;
                md.append("- **Handler**: `").append(str(method, "class")).append('#').append(str(method, "name")).append("`\n");
                md.append("- **Signature**: `").append(str(method, "signature")).append("`\n");
                List<String> anns = strList(method.get("annotations"));
                if (!anns.isEmpty()) {
                    md.append("- **Annotations**: ").append(joinCode(anns)).append('\n');
                }
            }
            appendProvenance(md, det);
        }
        if (root.get("source") instanceof Map<?, ?> rawSrc) {
            @SuppressWarnings("unchecked")
            Map<String, Object> src = (Map<String, Object>) rawSrc;
            if (src.containsKey("error")) {
                md.append("\n_Source unavailable_: `").append(str(src, "error")).append("`\n");
            } else {
                String code = str(src, "source");
                int start = numInt(src.get("startLine"), 1);
                int end = numInt(src.get("endLine"), 1);
                int total = numInt(src.get("totalLines"), end);
                md.append("\n## Source (").append(str(src, "decompiler")).append(", ")
                        .append(str(src, "scope")).append(" lines ").append(start).append('-').append(end)
                        .append(" / ").append(total).append(")\n\n");
                appendCodeBlock(md, "java", code);
            }
        }
        return md.toString();
    }

    public static String renderSchemaJson(String schemaResponseJson) {
        Map<String, Object> root = safeObject(schemaResponseJson);
        if (root == null || root.containsKey("error")) {
            return renderErrorJson(schemaResponseJson);
        }
        StringBuilder md = new StringBuilder(1024);
        if (root.containsKey("class")) {
            md.append("# Schema `").append(str(root, "class")).append("`\n\n");
            appendSchemaBlock(md, null, root);
        } else {
            md.append("# Operation Schemas `").append(str(root, "key")).append("`\n\n");
            if (root.get("requestBody") instanceof Map<?, ?> req) {
                @SuppressWarnings("unchecked")
                Map<String, Object> reqMap = (Map<String, Object>) req;
                appendSchemaBlock(md, "Request Body (`" + str(reqMap, "javaType") + "`)", reqMap);
            }
            if (root.get("responseBody") instanceof Map<?, ?> resp) {
                @SuppressWarnings("unchecked")
                Map<String, Object> respMap = (Map<String, Object>) resp;
                appendSchemaBlock(md, "Response Body (`" + str(respMap, "javaType") + "`)", respMap);
            }
        }
        return md.toString();
    }

    @SuppressWarnings("unchecked")
    public static String renderEnvironmentJson(String envJson) {
        Map<String, Object> root = safeObject(envJson);
        if (root == null || root.containsKey("error")) {
            return renderErrorJson(envJson);
        }
        StringBuilder md = new StringBuilder(1024);
        Map<String, Object> prod = root.get("product") instanceof Map<?, ?> p ? (Map<String, Object>) p : Map.of();
        String prodName = nonEmpty(str(prod, "name"), "Instance");
        String prodVer = str(prod, "version");
        String build = str(prod, "build");
        md.append("# Environment: ").append(prodName);
        if (!prodVer.isEmpty()) {
            md.append(' ').append(prodVer);
        }
        if (!build.isEmpty()) {
            md.append(" (build `").append(build).append("`)");
        }
        md.append("\n\n");
        if (!str(root, "baseUrl").isEmpty()) {
            md.append("- **Base URL**: `").append(str(root, "baseUrl")).append("`\n");
        }
        if (!str(root, "host").isEmpty()) {
            md.append("- **Host / PID**: `").append(str(root, "host")).append("` (pid `")
                    .append(root.get("pid")).append("`)\n");
        }
        if (root.get("plugin") instanceof Map<?, ?> pl && !str((Map<String, Object>) pl, "version").isEmpty()) {
            md.append("- **REST API Browser**: `").append(str((Map<String, Object>) pl, "version")).append("`\n");
        }
        if (root.get("vm") instanceof Map<?, ?> vmRaw) {
            Map<String, Object> vm = (Map<String, Object>) vmRaw;
            md.append("- **JVM**: ").append(str(vm, "vendor")).append(' ').append(str(vm, "name"))
                    .append(" (`").append(str(vm, "specVersion")).append("` / `").append(str(vm, "version")).append("`)\n");
        }
        if (root.get("os") instanceof Map<?, ?> osRaw) {
            Map<String, Object> os = (Map<String, Object>) osRaw;
            md.append("- **OS**: ").append(str(os, "name")).append(' ').append(str(os, "arch"))
                    .append(" (").append(os.get("cpus")).append(" CPUs)\n");
        }
        if (root.get("heap") instanceof Map<?, ?> heapRaw) {
            Map<String, Object> heap = (Map<String, Object>) heapRaw;
            long usedMb = numLong(heap.get("used")) / (1024 * 1024);
            long comMb = numLong(heap.get("committed")) / (1024 * 1024);
            long maxMb = numLong(heap.get("max")) / (1024 * 1024);
            md.append("- **Heap**: ").append(usedMb).append(" MiB used / ")
                    .append(comMb).append(" MiB committed / ").append(maxMb).append(" MiB max\n");
        }
        if (root.get("runtime") instanceof Map<?, ?> rtRaw) {
            Map<String, Object> rt = (Map<String, Object>) rtRaw;
            md.append("- **Runtime**: ").append(rt.get("pluginsEnabled")).append('/').append(rt.get("pluginsTotal"))
                    .append(" plugins enabled, ").append(rt.get("bundlesActive")).append('/').append(rt.get("bundlesTotal"))
                    .append(" OSGi bundles active\n");
        }
        if (root.get("companions") instanceof Map<?, ?> compRaw
                && compRaw.get("liveScalpel") instanceof Map<?, ?> lsRaw) {
            Map<String, Object> ls = (Map<String, Object>) lsRaw;
            md.append("- **Live Scalpel**: ").append(ls.get("enabled") == Boolean.TRUE
                    ? "enabled (`" + str(ls, "version") + "`)" : "not active").append('\n');
        }
        if (root.get("cluster") instanceof Map<?, ?> clRaw) {
            Map<String, Object> cl = (Map<String, Object>) clRaw;
            boolean clustered = cl.get("clustered") == Boolean.TRUE;
            md.append("\n## Cluster (").append(clustered ? "Clustered" : "Standalone")
                    .append(", ").append(cl.get("nodeCount")).append(" node(s))\n\n");
            if (cl.get("nodes") instanceof List<?> nodes && !nodes.isEmpty()) {
                md.append("| Node ID | Name | Address | State | Local |\n| --- | --- | --- | --- | --- |\n");
                for (Object item : nodes) {
                    if (item instanceof Map<?, ?> nRaw) {
                        Map<String, Object> n = (Map<String, Object>) nRaw;
                        md.append("| `").append(escPipe(str(n, "id"))).append("` | ")
                                .append(escPipe(str(n, "name"))).append(" | `")
                                .append(escPipe(str(n, "address"))).append("` | ")
                                .append(escPipe(str(n, "state"))).append(" | ")
                                .append(n.get("local") == Boolean.TRUE ? "yes" : "no").append(" |\n");
                    }
                }
            }
        }
        if (root.get("paths") instanceof Map<?, ?> pathsRaw) {
            Map<String, Object> paths = (Map<String, Object>) pathsRaw;
            md.append("\n## Directories\n\n");
            for (String key : List.of("home", "sharedHome", "install", "javaHome", "tempDir")) {
                String v = str(paths, key);
                if (!v.isEmpty()) {
                    md.append("- **").append(key).append("**: `").append(v).append("`\n");
                }
            }
        }
        return md.toString();
    }

    /**
     * A compact plain-text environment brief (about 6 lines, ~120 tokens) in the style of the catalog brief:
     * product and node, JVM and heap, cluster nodes, runtime counts and companions, the home, shared home and install
     * directories, and the base URL. The Markdown form adds the Java home and temp directories.
     */
    @SuppressWarnings("unchecked")
    public static String renderEnvironmentBrief(String envJson) {
        Map<String, Object> root = safeObject(envJson);
        if (root == null || root.containsKey("error")) {
            return renderErrorJson(envJson);
        }
        Map<String, Object> prod = root.get("product") instanceof Map<?, ?> p ? (Map<String, Object>) p : Map.of();
        Map<String, Object> cl = root.get("cluster") instanceof Map<?, ?> c ? (Map<String, Object>) c : Map.of();
        StringBuilder sb = new StringBuilder(384);
        String prodLabel = (nonEmpty(str(prod, "name"), "Atlassian") + " " + str(prod, "version")).trim();
        sb.append("ENV ").append(prodLabel);
        if (!str(prod, "build").isEmpty()) {
            sb.append(" (build ").append(str(prod, "build")).append(')');
        }
        if (!str(cl, "nodeId").isEmpty()) {
            sb.append(" | node:").append(str(cl, "nodeId"));
        }
        long uptimeMs = numLong(root.get("uptimeMs"));
        if (uptimeMs > 0) {
            sb.append(" | up ").append(compactDuration(uptimeMs));
        }
        if (root.get("plugin") instanceof Map<?, ?> pl && !str((Map<String, Object>) pl, "version").isEmpty()) {
            sb.append(" | rab ").append(str((Map<String, Object>) pl, "version"));
        }
        sb.append('\n');

        List<String> line2 = new ArrayList<>();
        if (root.get("vm") instanceof Map<?, ?> vmRaw) {
            Map<String, Object> vm = (Map<String, Object>) vmRaw;
            line2.add(("jvm: " + str(vm, "vendor") + " " + nonEmpty(str(vm, "version"), str(vm, "specVersion"))).trim());
        }
        if (root.get("os") instanceof Map<?, ?> osRaw) {
            Map<String, Object> os = (Map<String, Object>) osRaw;
            line2.add("os: " + (str(os, "name") + " " + str(os, "arch")).trim() + " (" + str(os, "cpus") + " cpus)");
        }
        if (root.get("heap") instanceof Map<?, ?> heapRaw) {
            Map<String, Object> heap = (Map<String, Object>) heapRaw;
            long used = numLong(heap.get("used"));
            long max = numLong(heap.get("max"));
            String heapText = "heap: " + used / (1024 * 1024) + "/" + (max > 0 ? max / (1024 * 1024) : "?") + " MiB";
            if (max > 0) {
                heapText += " (" + Math.round(used * 100.0 / max) + "%)";
            }
            line2.add(heapText);
        }
        if (!line2.isEmpty()) {
            sb.append(String.join(" | ", line2)).append('\n');
        }

        if (!cl.isEmpty()) {
            boolean clustered = cl.get("clustered") == Boolean.TRUE;
            sb.append("cluster: ").append(clustered ? "clustered" : "standalone")
                    .append(", ").append(nonEmpty(str(cl, "nodeCount"), "1")).append(" node(s)");
            if (cl.get("nodes") instanceof List<?> nodes && !nodes.isEmpty()) {
                List<String> parts = new ArrayList<>();
                for (Object item : nodes) {
                    if (item instanceof Map<?, ?> nRaw) {
                        Map<String, Object> n = (Map<String, Object>) nRaw;
                        String state = str(n, "state");
                        parts.add(nonEmpty(str(n, "id"), str(n, "name"))
                                + (n.get("local") == Boolean.TRUE ? "*" : "")
                                + (state.isEmpty() ? "" : " " + state));
                    }
                }
                if (!parts.isEmpty()) {
                    sb.append(": ").append(String.join(", ", parts));
                }
            }
            sb.append('\n');
        }

        List<String> line4 = new ArrayList<>();
        if (root.get("runtime") instanceof Map<?, ?> rtRaw) {
            Map<String, Object> rt = (Map<String, Object>) rtRaw;
            line4.add("plugins " + str(rt, "pluginsEnabled") + "/" + str(rt, "pluginsTotal") + " enabled");
            line4.add("bundles " + str(rt, "bundlesActive") + "/" + str(rt, "bundlesTotal") + " active");
        }
        if (root.get("companions") instanceof Map<?, ?> compRaw
                && compRaw.get("liveScalpel") instanceof Map<?, ?> lsRaw) {
            Map<String, Object> ls = (Map<String, Object>) lsRaw;
            line4.add("live-scalpel: " + (ls.get("enabled") == Boolean.TRUE
                    ? nonEmpty(str(ls, "version"), "enabled") : "off"));
        }
        if (!line4.isEmpty()) {
            sb.append(String.join(" | ", line4)).append('\n');
        }
        if (root.get("paths") instanceof Map<?, ?> pathsRaw) {
            Map<String, Object> paths = (Map<String, Object>) pathsRaw;
            List<String> dirs = new ArrayList<>();
            for (String[] kv : new String[][]{{"home", "home"}, {"sharedHome", "shared"}, {"install", "install"}}) {
                String v = str(paths, kv[0]);
                if (!v.isEmpty()) {
                    dirs.add(kv[1] + " " + v);
                }
            }
            if (!dirs.isEmpty()) {
                sb.append("paths: ").append(String.join(" | ", dirs)).append('\n');
            }
        }
        if (!str(root, "baseUrl").isEmpty()) {
            sb.append("baseUrl: ").append(str(root, "baseUrl")).append('\n');
        }
        return sb.toString();
    }

    static String compactDuration(long ms) {
        long minutes = Math.max(0L, ms) / 60_000L;
        long days = minutes / (60 * 24);
        long hours = (minutes / 60) % 24;
        long mins = minutes % 60;
        if (days > 0) {
            return days + "d " + hours + "h";
        }
        if (hours > 0) {
            return hours + "h " + mins + "m";
        }
        return mins + "m";
    }

    @SuppressWarnings("unchecked")
    public static String renderPluginsJson(String pluginsJson) {
        Map<String, Object> root = safeObject(pluginsJson);
        if (root == null || root.containsKey("error")) {
            return renderErrorJson(pluginsJson);
        }
        StringBuilder md = new StringBuilder(1024);
        md.append("# Atlassian Plugins (").append(root.get("totalMatches")).append(" matching of ")
                .append(root.get("totalPlugins")).append(" total; ")
                .append(root.get("enabledCount")).append(" enabled, ")
                .append(root.get("userInstalledCount")).append(" user-installed)\n\n");
        if (!(root.get("plugins") instanceof List<?> list) || list.isEmpty()) {
            md.append("_No plugins matched._\n");
            return md.toString();
        }
        md.append("| Key | Name | Version | Origin | State | Modules | Bundle |\n| --- | --- | --- | --- | --- | --- | --- |\n");
        for (Object item : list) {
            if (item instanceof Map<?, ?> raw) {
                Map<String, Object> p = (Map<String, Object>) raw;
                md.append("| `").append(escPipe(str(p, "key"))).append("` | ")
                        .append(escPipe(str(p, "name"))).append(" | `")
                        .append(escPipe(str(p, "version"))).append("` | ")
                        .append(escPipe(str(p, "origin"))).append(" | ")
                        .append(escPipe(str(p, "state"))).append(" | ")
                        .append(p.get("enabledModuleCount")).append('/').append(p.get("moduleCount")).append(" | #")
                        .append(p.get("bundleId")).append(" |\n");
            }
        }
        if (root.get("truncated") == Boolean.TRUE) {
            md.append("\n_Truncated at limit ").append(root.get("limit")).append("._\n");
        }
        return md.toString();
    }

    @SuppressWarnings("unchecked")
    public static String renderFiltersJson(String filtersJson) {
        Map<String, Object> root = safeObject(filtersJson);
        if (root == null || root.containsKey("error")) {
            return renderErrorJson(filtersJson);
        }
        StringBuilder md = new StringBuilder(1024);
        String url = str(root, "url");
        md.append("# Servlet Filters (").append(root.get("count")).append(" of ")
                .append(root.get("totalFilters")).append(" total");
        if (!url.isEmpty()) {
            md.append(" for `").append(url).append('`');
        }
        md.append(")\n\n");
        if (!(root.get("filters") instanceof List<?> list) || list.isEmpty()) {
            md.append("_No servlet filters matched._\n");
            return md.toString();
        }
        md.append("| Location | Weight | Plugin | Filter Class | Paths |\n| --- | --- | --- | --- | --- |\n");
        for (Object item : list) {
            if (item instanceof Map<?, ?> raw) {
                Map<String, Object> f = (Map<String, Object>) raw;
                String pKey = f.get("plugin") instanceof Map<?, ?> pm ? str((Map<String, Object>) pm, "key") : "";
                List<String> paths = strList(f.get("paths"));
                md.append("| `").append(escPipe(str(f, "location"))).append("` | ")
                        .append(f.get("weight")).append(" | `")
                        .append(escPipe(pKey)).append("` | `")
                        .append(escPipe(str(f, "className"))).append("` | ")
                        .append(escPipe(joinCode(paths))).append(" |\n");
            }
        }
        return md.toString();
    }

    public static String renderErrorJson(String json) {
        Map<String, Object> m = safeObject(json);
        if (m == null) {
            return json == null ? "" : json;
        }
        StringBuilder md = new StringBuilder("**Error**: `").append(str(m, "error")).append("`");
        if (m.get("hint") != null) {
            md.append("\n\n**Hint**: ").append(m.get("hint"));
        }
        List<String> sug = strList(m.get("suggestions"));
        if (!sug.isEmpty()) {
            md.append("\n\n**Suggestions**:\n");
            for (String s : sug) {
                md.append("- `").append(s).append("`\n");
            }
        }
        // a failed decompile: the other decompiler to try, and what the one that ran complained of
        if (m.get("decompilerFallback") != null) {
            md.append(sug.isEmpty() ? "\n\n" : "\n").append("**Decompiler fallback**: `").append(m.get("decompilerFallback")).append("`");
        }
        List<String> warnings = strList(m.get("warnings"));
        if (!warnings.isEmpty()) {
            md.append(md.charAt(md.length() - 1) == '\n' ? "\n" : "\n\n").append("**Warnings**:\n");
            for (String w : warnings) {
                md.append("- ").append(w).append('\n');
            }
        }
        return md.toString();
    }

    public static void appendCodeBlock(StringBuilder md, String lang, String code) {
        String body = code == null ? "" : code;
        String fence = "```";
        while (body.contains(fence)) {
            fence += "`";
        }
        md.append(fence).append(lang == null ? "" : lang).append('\n')
                .append(body);
        if (!body.endsWith("\n")) {
            md.append('\n');
        }
        md.append(fence).append('\n');
    }

    private static void appendSchemaBlock(StringBuilder md, String heading, Map<String, Object> entry) {
        if (heading != null) {
            md.append("## ").append(heading).append("\n\n");
        }
        if (entry.containsKey("error")) {
            md.append("_Unavailable_: `").append(str(entry, "error")).append("`\n\n");
            return;
        }
        if (entry.containsKey("schema")) {
            md.append("### JSON Schema\n\n");
            appendCodeBlock(md, "json", toSimpleJson(entry.get("schema")));
        }
        if (entry.containsKey("example")) {
            md.append("\n### Example\n\n");
            appendCodeBlock(md, "json", toSimpleJson(entry.get("example")));
        }
    }

    private static void appendProvenance(StringBuilder md, Map<String, Object> m) {
        if (m.get("bundle") instanceof Map<?, ?> b) {
            md.append("- **Bundle**: #").append(b.get("id")).append(" `")
                    .append(b.get("symbolicName")).append("` ").append(b.get("version"))
                    .append(" (").append(b.get("state")).append(")\n");
        }
        if (m.get("plugin") instanceof Map<?, ?> p) {
            md.append("- **Plugin**: `").append(p.get("key")).append("` (")
                    .append(p.get("name")).append(", ").append(p.get("origin")).append(")\n");
        }
        md.append(loadedFromLines(m));
    }

    private static String toSimpleJson(Object value) {
        com.atlassian.labs.restbrowser.json.Json j = new com.atlassian.labs.restbrowser.json.Json();
        writeAny(j, value);
        return j.toString();
    }

    @SuppressWarnings("unchecked")
    private static void writeAny(com.atlassian.labs.restbrowser.json.Json j, Object v) {
        if (v == null) {
            j.value((String) null);
        } else if (v instanceof Boolean b) {
            j.value(b);
        } else if (v instanceof Long l) {
            j.value(l);
        } else if (v instanceof Integer i) {
            j.value(i.longValue());
        } else if (v instanceof Number n) {
            j.raw(n.toString());
        } else if (v instanceof String s) {
            j.value(s);
        } else if (v instanceof List<?> list) {
            j.beginArray();
            for (Object item : list) {
                writeAny(j, item);
            }
            j.endArray();
        } else if (v instanceof Map<?, ?> map) {
            j.beginObject();
            for (Map.Entry<String, Object> e : ((Map<String, Object>) map).entrySet()) {
                j.name(e.getKey());
                writeAny(j, e.getValue());
            }
            j.endObject();
        } else {
            j.value(String.valueOf(v));
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> safeObject(String json) {
        try {
            return json == null || json.isBlank() ? null : JsonParser.parseObject(json);
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static String str(Map<String, Object> m, String key) {
        Object v = m.get(key);
        return v == null ? "" : String.valueOf(v);
    }

    private static List<String> strList(Object raw) {
        if (!(raw instanceof List<?> list)) {
            return List.of();
        }
        return list.stream().map(String::valueOf).toList();
    }

    private static int numInt(Object raw, int fallback) {
        return raw instanceof Number n ? n.intValue() : fallback;
    }

    private static long numLong(Object raw) {
        return raw instanceof Number n ? n.longValue() : 0L;
    }

    private static String joinCode(List<String> items) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) sb.append(", ");
            sb.append('`').append(items.get(i)).append('`');
        }
        return sb.toString();
    }

    private static String nonEmpty(String s, String fallback) {
        return s == null || s.isBlank() ? fallback : s;
    }

    private static String escPipe(String s) {
        return s.replace("|", "\\|");
    }
}
