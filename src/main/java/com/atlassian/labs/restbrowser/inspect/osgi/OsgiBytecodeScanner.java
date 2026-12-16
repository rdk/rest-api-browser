package com.atlassian.labs.restbrowser.inspect.osgi;

import com.atlassian.labs.restbrowser.inspect.BytecodeReader;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector.ListenerMethod;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector.ListenerScan;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector.MethodRef;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector.StringConstant;
import org.osgi.framework.Bundle;

import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;

/**
 * Fast, bounded OSGi bytecode constant-pool scanner for {@code /code/grep}, {@code /code/callers} and
 * {@code /code/listeners} without loading or decompiling classes. Zero Atlassian coupling.
 * <p>
 * A scan reads the {@code .class} entries of each bundle, up to {@link #MAX_SCANNED_CLASSES} classes and 4 seconds;
 * the caller's {@code scanFirst} bundles (the user-installed apps) come first, so a cut leaves out the product's own
 * bundles rather than the apps. Classes inside jars a bundle embeds ({@code META-INF/lib/*.jar}) are not read.
 */
public final class OsgiBytecodeScanner {

    private static final long SCAN_TIME_BUDGET_MS = 4_000L;
    public static final int MAX_SCANNED_CLASSES = 8_000;
    private static final int MAX_SNIPPET_CHARS = 200;
    private static final int MAX_MATCHES_PER_CLASS = 5;

    public record GrepHit(String fqcn, long bundleId, String bundleLabel, String pluginKey, List<String> matches) {
    }

    public record GrepResult(List<GrepHit> hits, int scannedClasses, int scannedBundles, boolean truncated) {
    }

    public record CallerHit(String fqcn, long bundleId, String bundleLabel, String pluginKey, List<String> calls) {
    }

    public record CallersResult(List<CallerHit> hits, int scannedClasses, int scannedBundles, boolean truncated) {
    }

    /** One listener method: its name and descriptor, the event type it takes, and how it is declared. */
    public record ListenerMethodHit(String method, String eventType, String via) {
    }

    public record ListenerHit(String fqcn, long bundleId, String bundleLabel, String pluginKey,
                              List<ListenerMethodHit> methods) {
    }

    public record ListenersResult(List<ListenerHit> hits, List<String> eventTypes, int scannedClasses,
                                  int scannedBundles, boolean truncated) {
    }

    /** The package of atlassian-event's annotations: bundles wired to it are scanned first. */
    static final String EVENT_API_PACKAGE = "com.atlassian.event.api";
    private static final byte[] LISTENER_MARK = "EventListener".getBytes(StandardCharsets.US_ASCII);

    private OsgiBytecodeScanner() {
    }

    /**
     * Finds the classes with a listener for an event: an annotated method whose parameter is the event's class or,
     * with {@code includeSupertypes}, one of its supertypes (a listener for a supertype receives the event too), or a
     * legacy listener class that names one of them as a class literal. Scans the bundles wired to those types' packages, unless a bundle
     * or plugin is given.
     */
    public static ListenersResult findListeners(Class<?> event, String eventFqcn, long eventBundleId,
                                                boolean includeSupertypes, Long bundleIdFilter, String pluginKeyFilter,
                                                String packagePrefix, int rawLimit,
                                                Function<Bundle, String> pluginKeyForBundle) {
        int limit = Math.max(1, Math.min(100, rawLimit <= 0 ? 50 : rawLimit));
        String pkgFilter = packagePrefix == null ? "" : packagePrefix.trim();
        Map<String, Class<?>> types = eventTypes(event, eventFqcn, includeSupertypes);
        List<Bundle> bundles = (bundleIdFilter != null && bundleIdFilter >= 0)
                || (pluginKeyFilter != null && !pluginKeyFilter.isBlank())
                ? OsgiBundleInspector.selectBundles(bundleIdFilter, pluginKeyFilter, pluginKeyForBundle)
                : listenerBundles(types, eventFqcn, eventBundleId, pluginKeyForBundle);
        Set<String> names = types.keySet();
        ScanOutcome<ListenerHit> out = scanBundles(bundles, pkgFilter, limit, pluginKeyForBundle,
                (fqcn, bytes, bid, bLabel, pKey) -> {
                    List<ListenerMethodHit> m = matchListeners(bytes, names);
                    return m.isEmpty() ? null : new ListenerHit(fqcn, bid, bLabel, pKey, m);
                });
        return new ListenersResult(out.hits, List.copyOf(names), out.scannedClasses, out.scannedBundles, out.truncated);
    }

    /**
     * The event's class first, then (with {@code includeSupertypes}) its superclasses and interfaces, nearest first,
     * java.lang.Object included: a listener for any of them receives the event.
     */
    static Map<String, Class<?>> eventTypes(Class<?> event, String eventFqcn, boolean includeSupertypes) {
        Map<String, Class<?>> types = new LinkedHashMap<>();
        types.put(eventFqcn, event);
        if (event == null || !includeSupertypes) {
            return types;
        }
        Deque<Class<?>> queue = new ArrayDeque<>();
        queue.add(event);
        while (!queue.isEmpty() && types.size() < 64) {
            Class<?> c = queue.poll();
            List<Class<?>> parents = new ArrayList<>();
            if (c.getSuperclass() != null) {
                parents.add(c.getSuperclass());
            }
            parents.addAll(List.of(c.getInterfaces()));
            for (Class<?> p : parents) {
                if (types.putIfAbsent(p.getName(), p) == null) {
                    queue.add(p);
                }
            }
        }
        return types;
    }

    /** Pure listener matcher (exposed for direct unit testing). */
    public static List<ListenerMethodHit> matchListeners(byte[] classBytes, Set<String> eventTypes) {
        if (classBytes == null || eventTypes == null || eventTypes.isEmpty() || !contains(classBytes, LISTENER_MARK)) {
            return List.of();
        }
        ListenerScan scan = ClassFileInspector.readEventListeners(classBytes);
        if (scan == null) {
            return List.of();
        }
        List<ListenerMethodHit> hits = new ArrayList<>();
        for (ListenerMethod m : scan.methods()) {
            if (eventTypes.contains(m.eventType())) {
                hits.add(new ListenerMethodHit(m.name() + m.descriptor(), m.eventType(), m.via()));
            }
        }
        if (scan.legacy()) {
            // a legacy listener names its event classes in getHandledEventClasses() as class literals; a type that is
            // only in a method's descriptor or a cast (com.atlassian.event.Event in every handleEvent) names nothing
            for (String t : eventTypes) {
                if (scan.classLiterals().contains(t) && !"java.lang.Object".equals(t)) {
                    hits.add(new ListenerMethodHit("handleEvent(Lcom/atlassian/event/Event;)V", t, "legacy"));
                }
            }
        }
        return hits.size() <= MAX_MATCHES_PER_CLASS ? List.copyOf(hits) : List.copyOf(hits.subList(0, MAX_MATCHES_PER_CLASS));
    }

    /**
     * The bundles wired to the packages of the event and its supertypes (outside java.*), with the bundles that use
     * atlassian-event's annotations first. A type the host application provides is exported by the system bundle.
     */
    private static List<Bundle> listenerBundles(Map<String, Class<?>> types, String eventFqcn, long eventBundleId,
                                                Function<Bundle, String> pluginKeyForBundle) {
        Bundle system = systemBundle();
        Set<Bundle> chosen = new LinkedHashSet<>();
        for (Map.Entry<String, Class<?>> t : types.entrySet()) {
            String name = t.getKey();
            if (name.startsWith("java.")) {
                continue;
            }
            Bundle provider = OsgiBundleInspector.providerBundle(name, t.getValue(),
                    name.equals(eventFqcn) ? eventBundleId : -1L);
            int dot = name.lastIndexOf('.');
            if (provider != null && dot > 0) {
                chosen.addAll(OsgiBundleInspector.bundlesUsingPackage(provider, name.substring(0, dot)));
            }
        }
        if (chosen.isEmpty()) {
            return OsgiBundleInspector.selectBundles(null, null, pluginKeyForBundle);
        }
        Set<Bundle> eventApiUsers = system == null ? Set.of()
                : new LinkedHashSet<>(OsgiBundleInspector.bundlesUsingPackage(system, EVENT_API_PACKAGE));
        List<Bundle> ordered = new ArrayList<>();
        chosen.stream().filter(eventApiUsers::contains).forEach(ordered::add);
        chosen.stream().filter(b -> !eventApiUsers.contains(b)).forEach(ordered::add);
        return ordered;
    }

    private static Bundle systemBundle() {
        try {
            return OsgiBundleInspector.RUNNING.byId(0);
        } catch (RuntimeException | LinkageError e) {
            return null;
        }
    }

    static boolean contains(byte[] hay, byte[] needle) {
        outer:
        for (int i = 0; i + needle.length <= hay.length; i++) {
            for (int k = 0; k < needle.length; k++) {
                if (hay[i + k] != needle[k]) {
                    continue outer;
                }
            }
            return true;
        }
        return false;
    }

    public static GrepResult grep(String rawQuery, boolean caseSensitive, boolean includeUtf8,
                                  Long bundleIdFilter, String pluginKeyFilter, String packagePrefix,
                                  int rawLimit, Function<Bundle, String> pluginKeyForBundle,
                                  Predicate<Bundle> scanFirst) {
        String query = rawQuery == null ? "" : rawQuery;
        int limit = Math.max(1, Math.min(100, rawLimit <= 0 ? 50 : rawLimit));
        String pkgFilter = packagePrefix == null ? "" : packagePrefix.trim();
        List<Bundle> bundles = OsgiBundleInspector.scanOrder(
                OsgiBundleInspector.selectBundles(bundleIdFilter, pluginKeyFilter, pluginKeyForBundle), scanFirst);
        ScanOutcome<GrepHit> out = scanBundles(bundles, pkgFilter, limit, pluginKeyForBundle,
                (fqcn, bytes, bid, bLabel, pKey) -> {
                    List<String> m = matchStrings(bytes, query, caseSensitive, includeUtf8);
                    return m.isEmpty() ? null : new GrepHit(fqcn, bid, bLabel, pKey, m);
                });
        return new GrepResult(out.hits, out.scannedClasses, out.scannedBundles, out.truncated);
    }

    /**
     * The classes that call a method of the target: in the bundles wired to the target's package (see
     * {@link OsgiBundleInspector#providerBundle}), or in every bundle for a {@code java.*} target and for a host class
     * whose package no bundle imports, unless a bundle or plugin is given.
     */
    public static CallersResult findCallers(String targetFqcn, Class<?> loaded, String methodFilter, long targetBundleId,
                                            Long bundleIdFilter, String pluginKeyFilter, String packagePrefix,
                                            int rawLimit, Function<Bundle, String> pluginKeyForBundle,
                                            Predicate<Bundle> scanFirst) {
        int limit = Math.max(1, Math.min(100, rawLimit <= 0 ? 50 : rawLimit));
        String pkgFilter = packagePrefix == null ? "" : packagePrefix.trim();
        String method = methodFilter == null || methodFilter.isBlank() ? null : methodFilter.trim();
        List<Bundle> bundles = OsgiBundleInspector.scanOrder(selectCallerBundles(targetFqcn, loaded, targetBundleId,
                bundleIdFilter, pluginKeyFilter, pluginKeyForBundle), scanFirst);
        ScanOutcome<CallerHit> out = scanBundles(bundles, pkgFilter, limit, pluginKeyForBundle,
                (fqcn, bytes, bid, bLabel, pKey) -> {
                    if (fqcn.equals(targetFqcn)) {
                        return null;
                    }
                    List<String> calls = matchCalls(bytes, targetFqcn, method);
                    return calls.isEmpty() ? null : new CallerHit(fqcn, bid, bLabel, pKey, calls);
                });
        return new CallersResult(out.hits, out.scannedClasses, out.scannedBundles, out.truncated);
    }

    /** Pure classfile string constant matcher (exposed for direct unit testing). */
    public static List<String> matchStrings(byte[] classBytes, String query, boolean caseSensitive, boolean includeUtf8) {
        if (query == null || query.isEmpty()) {
            return List.of();
        }
        String needle = caseSensitive ? query : query.toLowerCase(Locale.ROOT);
        List<String> matches = new ArrayList<>();
        for (StringConstant sc : ClassFileInspector.extractStringConstants(classBytes, includeUtf8)) {
            String v = sc.value();
            String hay = caseSensitive ? v : v.toLowerCase(Locale.ROOT);
            if (hay.contains(needle)) {
                matches.add(v.length() <= MAX_SNIPPET_CHARS ? v : OsgiBundleInspector.cut(v, MAX_SNIPPET_CHARS));
                if (matches.size() >= MAX_MATCHES_PER_CLASS) {
                    break;
                }
            }
        }
        return List.copyOf(matches);
    }

    /** Pure classfile method-call matcher (exposed for direct unit testing). */
    public static List<String> matchCalls(byte[] classBytes, String targetFqcn, String methodFilter) {
        if (targetFqcn == null || targetFqcn.isEmpty()) {
            return List.of();
        }
        Set<String> calls = new LinkedHashSet<>();
        for (MethodRef ref : ClassFileInspector.extractMethodRefs(classBytes)) {
            if (!targetFqcn.equals(ref.owner())) {
                continue;
            }
            if (methodFilter != null && !methodFilter.equals(ref.name())) {
                continue;
            }
            calls.add(ref.name() + ref.descriptor());
            if (calls.size() >= MAX_MATCHES_PER_CLASS) {
                break;
            }
        }
        return List.copyOf(calls);
    }

    private static List<Bundle> selectCallerBundles(String targetFqcn, Class<?> loaded, long targetBundleId,
                                                    Long bundleIdFilter, String pluginKeyFilter,
                                                    Function<Bundle, String> pluginKeyForBundle) {
        if ((bundleIdFilter != null && bundleIdFilter >= 0) || (pluginKeyFilter != null && !pluginKeyFilter.isBlank())) {
            return OsgiBundleInspector.selectBundles(bundleIdFilter, pluginKeyFilter, pluginKeyForBundle);
        }
        Bundle provider = OsgiBundleInspector.providerBundle(targetFqcn, loaded, targetBundleId);
        if (provider != null) {
            int dot = targetFqcn.lastIndexOf('.');
            String pkg = dot > 0 ? targetFqcn.substring(0, dot) : "";
            List<Bundle> wired = OsgiBundleInspector.bundlesUsingPackage(provider, pkg);
            // The system bundle alone: no bundle imports the package. A boot-delegated one (sun.*,
            // org.apache.xerces.*) reaches every bundle without a wire, so the callers may sit anywhere.
            if (wired.stream().anyMatch(b -> b.getBundleId() != 0)) {
                return wired;
            }
        }
        return OsgiBundleInspector.selectBundles(null, null, pluginKeyForBundle);
    }

    @FunctionalInterface
    interface BytecodeMatcher<T> {
        T match(String fqcn, byte[] bytes, long bundleId, String bundleLabel, String pluginKey);
    }

    record ScanOutcome<T>(List<T> hits, int scannedClasses, int scannedBundles, boolean truncated) {
    }

    private static <T> ScanOutcome<T> scanBundles(List<Bundle> bundles, String pkgFilter, int limit,
                                                  Function<Bundle, String> pluginKeyForBundle,
                                                  BytecodeMatcher<T> matcher) {
        return scanBundles(bundles, pkgFilter, limit, pluginKeyForBundle, matcher, MAX_SCANNED_CLASSES,
                System.nanoTime() + SCAN_TIME_BUDGET_MS * 1_000_000L);
    }

    static <T> ScanOutcome<T> scanBundles(List<Bundle> bundles, String pkgFilter, int limit,
                                          Function<Bundle, String> pluginKeyForBundle, BytecodeMatcher<T> matcher,
                                          int maxClasses, long deadlineNanos) {
        List<T> hits = new ArrayList<>();
        int scannedClasses = 0;
        int scannedBundles = 0;
        boolean truncated = false;

        for (Bundle b : bundles) {
            if (System.nanoTime() - deadlineNanos > 0 || hits.size() >= limit || scannedClasses >= maxClasses) {
                truncated = true;
                break;
            }
            if (!OsgiBundleInspector.isScannableState(b)) {
                continue;
            }
            scannedBundles++;
            long bid = b.getBundleId();
            String bLabel = OsgiBundleInspector.bundleLabel(b);
            String pKey = OsgiBundleInspector.pluginKey(b, pluginKeyForBundle);
            try {
                Enumeration<URL> entries = b.findEntries("/", "*.class", true);
                if (entries == null) {
                    continue;
                }
                while (entries.hasMoreElements()) {
                    if (System.nanoTime() - deadlineNanos > 0 || scannedClasses >= maxClasses) {
                        truncated = true;
                        break;
                    }
                    URL url = entries.nextElement();
                    String fqcn = ClassFileInspector.bundlePathToClassName(url.getPath());
                    if (fqcn == null || (!pkgFilter.isEmpty() && !fqcn.startsWith(pkgFilter))) {
                        continue;
                    }
                    scannedClasses++;
                    byte[] bytes = BytecodeReader.readUrl(url);
                    if (bytes == null) {
                        continue;
                    }
                    T hit = matcher.match(fqcn, bytes, bid, bLabel, pKey);
                    if (hit != null) {
                        hits.add(hit);
                        if (hits.size() >= limit) {
                            truncated = true;
                            break;
                        }
                    }
                }
            } catch (RuntimeException | LinkageError ignored) {
                // skip bundle transitioned concurrently
            }
        }
        return new ScanOutcome<>(List.copyOf(hits), scannedClasses, scannedBundles, truncated);
    }
}
