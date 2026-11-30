package com.atlassian.labs.restbrowser.inspect;

import com.atlassian.labs.restbrowser.json.Json;
import com.atlassian.labs.restbrowser.spring.LocalBeans;
import com.atlassian.plugin.Plugin;
import com.atlassian.plugin.PluginAccessor;
import com.atlassian.sal.api.ApplicationProperties;
import com.atlassian.sal.api.UrlMode;
import org.osgi.framework.Bundle;
import org.osgi.framework.BundleContext;
import org.osgi.framework.FrameworkUtil;

import java.io.File;
import java.lang.management.ManagementFactory;
import java.lang.management.MemoryUsage;
import java.lang.management.RuntimeMXBean;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.nio.file.Path;
import java.util.Collection;
import java.util.Optional;
import java.util.function.Function;

/**
 * Collects read-only instance, cluster, JVM, heap, safe directory paths, and OSGi/plugin runtime counts for system
 * administrators. Uses {@code java.lang.management} and safe JVM directory properties without exposing {@code -D}
 * system properties, environment variables, credentials, or javaagent arguments.
 */
public final class EnvironmentInspector {

    public record RuntimePaths(String home, String sharedHome, String install, String javaHome, String tempDir) {
    }

    public record RuntimeCounts(int pluginsEnabled, int pluginsTotal, int bundlesActive, int bundlesTotal) {
    }

    private final ClusterInfoCollector clusterInfo;
    private final Function<PluginAccessor, RuntimeCounts> runtimeCountsSupplier;
    private volatile String host;

    public EnvironmentInspector(ClusterInfoCollector clusterInfo) {
        this(clusterInfo, EnvironmentInspector::runtimeCounts, null);
    }

    EnvironmentInspector(ClusterInfoCollector clusterInfo,
                         Function<PluginAccessor, RuntimeCounts> runtimeCountsSupplier,
                         String hostOverride) {
        this.clusterInfo = clusterInfo;
        this.runtimeCountsSupplier = runtimeCountsSupplier == null
                ? EnvironmentInspector::runtimeCounts
                : runtimeCountsSupplier;
        this.host = hostOverride;
    }

    /** Collects a compact JSON snapshot of the running instance, cluster, JVM, heap, paths, and runtime counts. */
    public String collectJson(ApplicationProperties applicationProperties, PluginAccessor pluginAccessor) {
        RuntimeMXBean runtime = ManagementFactory.getRuntimeMXBean();
        MemoryUsage heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
        RuntimePaths paths = runtimePaths(applicationProperties);
        ClusterInfoCollector.ClusterInfo cluster = clusterInfo == null
                ? ClusterInfoCollector.STANDALONE
                : clusterInfo.collect();
        RuntimeCounts counts = runtimeCountsSupplier.apply(pluginAccessor);
        if (counts == null) {
            counts = new RuntimeCounts(0, 0, 0, 0);
        }

        String baseUrl = applicationProperties == null
                ? ""
                : stripTrailingSlashes(nonNull(applicationProperties.getBaseUrl(UrlMode.CANONICAL)));
        String contextPath = applicationProperties == null
                ? ""
                : stripTrailingSlashes(nonNull(applicationProperties.getBaseUrl(UrlMode.RELATIVE)));
        String productName = applicationProperties == null ? "" : nonNull(applicationProperties.getDisplayName());
        String productVersion = applicationProperties == null ? "" : nonNull(applicationProperties.getVersion());
        String productBuild = applicationProperties == null ? "" : nonNull(applicationProperties.getBuildNumber());

        String pluginVersion = LocalBeans.pluginVersion(pluginAccessor);
        boolean scalpelEnabled = LocalBeans.isLiveScalpelEnabled(pluginAccessor);
        String scalpelVersion = scalpelEnabled ? LocalBeans.liveScalpelVersion(pluginAccessor) : "";

        Json j = new Json().beginObject()
                .field("format", 1)
                .field("ts", System.currentTimeMillis())
                .field("baseUrl", baseUrl)
                .field("contextPath", contextPath)
                .field("host", host())
                .field("pid", ProcessHandle.current().pid())
                .field("uptimeMs", runtime.getUptime())
                .field("startTimeMs", runtime.getStartTime())
                .name("product").beginObject()
                .field("name", productName)
                .field("version", productVersion)
                .field("build", productBuild)
                .endObject()
                .name("plugin").beginObject()
                .field("version", pluginVersion)
                .endObject()
                .name("vm").beginObject()
                .field("name", nonNull(runtime.getVmName()))
                .field("version", nonNull(runtime.getVmVersion()))
                .field("vendor", nonNull(runtime.getVmVendor()))
                .field("specVersion", safeProp("java.specification.version"))
                .endObject()
                .name("os").beginObject()
                .field("name", safeProp("os.name"))
                .field("arch", safeProp("os.arch"))
                .field("cpus", Runtime.getRuntime().availableProcessors())
                .endObject()
                .name("heap").beginObject()
                .field("used", heap.getUsed())
                .field("committed", heap.getCommitted())
                .field("max", heap.getMax())
                .endObject()
                .name("cluster").beginObject()
                .field("clustered", cluster.clustered())
                .field("name", cluster.name())
                .field("nodeId", cluster.nodeId())
                .field("nodeName", cluster.nodeName())
                .field("uptimeMs", cluster.uptimeMs())
                .field("nodeCount", cluster.nodeCount())
                .name("nodes").beginArray();
        for (ClusterInfoCollector.ClusterNode node : cluster.nodes()) {
            j.beginObject()
                    .field("id", node.id())
                    .field("name", node.name())
                    .field("address", node.address())
                    .field("state", node.state())
                    .field("local", node.local())
                    .endObject();
        }
        j.endArray().endObject()
                .name("paths").beginObject()
                .field("home", paths.home())
                .field("sharedHome", paths.sharedHome())
                .field("install", paths.install())
                .field("javaHome", paths.javaHome())
                .field("tempDir", paths.tempDir())
                .endObject()
                .name("runtime").beginObject()
                .field("pluginsEnabled", counts.pluginsEnabled())
                .field("pluginsTotal", counts.pluginsTotal())
                .field("bundlesActive", counts.bundlesActive())
                .field("bundlesTotal", counts.bundlesTotal())
                .endObject()
                .name("companions").beginObject()
                .name("liveScalpel").beginObject()
                .field("enabled", scalpelEnabled);
        if (!scalpelVersion.isEmpty()) {
            j.field("version", scalpelVersion);
        }
        return j.endObject().endObject().endObject().toString();
    }

    /**
     * Resolves safe local/shared home, install, Java, and temp directory paths from SAL {@code ApplicationProperties}
     * (reflectively so the same binary runs cleanly across SAL versions and products) plus fixed JVM paths.
     */
    public static RuntimePaths runtimePaths(Object applicationProperties) {
        String localHome = firstNonEmpty(
                invokePath(applicationProperties, "getLocalHomeDirectory"),
                invokePath(applicationProperties, "getHomeDirectory"));
        String sharedHome = invokePath(applicationProperties, "getSharedHomeDirectory");
        if (sharedHome.isEmpty()) {
            sharedHome = firstNonEmpty(
                    safeProp("confluence.home.shared"),
                    safeProp("jira.shared.home"));
        }
        String install = firstNonEmpty(
                safeProp("catalina.base"),
                safeProp("catalina.home"),
                safeProp("user.dir"));
        String javaHome = safeProp("java.home");
        String tempDir = safeProp("java.io.tmpdir");
        return new RuntimePaths(localHome, sharedHome, install, javaHome, tempDir);
    }

    static RuntimeCounts runtimeCounts(PluginAccessor pluginAccessor) {
        int pluginsTotal = 0;
        int pluginsEnabled = 0;
        if (pluginAccessor != null) {
            try {
                Collection<Plugin> plugins = pluginAccessor.getPlugins();
                if (plugins != null) {
                    pluginsTotal = plugins.size();
                    for (Plugin p : plugins) {
                        if (p == null) {
                            continue;
                        }
                        String key = p.getKey();
                        boolean enabled = (key != null && pluginAccessor.isPluginEnabled(key))
                                || "ENABLED".equals(String.valueOf(p.getPluginState()));
                        if (enabled) {
                            pluginsEnabled++;
                        }
                    }
                }
            } catch (RuntimeException | LinkageError ignored) {
                // optional outside full plugin framework
            }
        }

        int bundlesTotal = 0;
        int bundlesActive = 0;
        try {
            Bundle own = FrameworkUtil.getBundle(EnvironmentInspector.class);
            BundleContext ctx = own == null ? null : own.getBundleContext();
            Bundle[] bundles = ctx == null ? null : ctx.getBundles();
            if (bundles != null) {
                bundlesTotal = bundles.length;
                for (Bundle b : bundles) {
                    try {
                        if (b != null && b.getState() == Bundle.ACTIVE) {
                            bundlesActive++;
                        }
                    } catch (RuntimeException | LinkageError ignored) {
                        // bundle concurrently uninstalled
                    }
                }
            }
        } catch (RuntimeException | LinkageError ignored) {
            // outside OSGi
        }
        return new RuntimeCounts(pluginsEnabled, pluginsTotal, bundlesActive, bundlesTotal);
    }

    private static String invokePath(Object target, String methodName) {
        if (target == null) {
            return "";
        }
        try {
            Method m = target.getClass().getMethod(methodName);
            Object v = m.invoke(target);
            if (v instanceof Optional<?> opt) {
                v = opt.orElse(null);
            }
            if (v instanceof Path p) {
                return p.toAbsolutePath().normalize().toString();
            }
            if (v instanceof File f) {
                return f.getAbsolutePath();
            }
            if (v instanceof String s) {
                return s.trim();
            }
        } catch (Exception | LinkageError ignored) {
            // optional across SAL versions / refapp
        }
        return "";
    }

    private static String safeProp(String key) {
        try {
            String v = System.getProperty(key);
            return v == null ? "" : v.trim();
        } catch (SecurityException e) {
            return "";
        }
    }

    private static String firstNonEmpty(String... values) {
        for (String v : values) {
            if (v != null && !v.isBlank()) {
                return v.trim();
            }
        }
        return "";
    }

    private static String stripTrailingSlashes(String value) {
        int end = value.length();
        while (end > 0 && value.charAt(end - 1) == '/') {
            end--;
        }
        return value.substring(0, end);
    }

    private static String nonNull(String s) {
        return s == null ? "" : s.trim();
    }

    private String host() {
        String h = host;
        if (h == null) {
            try {
                h = InetAddress.getLocalHost().getHostName();
            } catch (Exception e) {
                h = "unknown";
            }
            host = h;
        }
        return h;
    }
}
