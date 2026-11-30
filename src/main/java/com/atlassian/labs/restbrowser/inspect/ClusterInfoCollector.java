package com.atlassian.labs.restbrowser.inspect;

import org.osgi.framework.Bundle;
import org.osgi.framework.BundleContext;
import org.osgi.framework.FrameworkUtil;
import org.osgi.framework.ServiceReference;

import java.lang.reflect.Method;
import java.net.InetSocketAddress;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.function.Supplier;

/**
 * Read-only cluster and node topology collector using OSGi service reflection.
 *
 * <p>Discovers Confluence ({@code com.atlassian.confluence.cluster.ClusterManager}) or Jira
 * ({@code com.atlassian.jira.cluster.ClusterManager}) cluster metadata without compile-time product imports
 * so the bundle stays product-neutral across Jira, Confluence, refapp, and standalone JVMs. Cached for 15 s
 * and degrades safely to {@link #STANDALONE} outside OSGi or when unclustered.
 */
public final class ClusterInfoCollector {

    public static final int MAX_NODES = 64;
    public static final long DEFAULT_TTL_MS = 15_000L;

    static final String CONFLUENCE_CLUSTER_MANAGER = "com.atlassian.confluence.cluster.ClusterManager";
    static final String JIRA_CLUSTER_MANAGER = "com.atlassian.jira.cluster.ClusterManager";

    public record ClusterNode(String id, String name, String address, String state, boolean local) {
    }

    public record ClusterInfo(boolean clustered, String name, String nodeId, String nodeName,
                              long uptimeMs, int nodeCount, List<ClusterNode> nodes) {
    }

    public static final ClusterInfo STANDALONE = new ClusterInfo(false, "", "", "", -1L, 1, List.of());

    private record Cached(long builtAtMs, ClusterInfo info) {
    }

    private final Supplier<ClusterInfo> supplier;
    private final long ttlMs;
    private volatile Cached cache;

    public ClusterInfoCollector(Supplier<ClusterInfo> supplier) {
        this(supplier, DEFAULT_TTL_MS);
    }

    public ClusterInfoCollector(Supplier<ClusterInfo> supplier, long ttlMs) {
        this.supplier = supplier;
        this.ttlMs = Math.max(0L, ttlMs);
    }

    /** Creates a collector backed by live OSGi cluster services, cached for 15 s. */
    public static ClusterInfoCollector forOsgi() {
        return new ClusterInfoCollector(ClusterInfoCollector::discoverFromOsgi, DEFAULT_TTL_MS);
    }

    /** Creates a collector returning a fixed snapshot (for deterministic tests). */
    public static ClusterInfoCollector fixed(ClusterInfo info) {
        ClusterInfo safe = sanitize(info);
        return new ClusterInfoCollector(() -> safe, 0L);
    }

    public ClusterInfo collect() {
        long now = System.currentTimeMillis();
        Cached c = cache;
        if (ttlMs > 0L && c != null && now - c.builtAtMs() < ttlMs) {
            return c.info();
        }
        ClusterInfo fresh;
        try {
            fresh = supplier == null ? STANDALONE : supplier.get();
        } catch (RuntimeException | LinkageError e) {
            fresh = STANDALONE;
        }
        ClusterInfo safe = sanitize(fresh);
        cache = new Cached(now, safe);
        return safe;
    }

    private static ClusterInfo sanitize(ClusterInfo info) {
        if (info == null) {
            return STANDALONE;
        }
        List<ClusterNode> nodes = info.nodes() == null ? List.of() : info.nodes();
        if (nodes.size() > MAX_NODES) {
            nodes = List.copyOf(nodes.subList(0, MAX_NODES));
        } else {
            nodes = List.copyOf(nodes);
        }
        int count = info.nodeCount() > 0 ? info.nodeCount() : Math.max(1, nodes.size());
        return new ClusterInfo(
                info.clustered(),
                nonNull(info.name()),
                nonNull(info.nodeId()),
                nonNull(info.nodeName()),
                info.uptimeMs(),
                count,
                nodes);
    }

    private static ClusterInfo discoverFromOsgi() {
        Bundle own;
        try {
            own = FrameworkUtil.getBundle(ClusterInfoCollector.class);
        } catch (RuntimeException | LinkageError e) {
            return STANDALONE;
        }
        BundleContext ctx = own == null ? null : own.getBundleContext();
        if (ctx == null) {
            return STANDALONE;
        }
        ClusterInfo fallback = null;
        ClusterInfo conf = collectForInterface(ctx, CONFLUENCE_CLUSTER_MANAGER, true);
        if (conf != null) {
            if (conf.clustered() || !conf.nodes().isEmpty()) {
                return conf;
            }
            fallback = conf;
        }
        ClusterInfo jira = collectForInterface(ctx, JIRA_CLUSTER_MANAGER, false);
        if (jira != null) {
            if (jira.clustered() || !jira.nodes().isEmpty()) {
                return jira;
            }
            if (fallback == null) {
                fallback = jira;
            }
        }
        return fallback != null ? fallback : STANDALONE;
    }

    private static ClusterInfo collectForInterface(BundleContext ctx, String className, boolean confluence) {
        ServiceReference<?>[] refs;
        try {
            refs = ctx.getAllServiceReferences(className, null);
        } catch (Exception | LinkageError e) {
            return null;
        }
        if (refs == null || refs.length == 0) {
            return null;
        }
        ClusterInfo fallback = null;
        for (ServiceReference<?> ref : refs) {
            Object svc = null;
            try {
                svc = ctx.getService(ref);
                if (svc == null) {
                    continue;
                }
                ClusterInfo parsed = confluence ? readConfluenceClusterManager(svc) : readJiraClusterManager(svc);
                if (parsed.clustered() || !parsed.nodes().isEmpty()) {
                    return parsed;
                }
                if (fallback == null && (!parsed.nodeId().isEmpty() || !parsed.nodeName().isEmpty())) {
                    fallback = parsed;
                }
            } catch (RuntimeException | LinkageError ignored) {
                // continue scanning any remaining service registrations
            } finally {
                if (svc != null) {
                    try {
                        ctx.ungetService(ref);
                    } catch (RuntimeException ignored) {
                    }
                }
            }
        }
        return fallback;
    }

    static ClusterInfo readConfluenceClusterManager(Object cm) {
        if (cm == null) {
            return STANDALONE;
        }
        boolean clustered = asBool(invoke0(cm, "isClustered"));
        Object ci = invoke0(cm, "getClusterInformation");
        String clusterName = asStr(invoke0(ci, "getName"));
        int memberCount = asInt(invoke0(ci, "getMemberCount"), -1);
        long uptimeMs = asLong(invoke0(cm, "getClusterUptime"), -1L);

        Object thisNode = invoke0(cm, "getThisNodeInformation");
        String nodeId = asStr(invoke0(thisNode, "getAnonymizedNodeIdentifier"));
        String nodeName = unwrapOptionalStr(invoke0(thisNode, "humanReadableNodeName"));

        List<ClusterNode> nodes = new ArrayList<>();
        Object all = invoke0(cm, "getAllNodesInformation");
        if (all instanceof Iterable<?> it) {
            for (Object n : it) {
                if (n == null) {
                    continue;
                }
                if (nodes.size() >= MAX_NODES) {
                    break;
                }
                String id = asStr(invoke0(n, "getAnonymizedNodeIdentifier"));
                String name = unwrapOptionalStr(invoke0(n, "humanReadableNodeName"));
                String addr = formatSocketAddress(invoke0(n, "getLocalSocketAddress"));
                boolean local = asBool(invoke0(n, "isLocal")) || (!nodeId.isEmpty() && nodeId.equals(id));
                nodes.add(new ClusterNode(id, name, addr, "ACTIVE", local));
            }
        }
        nodes.sort(Comparator
                .comparing(ClusterNode::local).reversed()
                .thenComparing(n -> n.name().toLowerCase(Locale.ROOT))
                .thenComparing(ClusterNode::id));

        if ((nodeId.isEmpty() || nodeName.isEmpty()) && !nodes.isEmpty()) {
            for (ClusterNode n : nodes) {
                if (n.local()) {
                    if (nodeId.isEmpty()) {
                        nodeId = n.id();
                    }
                    if (nodeName.isEmpty()) {
                        nodeName = n.name();
                    }
                    break;
                }
            }
        }
        if (!clustered && nodes.isEmpty() && nodeId.isEmpty() && nodeName.isEmpty()) {
            return STANDALONE;
        }
        int nodeCount = !nodes.isEmpty() ? nodes.size() : (memberCount > 0 ? memberCount : 1);
        return new ClusterInfo(clustered, clusterName, nodeId, nodeName, uptimeMs, nodeCount, List.copyOf(nodes));
    }

    static ClusterInfo readJiraClusterManager(Object cm) {
        if (cm == null) {
            return STANDALONE;
        }
        boolean clustered = asBool(invoke0(cm, "isClustered"));
        String nodeId = asStr(invoke0(cm, "getNodeId"));

        Object all = invoke0(cm, "getAllNodes");
        if (!(all instanceof Iterable<?>) || isEmptyIterable((Iterable<?>) all)) {
            all = invoke0(cm, "findLiveNodes");
        }
        List<ClusterNode> nodes = new ArrayList<>();
        if (all instanceof Iterable<?> it) {
            for (Object n : it) {
                if (n == null) {
                    continue;
                }
                if (nodes.size() >= MAX_NODES) {
                    break;
                }
                String id = asStr(invoke0(n, "getNodeId"));
                String st = asStr(invoke0(n, "getState")).toUpperCase(Locale.ROOT);
                if (st.isEmpty()) {
                    st = asBool(invoke0(n, "isAlive")) ? "ACTIVE" : "OFFLINE";
                }
                String addr = asStr(invoke0(n, "getIp"));
                boolean local = !nodeId.isEmpty() && nodeId.equals(id);
                nodes.add(new ClusterNode(id, "", addr, st, local));
            }
        }
        nodes.sort(Comparator
                .comparing(ClusterNode::local).reversed()
                .thenComparing(n -> !"ACTIVE".equalsIgnoreCase(n.state()))
                .thenComparing(ClusterNode::id));

        if (!clustered && nodes.isEmpty() && nodeId.isEmpty()) {
            return STANDALONE;
        }
        int nodeCount = !nodes.isEmpty() ? nodes.size() : 1;
        return new ClusterInfo(clustered, "", nodeId, "", -1L, nodeCount, List.copyOf(nodes));
    }

    private static Object invoke0(Object target, String methodName) {
        if (target == null) {
            return null;
        }
        try {
            Method m = target.getClass().getMethod(methodName);
            m.setAccessible(true);
            return m.invoke(target);
        } catch (Exception | LinkageError e) {
            return null;
        }
    }

    private static boolean isEmptyIterable(Iterable<?> it) {
        return it == null || !it.iterator().hasNext();
    }

    private static String formatSocketAddress(Object addr) {
        if (addr instanceof InetSocketAddress isa) {
            String host = nonNull(isa.getHostString());
            int port = isa.getPort();
            return !host.isEmpty() && port > 0 ? host + ":" + port : host;
        }
        return addr == null ? "" : addr.toString().trim();
    }

    private static String unwrapOptionalStr(Object val) {
        if (val instanceof Optional<?> opt) {
            Object inner = opt.orElse(null);
            return inner == null ? "" : inner.toString().trim();
        }
        return asStr(val);
    }

    private static String asStr(Object val) {
        return val == null ? "" : val.toString().trim();
    }

    private static String nonNull(String s) {
        return s == null ? "" : s.trim();
    }

    private static boolean asBool(Object val) {
        return val instanceof Boolean b && b;
    }

    private static int asInt(Object val, int fallback) {
        return val instanceof Number n ? n.intValue() : fallback;
    }

    private static long asLong(Object val, long fallback) {
        return val instanceof Number n ? n.longValue() : fallback;
    }
}
