package com.atlassian.labs.restbrowser.inspect.osgi;

import com.atlassian.labs.restbrowser.inspect.osgi.ClassOrigin.BundleRef;
import com.atlassian.labs.restbrowser.inspect.osgi.ClassOrigin.Library;
import org.osgi.framework.Bundle;
import org.osgi.framework.BundleContext;
import org.osgi.framework.FrameworkUtil;
import org.osgi.framework.wiring.BundleCapability;
import org.osgi.framework.wiring.BundleRevision;
import org.osgi.framework.wiring.BundleWire;
import org.osgi.framework.wiring.BundleWiring;

import java.io.File;
import java.io.IOException;
import java.net.JarURLConnection;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * One Java package across the OSGi framework, from the wiring alone (no class is loaded): which bundles export it and
 * at which version, who imports each export, which bundles carry a private copy, how one bundle sees it, and the
 * classes it holds. Zero Atlassian coupling.
 */
public final class OsgiPackageInspector {

    public static final Pattern PACKAGE_NAME = Pattern.compile("^[A-Za-z_$][A-Za-z0-9_$]*(\\.[A-Za-z_$][A-Za-z0-9_$]*){0,60}$");
    static final int IMPORTERS_SHOWN = 5;
    static final int PRIVATE_SHOWN = 10;
    static final int MAX_CLASSES = 500;
    private static final long TIME_BUDGET_MS = 3_000L;

    /** One export of the package: the bundle, its plugin, the package version, and who is wired to it. */
    public record Exporter(BundleRef bundle, String plugin, String version, int importerCount, List<BundleRef> importers,
                           Library library) {
    }

    /** A bundle that holds the package's classes itself without exporting them. */
    public record PrivateCopy(BundleRef bundle, String plugin, int classes, boolean shadowed) {
    }

    /**
     * How one bundle sees the package: {@code imports} (from {@code provider}, at {@code version}; the provider is
     * bundle 0 when the host application exports it), {@code exports} (its own copy, which it may share),
     * {@code private} (its own copy, not exported), {@code jdk}, or {@code none} (not wired).
     */
    public record View(BundleRef bundle, String sees, BundleRef provider, String version, String note) {
    }

    /**
     * The classes the package holds where it was listed: top-level class names, sorted. {@code library} is the host
     * jar's, when the host application provides the package (an export's own library is on its row).
     */
    public record Classes(String from, Library library, int count, List<String> names, boolean truncated) {
    }

    /** {@code truncated}: the search for private copies ran out of time (the exports are always complete). */
    public record Report(String name, boolean jdk, List<Exporter> exporters, int privateCount,
                         List<PrivateCopy> privateCopies, View fromBundle, Classes classes, boolean truncated) {
    }

    /** What the inspector needs from the framework; replaced in tests. */
    public interface Framework {
        Bundle[] all();

        Bundle byId(long id);

        /** The host application's class loader (behind the system bundle), or null. */
        ClassLoader hostLoader();
    }

    private static final Framework OSGI = new Framework() {
        @Override
        public Bundle[] all() {
            BundleContext ctx = context();
            Bundle[] out = ctx == null ? null : ctx.getBundles();
            return out == null ? new Bundle[0] : out;
        }

        @Override
        public Bundle byId(long id) {
            BundleContext ctx = context();
            return ctx == null ? null : ctx.getBundle(id);
        }

        @Override
        public ClassLoader hostLoader() {
            Bundle system = byId(0);
            BundleWiring wiring = system == null ? null : system.adapt(BundleWiring.class);
            ClassLoader loader = wiring == null ? null : wiring.getClassLoader();
            return loader != null ? loader : Bundle.class.getClassLoader();
        }

        private BundleContext context() {
            try {
                Bundle self = FrameworkUtil.getBundle(OsgiPackageInspector.class);
                return self == null ? null : self.getBundleContext();
            } catch (RuntimeException | LinkageError e) {
                return null;
            }
        }
    };

    private OsgiPackageInspector() {
    }

    public static Report inspect(String pkg, Long fromBundle, int limit, Function<Bundle, String> pluginKeyForBundle) {
        return inspect(pkg, fromBundle, limit, pluginKeyForBundle, OSGI);
    }

    static Report inspect(String pkg, Long fromBundle, int rawLimit, Function<Bundle, String> pluginKeyForBundle,
                          Framework fw) {
        int limit = Math.max(1, Math.min(MAX_CLASSES, rawLimit <= 0 ? 100 : rawLimit));
        String path = pkg.replace('.', '/');
        boolean jdk = pkg.startsWith("java.");
        long deadline = System.nanoTime() + TIME_BUDGET_MS * 1_000_000L;
        boolean truncated = false;

        List<Exporter> exporters = new ArrayList<>();
        List<Bundle> exportingBundles = new ArrayList<>();
        List<PrivateCopy> privates = new ArrayList<>();
        List<Bundle> privateBundles = new ArrayList<>();
        int privateCount = 0;
        Bundle[] all = fw.all();
        // exports first: the wiring's capabilities are cheap to read, so this list is always complete
        for (Bundle b : all) {
            BundleWiring wiring = wiring(b);
            if (wiring == null) {
                continue;
            }
            List<BundleCapability> caps = exportsOf(wiring, pkg);
            for (BundleCapability cap : caps) {
                List<BundleRef> importers = new ArrayList<>();
                Set<Long> seen = new LinkedHashSet<>();
                for (BundleWire w : safeList(() -> wiring.getProvidedWires(BundleRevision.PACKAGE_NAMESPACE))) {
                    if (!cap.equals(w.getCapability())) {
                        continue;
                    }
                    Bundle req = w.getRequirerWiring() == null ? null : w.getRequirerWiring().getBundle();
                    if (req != null && seen.add(req.getBundleId()) && importers.size() < IMPORTERS_SHOWN) {
                        importers.add(ref(req));
                    }
                }
                Library library = b.getBundleId() == 0 ? null : libraryOf(b, wiring, path);
                exporters.add(new Exporter(ref(b), plugin(b, pluginKeyForBundle), versionOf(cap), seen.size(),
                        List.copyOf(importers), library));
                exportingBundles.add(b);
            }
        }
        // then private copies: listing a bundle's own classes reads its content, so this pass has a time budget
        for (Bundle b : all) {
            if (System.nanoTime() - deadline > 0) {
                truncated = true;
                break;
            }
            BundleWiring wiring = wiring(b);
            if (wiring != null && b.getBundleId() != 0 && !exportingBundles.contains(b)) {
                int local = localClasses(wiring, path).size();
                if (local > 0) {
                    privateCount++;
                    privateBundles.add(b);
                    if (privates.size() < PRIVATE_SHOWN) {
                        privates.add(new PrivateCopy(ref(b), plugin(b, pluginKeyForBundle), local,
                                requiredWire(wiring, pkg) != null));
                    }
                }
            }
        }

        View view = null;
        Bundle source = null;
        if (fromBundle != null && fromBundle >= 0) {
            Bundle from = fw.byId(fromBundle);
            if (from != null) {
                view = viewOf(from, pkg, path, jdk);
                source = sourceFor(from, view, fw);
            }
        }
        if (source == null && !jdk) {
            // the export most bundles are wired to, else the first private copy
            int best = -1;
            for (int i = 0; i < exporters.size(); i++) {
                if (best < 0 || exporters.get(i).importerCount() > exporters.get(best).importerCount()) {
                    best = i;
                }
            }
            source = best >= 0 ? exportingBundles.get(best) : privateBundles.isEmpty() ? null : privateBundles.get(0);
        }
        Classes classes = jdk ? null : source == null ? null
                : source.getBundleId() == 0 ? hostClasses(fw.hostLoader(), path, limit)
                : bundleClasses(source, path, limit);
        return new Report(pkg, jdk, List.copyOf(exporters), privateCount, List.copyOf(privates), view, classes, truncated);
    }

    // ---- how one bundle sees it

    static View viewOf(Bundle b, String pkg, String path, boolean jdk) {
        BundleWiring wiring = wiring(b);
        if (jdk) {
            return new View(ref(b), "jdk", null, null, "java.* packages come from the JDK, for every bundle.");
        }
        if (wiring == null) {
            return new View(ref(b), "none", null, null, "The bundle is not resolved, so it is wired to nothing.");
        }
        BundleWire wire = requiredWire(wiring, pkg);
        if (wire != null) {
            Bundle provider = wire.getProviderWiring() == null ? null : wire.getProviderWiring().getBundle();
            String note = provider != null && provider.getBundleId() == 0
                    ? "Imported from the host application (the system bundle exports it)." : null;
            return new View(ref(b), "imports", provider == null ? null : ref(provider), versionOf(wire.getCapability()),
                    note);
        }
        if (!exportsOf(wiring, pkg).isEmpty()) {
            return new View(ref(b), "exports", ref(b), versionOf(exportsOf(wiring, pkg).get(0)),
                    "Uses its own copy, and offers it to other bundles.");
        }
        if (!localClasses(wiring, path).isEmpty()) {
            return new View(ref(b), "private", ref(b), null, "Uses its own copy, which no other bundle sees.");
        }
        return new View(ref(b), "none", null, null,
                "Not wired: the bundle cannot load this package, unless a DynamicImport-Package wires it on first use.");
    }

    private static Bundle sourceFor(Bundle from, View view, Framework fw) {
        return switch (view.sees()) {
            case "imports" -> view.provider() == null ? null : fw.byId(view.provider().id());
            case "exports", "private" -> from;
            default -> null;
        };
    }

    // ---- its classes

    static Classes bundleClasses(Bundle b, String path, int limit) {
        BundleWiring wiring = wiring(b);
        Set<String> names = new TreeSet<>();
        for (String r : wiring == null ? List.<String>of() : localClasses(wiring, path)) {
            String file = r.substring(r.lastIndexOf('/') + 1);
            if (file.endsWith(".class") && file.indexOf('$') < 0 && !file.equals("package-info.class")) {
                names.add(path.replace('/', '.') + "." + file.substring(0, file.length() - ".class".length()));
            }
        }
        return cap("bundle " + b.getBundleId() + " (" + b.getSymbolicName() + ")", null, names, limit);
    }

    /** The package's classes in the host application's jars or WEB-INF/classes, from its class loader's resources. */
    static Classes hostClasses(ClassLoader loader, String path, int limit) {
        if (loader == null) {
            return null;
        }
        Set<String> names = new TreeSet<>();
        List<String> from = new ArrayList<>();
        Library library = null;
        try {
            Enumeration<URL> dirs = loader.getResources(path + "/");
            while (dirs.hasMoreElements() && from.size() < 5) {
                URL url = dirs.nextElement();
                if ("jar".equals(url.getProtocol())) {
                    try (JarFile jar = jarOf(url)) {
                        if (jar == null) {
                            continue;
                        }
                        from.add(new File(jar.getName()).getName());
                        if (library == null) {
                            library = ClassOrigin.libraryOfFile(Path.of(jar.getName()));
                        }
                        Enumeration<JarEntry> entries = jar.entries();
                        while (entries.hasMoreElements()) {
                            addClass(names, path, entries.nextElement().getName());
                        }
                    }
                } else if ("file".equals(url.getProtocol())) {
                    Path dir = Path.of(url.toURI());
                    from.add(dir.toString());
                    try (Stream<Path> files = Files.list(dir)) {
                        files.forEach(f -> addClass(names, path, path + "/" + f.getFileName()));
                    }
                }
            }
        } catch (Exception e) {
            // what was listed so far stands
        }
        return from.isEmpty() && names.isEmpty() ? null : cap("host " + String.join(", ", from), library, names, limit);
    }

    private static JarFile jarOf(URL url) throws IOException {
        if (url.openConnection() instanceof JarURLConnection c) {
            c.setUseCaches(false);
            return c.getJarFile();
        }
        return null;
    }

    private static void addClass(Set<String> names, String path, String entry) {
        if (!entry.startsWith(path + "/") || !entry.endsWith(".class")) {
            return;
        }
        String file = entry.substring(path.length() + 1);
        if (file.indexOf('/') < 0 && file.indexOf('$') < 0 && !file.equals("package-info.class")) {
            names.add(path.replace('/', '.') + "." + file.substring(0, file.length() - ".class".length()));
        }
    }

    private static Classes cap(String from, Library library, Set<String> names, int limit) {
        List<String> all = new ArrayList<>(names);
        boolean truncated = all.size() > limit;
        return new Classes(from, library, all.size(), List.copyOf(truncated ? all.subList(0, limit) : all), truncated);
    }

    // ---- which library the export is

    private static Library libraryOf(Bundle b, BundleWiring wiring, String path) {
        Collection<String> local = localClasses(wiring, path);
        if (local.isEmpty()) {
            return ClassOrigin.libraryOfBundle(b);
        }
        String first = local.iterator().next();
        URL url;
        try {
            url = b.getResource(first);
        } catch (RuntimeException e) {
            url = null;
        }
        String jarEntry = ClassOrigin.embeddedJar(b, url == null ? null : url.toString());
        return jarEntry != null ? ClassOrigin.libraryOfEmbeddedJar(b, jarEntry) : ClassOrigin.libraryOfBundle(b);
    }

    // ---- wiring helpers

    private static BundleWiring wiring(Bundle b) {
        try {
            if (b == null || (b.getState() & (Bundle.RESOLVED | Bundle.STARTING | Bundle.ACTIVE | Bundle.STOPPING)) == 0) {
                return null;
            }
            return b.adapt(BundleWiring.class);
        } catch (RuntimeException | LinkageError e) {
            return null;
        }
    }

    private static List<BundleCapability> exportsOf(BundleWiring wiring, String pkg) {
        List<BundleCapability> out = new ArrayList<>();
        for (BundleCapability c : safeList(() -> wiring.getCapabilities(BundleRevision.PACKAGE_NAMESPACE))) {
            if (pkg.equals(c.getAttributes().get(BundleRevision.PACKAGE_NAMESPACE))) {
                out.add(c);
            }
        }
        return out;
    }

    private static BundleWire requiredWire(BundleWiring wiring, String pkg) {
        for (BundleWire w : safeList(() -> wiring.getRequiredWires(BundleRevision.PACKAGE_NAMESPACE))) {
            if (w.getCapability() != null && pkg.equals(w.getCapability().getAttributes().get(BundleRevision.PACKAGE_NAMESPACE))) {
                return w;
            }
        }
        return null;
    }

    private static Collection<String> localClasses(BundleWiring wiring, String path) {
        try {
            Collection<String> found = wiring.listResources("/" + path, "*.class", BundleWiring.LISTRESOURCES_LOCAL);
            return found == null ? List.of() : found;
        } catch (RuntimeException | LinkageError e) {
            return List.of();
        }
    }

    private static String versionOf(BundleCapability cap) {
        Object v = cap == null ? null : cap.getAttributes().get("version");
        return v == null ? null : String.valueOf(v);
    }

    private static BundleRef ref(Bundle b) {
        return new BundleRef(b.getBundleId(), b.getSymbolicName(), String.valueOf(b.getVersion()));
    }

    private static String plugin(Bundle b, Function<Bundle, String> pluginKeyForBundle) {
        try {
            return pluginKeyForBundle == null ? null : OsgiBundleInspector.pluginKey(b, pluginKeyForBundle);
        } catch (RuntimeException e) {
            return null;
        }
    }

    private interface Get<T> {
        List<T> get();
    }

    private static <T> List<T> safeList(Get<T> get) {
        try {
            List<T> out = get.get();
            return out == null ? List.of() : out;
        } catch (RuntimeException | LinkageError e) {
            return List.of();
        }
    }
}
