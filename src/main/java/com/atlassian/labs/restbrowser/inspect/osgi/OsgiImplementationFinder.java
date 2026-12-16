package com.atlassian.labs.restbrowser.inspect.osgi;

import com.atlassian.labs.restbrowser.inspect.BytecodeReader;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector.ClassHierarchy;
import org.osgi.framework.Bundle;
import org.osgi.framework.BundleContext;
import org.osgi.framework.Constants;
import org.osgi.framework.FrameworkUtil;
import org.osgi.framework.InvalidSyntaxException;
import org.osgi.framework.ServiceReference;

import java.net.URL;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.Set;
import java.util.function.BiFunction;
import java.util.function.Function;
import java.util.function.Predicate;

/**
 * Finds live OSGi service providers (without dereferencing lazy services) and concrete implementing/extending classes
 * via bytecode hierarchy inspection scoped to wired OSGi bundles. Zero Atlassian coupling.
 */
public final class OsgiImplementationFinder {

    private static final long TIME_BUDGET_MS = 4_000L;
    private static final int MAX_SCANNED_CLASSES = 8_000;
    private static final int ACC_FINAL = 0x0010;

    public record OsgiServiceHit(long serviceId, long bundleId, String bundleLabel, String pluginKey,
                                 String beanName, int ranking, List<String> objectClass) {
    }

    public record ImplHit(String fqcn, String simpleName, String kind, boolean isAbstract, long bundleId,
                          String bundleLabel, String pluginKey, String via) {
    }

    public record ImplementationResult(List<OsgiServiceHit> services, List<ImplHit> implementations,
                                       int scannedBundles, int scannedClasses, boolean truncated) {
    }

    private OsgiImplementationFinder() {
    }

    /** Fast lookup returning live OSGi service providers without scanning bundle bytecode. */
    public static List<OsgiServiceHit> findServicesOnly(String targetFqcn, Function<Bundle, String> pluginKeyForBundle) {
        if (targetFqcn == null || targetFqcn.isBlank()) {
            return List.of();
        }
        List<OsgiServiceHit> hits = new ArrayList<>();
        try {
            Bundle self = FrameworkUtil.getBundle(OsgiImplementationFinder.class);
            BundleContext ctx = self == null ? null : self.getBundleContext();
            if (ctx != null) {
                collectServiceReferences(ctx, targetFqcn, hits, new LinkedHashSet<>(), pluginKeyForBundle);
            }
        } catch (RuntimeException | LinkageError ignored) {
            // outside OSGi
        }
        return List.copyOf(hits);
    }

    /**
     * The live services of a type and its subtypes in the bundles that can see it: the bundles wired to its package
     * (a type the host application serves is exported by the system bundle), the bundles that register it as a
     * service, and, step by step, the bundles wired to the package of a subtype found on the way, so
     * {@code FooImpl extends AbstractFoo} is found when {@code AbstractFoo} sits in another bundle than {@code Foo}.
     * With a bundle or plugin filter only that scope is read. The bundles {@code scanFirst} accepts are read before
     * the others, so the class cap and the time budget cut those last.
     */
    public static ImplementationResult find(String targetFqcn, Class<?> loaded, long targetBundleId,
                                            Long bundleIdFilter, String pluginKeyFilter, boolean includeAbstract,
                                            int rawLimit, Function<Bundle, String> pluginKeyForBundle,
                                            Predicate<Bundle> scanFirst) {
        return find(targetFqcn, loaded, targetBundleId, bundleIdFilter, pluginKeyFilter, includeAbstract, rawLimit,
                pluginKeyForBundle, scanFirst, new BundleClasses());
    }

    /** The classes of the bundles a scan read whole: a request that scans for several types reads each bundle once. */
    public static final class BundleClasses {
        private final Map<Long, List<ClassHierarchy>> byBundleId = new HashMap<>();
    }

    /** As above, for one of several scans of a request: a bundle already in {@code read} is not read again. */
    public static ImplementationResult find(String targetFqcn, Class<?> loaded, long targetBundleId,
                                            Long bundleIdFilter, String pluginKeyFilter, boolean includeAbstract,
                                            int rawLimit, Function<Bundle, String> pluginKeyForBundle,
                                            Predicate<Bundle> scanFirst, BundleClasses read) {
        int limit = Math.max(1, Math.min(100, rawLimit <= 0 ? 30 : rawLimit));
        List<OsgiServiceHit> serviceHits = new ArrayList<>();
        Set<Bundle> serviceBundles = new LinkedHashSet<>();

        try {
            Bundle self = FrameworkUtil.getBundle(OsgiImplementationFinder.class);
            BundleContext ctx = self == null ? null : self.getBundleContext();
            if (ctx != null) {
                collectServiceReferences(ctx, targetFqcn, serviceHits, serviceBundles, pluginKeyForBundle);
            }
        } catch (RuntimeException | LinkageError ignored) {
            // outside OSGi
        }

        boolean filtered = (bundleIdFilter != null && bundleIdFilter >= 0)
                || (pluginKeyFilter != null && !pluginKeyFilter.isBlank());
        List<Bundle> candidates;
        if (filtered) {
            candidates = OsgiBundleInspector.selectBundles(bundleIdFilter, pluginKeyFilter, pluginKeyForBundle);
        } else {
            Set<Bundle> chosen = new LinkedHashSet<>(serviceBundles);
            Bundle provider = OsgiBundleInspector.providerBundle(targetFqcn, loaded, targetBundleId);
            chosen.addAll(provider == null
                    ? OsgiBundleInspector.selectBundles(null, null, pluginKeyForBundle)
                    : OsgiBundleInspector.bundlesUsingPackage(provider, packageOf(targetFqcn)));
            candidates = new ArrayList<>(chosen);
        }
        if (bundleIdFilter != null && bundleIdFilter >= 0) {
            serviceHits.removeIf(s -> s.bundleId() != bundleIdFilter);
        } else if (pluginKeyFilter != null && !pluginKeyFilter.isBlank()) {
            String p = pluginKeyFilter.trim();
            serviceHits.removeIf(s -> !p.equalsIgnoreCase(s.pluginKey()));
        }

        SubtypeScan scan = scanSubtypes(targetFqcn, candidates, !filtered, includeAbstract, limit, pluginKeyForBundle,
                scanFirst, OsgiBundleInspector::bundlesUsingPackage, MAX_SCANNED_CLASSES,
                System.nanoTime() + TIME_BUDGET_MS * 1_000_000L, read);
        return new ImplementationResult(List.copyOf(serviceHits), scan.hits(), scan.scannedBundles(),
                scan.scannedClasses(), scan.truncated());
    }

    record SubtypeScan(List<ImplHit> hits, int scannedBundles, int scannedClasses, boolean truncated) {
    }

    private record Found(ClassHierarchy hierarchy, Bundle bundle) {
    }

    /** At most this many rounds of following a subtype into the bundles wired to its package. */
    static final int MAX_FOLLOW_ROUNDS = 4;

    /**
     * Reads the class hierarchies of {@code initial}, then, with {@code follow}, of the bundles wired to the package of
     * each extendable subtype found (a round at a time), and matches the subtypes of {@code targetFqcn} over all the
     * classes read, whatever bundle each one came from. Each round reads the bundles {@code scanFirst} accepts first.
     * A bundle in {@code read} is taken from there, with the same cap, and one read whole is added to it.
     */
    static SubtypeScan scanSubtypes(String targetFqcn, List<Bundle> initial, boolean follow, boolean includeAbstract,
                                    int limit, Function<Bundle, String> pluginKeyForBundle,
                                    Predicate<Bundle> scanFirst,
                                    BiFunction<Bundle, String, List<Bundle>> usersOfPackage,
                                    int maxClasses, long deadlineNanos, BundleClasses read) {
        Map<String, Found> classes = new LinkedHashMap<>();
        Set<Long> scannedIds = new HashSet<>();
        Set<String> followed = new HashSet<>();
        Queue<Bundle> queue = new ArrayDeque<>(OsgiBundleInspector.scanOrder(initial, scanFirst));
        int scannedBundles = 0;
        int scannedClasses = 0;
        boolean truncated = false;

        for (int round = 0; round <= MAX_FOLLOW_ROUNDS && !truncated; round++) {
            while (!queue.isEmpty()) {
                Bundle b = queue.poll();
                if (b == null || !OsgiBundleInspector.isScannableState(b) || !scannedIds.add(b.getBundleId())) {
                    continue;
                }
                if (System.nanoTime() - deadlineNanos > 0 || scannedClasses >= maxClasses) {
                    truncated = true;
                    break;
                }
                scannedBundles++;
                List<ClassHierarchy> known = read.byBundleId.get(b.getBundleId());
                if (known != null) {
                    for (ClassHierarchy h : known) {
                        if (scannedClasses >= maxClasses) {
                            truncated = true;
                            break;
                        }
                        scannedClasses++;
                        classes.putIfAbsent(h.name(), new Found(h, b));
                    }
                    if (truncated) {
                        break;
                    }
                    continue;
                }
                List<ClassHierarchy> whole = new ArrayList<>();
                try {
                    Enumeration<URL> entries = b.findEntries("/", "*.class", true);
                    while (entries != null && entries.hasMoreElements()) {
                        if (System.nanoTime() - deadlineNanos > 0 || scannedClasses >= maxClasses) {
                            truncated = true;
                            break;
                        }
                        URL url = entries.nextElement();
                        if (ClassFileInspector.bundlePathToClassName(url.getPath()) == null) {
                            continue;
                        }
                        scannedClasses++;
                        ClassHierarchy h = ClassFileInspector.readHierarchy(BytecodeReader.readUrl(url));
                        if (h != null) {
                            classes.putIfAbsent(h.name(), new Found(h, b));
                            whole.add(h);
                        }
                    }
                    if (!truncated) {
                        read.byBundleId.put(b.getBundleId(), whole);
                    }
                } catch (RuntimeException | LinkageError ignored) {
                    // bundle transitioned mid-scan
                }
                if (truncated) {
                    break;
                }
            }
            if (!follow || truncated || round == MAX_FOLLOW_ROUNDS) {
                break;
            }
            List<Bundle> next = new ArrayList<>();
            for (Edge e : subtypes(targetFqcn, hierarchies(classes))) {
                Found f = classes.get(e.child().name());
                String pkg = packageOf(f.hierarchy().name());
                if ((f.hierarchy().accessFlags() & ACC_FINAL) != 0 || !followed.add(f.bundle().getBundleId() + "|" + pkg)) {
                    continue;
                }
                List<Bundle> users;
                try {
                    users = usersOfPackage.apply(f.bundle(), pkg);
                } catch (RuntimeException | LinkageError ex) {
                    users = List.of();
                }
                for (Bundle u : users) {
                    if (u != null && !scannedIds.contains(u.getBundleId())) {
                        next.add(u);
                    }
                }
            }
            queue.addAll(OsgiBundleInspector.scanOrder(next, scanFirst));
            if (queue.isEmpty()) {
                break;
            }
        }

        List<ImplHit> hits = new ArrayList<>();
        Map<Long, String[]> labels = new HashMap<>();
        for (Edge e : subtypes(targetFqcn, hierarchies(classes))) {
            Found f = classes.get(e.child().name());
            ImplHit hit = hitOf(targetFqcn, e, includeAbstract, f.bundle().getBundleId(), labels.computeIfAbsent(
                    f.bundle().getBundleId(), id -> new String[]{OsgiBundleInspector.bundleLabel(f.bundle()),
                            OsgiBundleInspector.pluginKey(f.bundle(), pluginKeyForBundle)}));
            if (hit == null) {
                continue;
            }
            if (hits.size() >= limit) {
                truncated = true;
                break;
            }
            hits.add(hit);
        }
        return new SubtypeScan(List.copyOf(hits), scannedBundles, scannedClasses, truncated);
    }

    private static Map<String, ClassHierarchy> hierarchies(Map<String, Found> classes) {
        Map<String, ClassHierarchy> out = new LinkedHashMap<>();
        classes.forEach((name, f) -> out.put(name, f.hierarchy()));
        return out;
    }

    /**
     * Computes direct and transitive subtypes of {@code targetFqcn} within a pre-parsed map of class hierarchies.
     */
    public static List<ImplHit> matchHierarchies(String targetFqcn, Map<String, ClassHierarchy> hierarchies,
                                                 long bundleId, String bundleLabel, String pluginKey,
                                                 boolean includeAbstract, int limit) {
        if (targetFqcn == null || hierarchies == null || hierarchies.isEmpty() || limit <= 0) {
            return List.of();
        }
        List<ImplHit> hits = new ArrayList<>();
        String[] label = {bundleLabel, pluginKey};
        for (Edge e : subtypes(targetFqcn, hierarchies)) {
            ImplHit hit = hitOf(targetFqcn, e, includeAbstract, bundleId, label);
            if (hit != null) {
                hits.add(hit);
                if (hits.size() >= limit) {
                    break;
                }
            }
        }
        return hits;
    }

    /** A subtype and the type it extends or implements on the way from the target. */
    private record Edge(ClassHierarchy child, String parent) {
    }

    /** Every direct and transitive subtype of {@code targetFqcn}, nearest first. */
    private static List<Edge> subtypes(String targetFqcn, Map<String, ClassHierarchy> hierarchies) {
        if (targetFqcn == null || hierarchies.isEmpty()) {
            return List.of();
        }
        Map<String, List<ClassHierarchy>> reverseEdges = new LinkedHashMap<>();
        for (ClassHierarchy h : hierarchies.values()) {
            if (h.superName() != null) {
                reverseEdges.computeIfAbsent(h.superName(), k -> new ArrayList<>()).add(h);
            }
            for (String iface : h.interfaces()) {
                reverseEdges.computeIfAbsent(iface, k -> new ArrayList<>()).add(h);
            }
        }
        List<Edge> out = new ArrayList<>();
        Set<String> visited = new HashSet<>();
        Queue<String> queue = new ArrayDeque<>();
        visited.add(targetFqcn);
        queue.add(targetFqcn);
        while (!queue.isEmpty()) {
            String cur = queue.poll();
            for (ClassHierarchy child : reverseEdges.getOrDefault(cur, List.of())) {
                if (visited.add(child.name())) {
                    queue.add(child.name());
                    out.add(new Edge(child, cur));
                }
            }
        }
        return out;
    }

    /** The hit for one subtype, or null for an annotation or (without {@code includeAbstract}) an abstract type. */
    private static ImplHit hitOf(String targetFqcn, Edge e, boolean includeAbstract, long bundleId, String[] label) {
        ClassHierarchy child = e.child();
        if (child.isAnnotation()) {
            return null;
        }
        boolean isAbs = child.isAbstract() || child.isInterface();
        if (!includeAbstract && isAbs) {
            return null;
        }
        String via = e.parent().equals(targetFqcn) ? "direct" : "extends/implements " + e.parent();
        String kind = child.isInterface() ? "interface" : child.isEnum() ? "enum" : "class";
        return new ImplHit(child.name(), simpleName(child.name()), kind, isAbs, bundleId, label[0], label[1], via);
    }

    private static void collectServiceReferences(BundleContext ctx, String targetFqcn,
                                                 List<OsgiServiceHit> out, Set<Bundle> bundles,
                                                 Function<Bundle, String> pluginKeyForBundle) {
        ServiceReference<?>[] refs;
        try {
            refs = ctx.getAllServiceReferences(targetFqcn, null);
        } catch (InvalidSyntaxException e) {
            refs = null;
        }
        if (refs == null) {
            return;
        }
        for (ServiceReference<?> ref : refs) {
            Bundle b = ref.getBundle();
            if (b != null) {
                bundles.add(b);
            }
            long sid = ref.getProperty(Constants.SERVICE_ID) instanceof Number n ? n.longValue() : -1L;
            int rank = ref.getProperty(Constants.SERVICE_RANKING) instanceof Number n ? n.intValue() : 0;
            String beanName = firstStringProp(ref,
                    "org.eclipse.gemini.blueprint.bean.name",
                    "Spring-Context-Bean-Name",
                    "component.name");
            List<String> objCls = ref.getProperty(Constants.OBJECTCLASS) instanceof String[] arr
                    ? List.of(arr) : List.of();
            out.add(new OsgiServiceHit(sid, b == null ? -1L : b.getBundleId(),
                    OsgiBundleInspector.bundleLabel(b), OsgiBundleInspector.pluginKey(b, pluginKeyForBundle),
                    beanName, rank, objCls));
        }
    }

    private static String firstStringProp(ServiceReference<?> ref, String... keys) {
        for (String k : keys) {
            Object v = ref.getProperty(k);
            if (v instanceof String s && !s.isBlank()) {
                return s.trim();
            }
        }
        return null;
    }

    private static String packageOf(String fqcn) {
        int dot = fqcn.lastIndexOf('.');
        return dot > 0 ? fqcn.substring(0, dot) : "";
    }

    private static String simpleName(String fqcn) {
        int dot = fqcn.lastIndexOf('.');
        return (dot >= 0 ? fqcn.substring(dot + 1) : fqcn).replace('$', '.');
    }
}
