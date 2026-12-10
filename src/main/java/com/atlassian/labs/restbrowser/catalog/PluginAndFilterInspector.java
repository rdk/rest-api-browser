package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.labs.restbrowser.catalog.OperationDetails.Result;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiBundleInspector;
import com.atlassian.labs.restbrowser.jaxrs.ReflectiveBridge;
import com.atlassian.labs.restbrowser.json.Json;
import com.atlassian.plugin.ModuleDescriptor;
import com.atlassian.plugin.Plugin;
import com.atlassian.plugin.PluginAccessor;
import com.atlassian.plugin.PluginInformation;
import org.osgi.framework.Bundle;
import org.osgi.framework.BundleContext;
import org.osgi.framework.FrameworkUtil;

import java.net.URI;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.Dictionary;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Enumerates installed Atlassian plugins and enabled servlet filters (without instantiating lazy filter modules or
 * importing optional servlet descriptor classes).
 */
public final class PluginAndFilterInspector {

    private static final int DEFAULT_PLUGIN_LIMIT = 100;
    private static final int MAX_PLUGIN_LIMIT = 500;
    private static final int DEFAULT_FILTER_LIMIT = 100;
    private static final int MAX_FILTER_LIMIT = 200;

    private record PluginRow(String key, String name, String version, String vendor, String origin,
                             String state, boolean enabled, int moduleCount, int enabledModuleCount,
                             long bundleId, String description) {
    }

    private record FilterRow(String completeKey, String key, String name, String description,
                             String className, String location, int weight, List<String> paths,
                             List<String> dispatchers, boolean isRestModule,
                             String pluginKey, String pluginName, String pluginVersion,
                             String pluginOrigin, long bundleId) {
    }

    private PluginAndFilterInspector() {
    }

    public static Result listPlugins(PluginAccessor pluginAccessor, ProductAdapter product,
                                     String q, String originFilter, Boolean enabledFilter, int rawLimit) {
        if (pluginAccessor == null) {
            return new Result(200, new Json().beginObject()
                    .field("format", 1)
                    .field("totalPlugins", 0)
                    .field("enabledCount", 0)
                    .field("userInstalledCount", 0)
                    .field("totalMatches", 0)
                    .field("limit", clamp(rawLimit, DEFAULT_PLUGIN_LIMIT, MAX_PLUGIN_LIMIT))
                    .field("truncated", false)
                    .name("plugins").beginArray().endArray()
                    .endObject().toString());
        }

        int limit = clamp(rawLimit, DEFAULT_PLUGIN_LIMIT, MAX_PLUGIN_LIMIT);
        String needle = q == null ? "" : q.trim().toLowerCase(Locale.ROOT);
        String normOrigin = normalizeOriginFilter(originFilter);
        Map<String, Long> bundleIds = buildBundleIdIndex();

        Collection<Plugin> all = pluginAccessor.getPlugins();
        int totalPlugins = 0;
        int enabledCount = 0;
        int userInstalledCount = 0;
        List<PluginRow> matched = new ArrayList<>();

        if (all != null) {
            for (Plugin p : all) {
                if (p == null || p.getKey() == null) {
                    continue;
                }
                totalPlugins++;
                String key = p.getKey();
                boolean enabled = safeIsPluginEnabled(pluginAccessor, p, key);
                if (enabled) {
                    enabledCount++;
                }
                String origin = originOf(product, p);
                if ("user".equals(origin)) {
                    userInstalledCount++;
                }
                if (!normOrigin.isEmpty() && !normOrigin.equals(origin)) {
                    continue;
                }
                if (enabledFilter != null && enabledFilter != enabled) {
                    continue;
                }
                PluginInformation info = p.getPluginInformation();
                String name = p.getName() == null ? key : p.getName();
                String version = info == null ? null : blankToNull(info.getVersion());
                String vendor = info == null ? null : blankToNull(info.getVendorName());
                String desc = info == null ? null : OsgiBundleInspector.clip(info.getDescription());
                if (!needle.isEmpty()
                        && !containsIgnoreCase(key, needle)
                        && !containsIgnoreCase(name, needle)
                        && !containsIgnoreCase(vendor, needle)
                        && !containsIgnoreCase(desc, needle)) {
                    continue;
                }

                Collection<ModuleDescriptor<?>> mods = safeModuleDescriptors(p);
                int modCount = mods == null ? 0 : mods.size();
                int enabledModCount = 0;
                if (mods != null) {
                    for (ModuleDescriptor<?> md : mods) {
                        if (md != null && safeIsModuleEnabled(md)) {
                            enabledModCount++;
                        }
                    }
                }
                long bundleId = bundleIds.getOrDefault(key, -1L);
                matched.add(new PluginRow(
                        key, name, version, vendor, origin, String.valueOf(p.getPluginState()),
                        enabled, modCount, enabledModCount, bundleId, desc));
            }
        }

        matched.sort(Comparator
                .comparingInt((PluginRow r) -> originRank(r.origin))
                .thenComparing(PluginRow::key));

        int totalMatches = matched.size();
        boolean truncated = totalMatches > limit;
        List<PluginRow> slice = truncated ? matched.subList(0, limit) : matched;

        Json j = new Json().beginObject()
                .field("format", 1)
                .field("totalPlugins", totalPlugins)
                .field("enabledCount", enabledCount)
                .field("userInstalledCount", userInstalledCount)
                .field("totalMatches", totalMatches)
                .field("limit", limit)
                .field("truncated", truncated)
                .name("plugins").beginArray();
        for (PluginRow r : slice) {
            j.beginObject()
                    .field("key", r.key)
                    .field("name", r.name)
                    .optional("version", r.version)
                    .optional("vendor", r.vendor)
                    .field("origin", r.origin)
                    .field("state", r.state)
                    .field("enabled", r.enabled)
                    .field("moduleCount", r.moduleCount)
                    .field("enabledModuleCount", r.enabledModuleCount)
                    .field("bundleId", r.bundleId)
                    .endObject();
        }
        j.endArray().endObject();
        return new Result(200, j.toString());
    }

    @SuppressWarnings("deprecation")
    public static Result findServletFilters(PluginAccessor pluginAccessor, ProductAdapter product,
                                              String rawUrl, String pluginKeyFilter, String q,
                                              boolean includeRest, int rawLimit) {
        int limit = clamp(rawLimit, DEFAULT_FILTER_LIMIT, MAX_FILTER_LIMIT);
        String normalizedUrl = normalizeUrlPath(rawUrl);
        if (pluginAccessor == null) {
            return new Result(200, new Json().beginObject()
                    .field("format", 1)
                    .optional("url", normalizedUrl)
                    .field("includeRest", includeRest)
                    .field("totalFilters", 0)
                    .field("count", 0)
                    .field("truncated", false)
                    .name("filters").beginArray().endArray()
                    .endObject().toString());
        }

        String pluginFilter = pluginKeyFilter == null ? "" : pluginKeyFilter.trim();
        String needle = q == null ? "" : q.trim().toLowerCase(Locale.ROOT);
        Map<String, Long> bundleIds = buildBundleIdIndex();

        int totalFilters = 0;
        List<FilterRow> matched = new ArrayList<>();
        for (ModuleDescriptor<?> md : pluginAccessor.getEnabledModuleDescriptorsByClass(ModuleDescriptor.class)) {
                if (md == null || !isServletFilterDescriptor(md)) {
                    continue;
                }
                String type = md.getClass().getName();
                boolean isRest = ModuleDiscovery.REST_V1_DESCRIPTOR.equals(type)
                        || ModuleDiscovery.REST_V2_DESCRIPTOR.equals(type);
                if (isRest && !includeRest) {
                    continue;
                }
                totalFilters++;

                List<String> paths = readPaths(md);
                String location = readLocation(md);
                int weight = readWeight(md);
                List<String> dispatchers = readDispatchers(md);
                String className = readModuleClassName(md);

                Plugin plugin = safePlugin(md);
                String pKey = plugin != null && plugin.getKey() != null
                        ? plugin.getKey()
                        : blankToNull(md.getPluginKey());
                PluginInformation info = plugin == null ? null : plugin.getPluginInformation();
                String pName = plugin == null ? pKey : blankToNull(plugin.getName());
                String pVersion = info == null ? null : blankToNull(info.getVersion());
                String pOrigin = originOf(product, plugin);
                long bundleId = pKey == null ? -1L : bundleIds.getOrDefault(pKey, -1L);

                if (!pluginFilter.isEmpty() && (pKey == null || !pKey.equalsIgnoreCase(pluginFilter))) {
                    continue;
                }
                if (normalizedUrl != null && !matchesAnyPath(paths, normalizedUrl)) {
                    continue;
                }

                String completeKey = md.getCompleteKey();
                String key = md.getKey();
                String name = blankToNull(md.getName());
                String desc = OsgiBundleInspector.clip(md.getDescription());
                if (!needle.isEmpty()
                        && !containsIgnoreCase(completeKey, needle)
                        && !containsIgnoreCase(key, needle)
                        && !containsIgnoreCase(name, needle)
                        && !containsIgnoreCase(className, needle)
                        && !containsIgnoreCase(pKey, needle)
                        && !anyContainsIgnoreCase(paths, needle)) {
                    continue;
                }

                matched.add(new FilterRow(
                        completeKey, key, name, desc, className, location, weight,
                        paths, dispatchers, isRest, pKey, pName, pVersion, pOrigin, bundleId));
        }

        matched.sort(Comparator
                .comparingInt((FilterRow r) -> locationOrder(r.location))
                .thenComparingInt(FilterRow::weight)
                .thenComparing(r -> r.completeKey == null ? "" : r.completeKey));

        int totalMatched = matched.size();
        boolean truncated = totalMatched > limit;
        List<FilterRow> slice = truncated ? matched.subList(0, limit) : matched;

        Json j = new Json().beginObject()
                .field("format", 1)
                .optional("url", normalizedUrl)
                .field("includeRest", includeRest)
                .field("totalFilters", totalFilters)
                .field("count", slice.size())
                .field("totalMatches", totalMatched)
                .field("limit", limit)
                .field("truncated", truncated)
                .name("filters").beginArray();
        for (FilterRow r : slice) {
            j.beginObject()
                    .field("completeKey", r.completeKey)
                    .optional("key", r.key)
                    .optional("name", r.name)
                    .optional("description", r.description)
                    .optional("className", r.className)
                    .field("location", r.location)
                    .field("weight", r.weight)
                    .strings("paths", r.paths)
                    .strings("dispatchers", r.dispatchers)
                    .field("isRestModule", r.isRestModule);
            if (r.pluginKey != null) {
                j.name("plugin").beginObject()
                        .field("key", r.pluginKey)
                        .optional("name", r.pluginName)
                        .optional("version", r.pluginVersion)
                        .optional("origin", r.pluginOrigin)
                        .endObject();
            }
            j.field("bundleId", r.bundleId)
                    .endObject();
        }
        j.endArray().endObject();
        return new Result(200, j.toString());
    }

    /**
     * Evaluates Atlassian servlet filter {@code <url-pattern>} semantics against a normalized request path.
     * Supports {@code /*}, prefix {@code /prefix/*} (matching {@code /prefix} and {@code /prefix/...}), extension
     * {@code *.ext}, general {@code *} globs, and exact matches.
     */
    public static boolean matchesFilterPattern(String pattern, String requestPath) {
        if (pattern == null || pattern.isBlank() || requestPath == null || requestPath.isBlank()) {
            return false;
        }
        String pat = pattern.trim();
        String path = stripQueryAndFragment(requestPath.trim());
        if (!path.startsWith("/")) {
            path = "/" + path;
        }
        if ("/*".equals(pat) || "*".equals(pat)) {
            return true;
        }
        if (pat.startsWith("*.") && pat.indexOf('*', 1) < 0) {
            return path.endsWith(pat.substring(1));
        }
        if (pat.endsWith("/*") && pat.indexOf('*') == pat.length() - 1) {
            String prefix = pat.substring(0, pat.length() - 2);
            if (prefix.isEmpty()) {
                return true;
            }
            return path.equals(prefix) || path.startsWith(prefix + "/");
        }
        if (!pat.contains("*")) {
            return path.equals(pat);
        }
        return compileGlob(pat).matcher(path).matches();
    }

    static String normalizeUrlPath(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return null;
        }
        String s = rawUrl.trim();
        if (s.regionMatches(true, 0, "http://", 0, 7) || s.regionMatches(true, 0, "https://", 0, 8)) {
            try {
                URI uri = URI.create(s);
                s = uri.getRawPath();
            } catch (IllegalArgumentException ignored) {
                // fall through with raw string
            }
        }
        s = stripQueryAndFragment(s == null ? "" : s);
        if (s.isEmpty()) {
            return "/";
        }
        return s.startsWith("/") ? s : "/" + s;
    }

    static boolean matchesAnyPath(List<String> patterns, String normalizedPath) {
        if (patterns == null || patterns.isEmpty()) {
            return false;
        }
        String restSuffix = null;
        int restIdx = normalizedPath.indexOf("/rest/");
        if (restIdx > 0) {
            restSuffix = normalizedPath.substring(restIdx);
        }
        for (String pattern : patterns) {
            if (matchesFilterPattern(pattern, normalizedPath)
                    || (restSuffix != null && matchesFilterPattern(pattern, restSuffix))) {
                return true;
            }
        }
        return false;
    }

    private static Pattern compileGlob(String glob) {
        StringBuilder regex = new StringBuilder(glob.length() + 16).append('^');
        int start = 0;
        for (int idx = glob.indexOf('*'); idx >= 0; idx = glob.indexOf('*', start)) {
            if (idx > start) {
                regex.append(Pattern.quote(glob.substring(start, idx)));
            }
            regex.append(".*");
            start = idx + 1;
        }
        if (start < glob.length()) {
            regex.append(Pattern.quote(glob.substring(start)));
        }
        return Pattern.compile(regex.toString());
    }

    private static String stripQueryAndFragment(String s) {
        int q = s.indexOf('?');
        int h = s.indexOf('#');
        int cut = q >= 0 && h >= 0 ? Math.min(q, h) : Math.max(q, h);
        return cut >= 0 ? s.substring(0, cut) : s;
    }

    private static boolean isServletFilterDescriptor(ModuleDescriptor<?> md) {
        for (Class<?> c = md.getClass(); c != null && c != Object.class; c = c.getSuperclass()) {
            if (c.getSimpleName().contains("ServletFilterModuleDescriptor")) {
                return true;
            }
        }
        return ReflectiveBridge.findMethod(md.getClass(), "getLocation", null) != null
                && ReflectiveBridge.findMethod(md.getClass(), "getPaths", null) != null;
    }

    private static List<String> readPaths(ModuleDescriptor<?> md) {
        try {
            Object raw = ReflectiveBridge.call(md, "getPaths");
            if (raw instanceof Collection<?> col) {
                List<String> out = new ArrayList<>(col.size());
                for (Object item : col) {
                    if (item != null) {
                        String s = String.valueOf(item).trim();
                        if (!s.isEmpty()) {
                            out.add(s);
                        }
                    }
                }
                return List.copyOf(out);
            }
        } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) {
            // best effort
        }
        return List.of();
    }

    private static String readLocation(ModuleDescriptor<?> md) {
        try {
            Object raw = ReflectiveBridge.call(md, "getLocation");
            if (raw != null) {
                String norm = String.valueOf(raw).trim().toLowerCase(Locale.ROOT).replace('_', '-');
                if (!norm.isEmpty()) {
                    return norm;
                }
            }
        } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) {
            // default below
        }
        return "before-dispatch";
    }

    private static int readWeight(ModuleDescriptor<?> md) {
        try {
            Object raw = ReflectiveBridge.call(md, "getWeight");
            if (raw instanceof Number n) {
                return n.intValue();
            }
        } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) {
            // default weight in Atlassian servlet filters is 100
        }
        return 100;
    }

    private static List<String> readDispatchers(ModuleDescriptor<?> md) {
        Set<String> out = new LinkedHashSet<>();
        for (String method : new String[]{"getDispatcherTypes", "getDispatcherConditions"}) {
            try {
                Object raw = ReflectiveBridge.call(md, method);
                if (raw instanceof Collection<?> col && !col.isEmpty()) {
                    for (Object item : col) {
                        if (item != null) {
                            String s = String.valueOf(item).trim();
                            if (!s.isEmpty()) {
                                out.add(s);
                            }
                        }
                    }
                    if (!out.isEmpty()) {
                        return List.copyOf(out);
                    }
                }
            } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) {
                // try fallback
            }
        }
        return List.of();
    }

    private static String readModuleClassName(ModuleDescriptor<?> md) {
        try {
            Object raw = ReflectiveBridge.call(md, "getModuleClassName");
            if (raw instanceof String s && !s.isBlank()) {
                return s.trim();
            }
        } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) {
            // try field
        }
        try {
            Object raw = ReflectiveBridge.field(md, "moduleClassName");
            if (raw instanceof String s && !s.isBlank()) {
                return s.trim();
            }
        } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) {
            // fall back to getModuleClass() without ever calling getModule()
        }
        try {
            Class<?> cls = md.getModuleClass();
            return cls == null ? null : cls.getName();
        } catch (RuntimeException | LinkageError ignored) {
            return null;
        }
    }

    private static int locationOrder(String location) {
        if (location == null) {
            return 4;
        }
        return switch (location) {
            case "after-encoding" -> 0;
            case "before-login" -> 1;
            case "before-decoration" -> 2;
            case "before-dispatch" -> 3;
            default -> 4;
        };
    }

    private static String originOf(ProductAdapter product, Plugin plugin) {
        if (product != null) {
            String origin = product.origin(plugin);
            if (origin != null && !origin.isBlank()) {
                return origin;
            }
        }
        if (plugin == null) {
            return "bundled";
        }
        try {
            if (!plugin.isBundledPlugin()) {
                return "user";
            }
            return plugin.isSystemPlugin() ? "product" : "bundled";
        } catch (RuntimeException | LinkageError e) {
            return "bundled";
        }
    }

    private static String normalizeOriginFilter(String originFilter) {
        if (originFilter == null || originFilter.isBlank()) {
            return "";
        }
        String norm = originFilter.trim().toLowerCase(Locale.ROOT);
        return "app".equals(norm) ? "user" : norm;
    }

    private static int originRank(String origin) {
        return switch (origin) {
            case "user" -> 0;
            case "product" -> 1;
            default -> 2;
        };
    }

    private static Map<String, Long> buildBundleIdIndex() {
        Map<String, Long> byKey = new HashMap<>();
        try {
            Bundle self = FrameworkUtil.getBundle(PluginAndFilterInspector.class);
            BundleContext ctx = self == null ? null : self.getBundleContext();
            Bundle[] bundles = ctx == null ? null : ctx.getBundles();
            if (bundles != null) {
                for (Bundle b : bundles) {
                    if (b == null) {
                        continue;
                    }
                    try {
                        long id = b.getBundleId();
                        Dictionary<String, String> headers = OsgiBundleInspector.rawHeaders(b);
                        String pluginKey = headers == null ? null : headers.get("Atlassian-Plugin-Key");
                        if (pluginKey != null && !pluginKey.isBlank()) {
                            byKey.putIfAbsent(pluginKey.trim(), id);
                        }
                        String sym = b.getSymbolicName();
                        if (sym != null && !sym.isBlank()) {
                            byKey.putIfAbsent(sym.trim(), id);
                        }
                    } catch (RuntimeException | LinkageError ignored) {
                        // bundle concurrently uninstalled
                    }
                }
            }
        } catch (RuntimeException | LinkageError ignored) {
            // outside OSGi container
        }
        return byKey;
    }

    private static boolean safeIsPluginEnabled(PluginAccessor pluginAccessor, Plugin p, String key) {
        try {
            if (pluginAccessor.isPluginEnabled(key)) {
                return true;
            }
            return "ENABLED".equals(String.valueOf(p.getPluginState()));
        } catch (RuntimeException | LinkageError e) {
            return false;
        }
    }

    private static Collection<ModuleDescriptor<?>> safeModuleDescriptors(Plugin p) {
        try {
            return p.getModuleDescriptors();
        } catch (RuntimeException | LinkageError e) {
            return null;
        }
    }

    private static boolean safeIsModuleEnabled(ModuleDescriptor<?> md) {
        try {
            return md.isEnabled();
        } catch (RuntimeException | LinkageError e) {
            return false;
        }
    }

    private static Plugin safePlugin(ModuleDescriptor<?> md) {
        try {
            return md.getPlugin();
        } catch (RuntimeException | LinkageError e) {
            return null;
        }
    }

    private static boolean containsIgnoreCase(String value, String lowerNeedle) {
        return value != null && value.toLowerCase(Locale.ROOT).contains(lowerNeedle);
    }

    private static boolean anyContainsIgnoreCase(List<String> values, String lowerNeedle) {
        for (String v : values) {
            if (containsIgnoreCase(v, lowerNeedle)) {
                return true;
            }
        }
        return false;
    }

    private static int clamp(int raw, int def, int max) {
        return raw <= 0 ? def : Math.min(max, raw);
    }

    private static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s.trim();
    }
}
