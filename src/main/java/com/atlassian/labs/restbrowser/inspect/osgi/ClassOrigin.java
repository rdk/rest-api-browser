package com.atlassian.labs.restbrowser.inspect.osgi;

import com.atlassian.labs.restbrowser.inspect.ClassGraphTraverser.ResolvedClassInfo;
import com.atlassian.labs.restbrowser.json.Json;
import org.osgi.framework.Bundle;
import org.osgi.framework.BundleContext;
import org.osgi.framework.FrameworkUtil;
import org.osgi.framework.wiring.BundleWiring;

import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.CodeSource;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Dictionary;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.function.LongSupplier;
import java.util.jar.Attributes;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;
import java.util.jar.JarInputStream;
import java.util.jar.Manifest;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Where a class that runs really comes from: the class loader that serves it (a bundle, the host application or the
 * JDK), the jar or bundle entry it was read from, that jar's library coordinates and version, and the other bundles
 * that carry a copy of their own. "Which copy of library X does plugin Y run?" is answered by the class as the
 * requesting bundle loads it, not by whichever bundle happens to contain the bytes.
 */
public final class ClassOrigin {

    /** A library's coordinates as its jar states them; {@code from} says where they were read. */
    public record Library(String groupId, String artifactId, String version, String from) {
    }

    public record BundleRef(long id, String symbolicName, String version) {
    }

    /**
     * {@code servedBy} is {@code bundle}, {@code host}, {@code jdk} or {@code unknown}; {@code bundle} is set for
     * {@code bundle}. {@code bytesFrom} is set only when the bytes shown come from another copy than the one that runs.
     * {@code alsoCarriedByTruncated}: the look for other copies ran out of time, so there may be more than the count.
     */
    public record Origin(String servedBy, BundleRef bundle, String location, Library library,
                         int alsoCarriedByCount, List<BundleRef> alsoCarriedBy, boolean alsoCarriedByTruncated,
                         String bytesFrom) {
    }

    /** What the origin needs from the OSGi framework; replaced in tests. */
    public interface Bundles {
        Bundle bundleOf(Class<?> c);

        Bundle byId(long id);

        Bundle[] all();

        /** The URL, as text, that the class's own loader gives for its bytes, or null. */
        String resourceOf(Class<?> c, String path);
    }

    static final int CARRIERS_SHOWN = 5;
    static final int CACHE_SIZE = 256;
    static final long CACHE_TTL_MS = 60_000;
    /** The time the look for other copies may take: it asks every bundle for the class's entry. */
    static final long CARRIERS_BUDGET_MS = 2_000;

    private static final Pattern BUNDLE_URL = Pattern.compile("^(?:bundle|bundleresource)://[^/:]+:(\\d+)/");
    private static final Pattern JAR_NAME = Pattern.compile("^(.+?)-(\\d[\\w.\\-]*?)(?:\\.jar)?$");
    private static final String POM_PREFIX = "META-INF/maven/";

    private static final Bundles OSGI = new Bundles() {
        @Override
        public Bundle bundleOf(Class<?> c) {
            return OsgiBundleInspector.bundleOf(c);
        }

        @Override
        public Bundle byId(long id) {
            BundleContext ctx = context();
            return ctx == null ? null : ctx.getBundle(id);
        }

        @Override
        public Bundle[] all() {
            BundleContext ctx = context();
            Bundle[] out = ctx == null ? null : ctx.getBundles();
            return out == null ? new Bundle[0] : out;
        }

        @Override
        public String resourceOf(Class<?> c, String path) {
            ClassLoader loader = c.getClassLoader();
            URL url = loader == null ? null : loader.getResource(path);
            return url == null ? null : url.toString();
        }

        private BundleContext context() {
            try {
                Bundle self = FrameworkUtil.getBundle(ClassOrigin.class);
                return self == null ? null : self.getBundleContext();
            } catch (RuntimeException | LinkageError e) {
                return null;
            }
        }
    };

    private record CacheKey(String name, long servedBundle, long bytesBundle, long modified) {
    }

    private record Cached(Origin origin, long at) {
    }

    private static final Map<CacheKey, Cached> CACHE = new LinkedHashMap<>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<CacheKey, Cached> eldest) {
            return size() > CACHE_SIZE;
        }
    };

    private ClassOrigin() {
    }

    /**
     * The origin of a resolved class, in the running framework (cached for a minute, so {@code alsoCarriedBy} is at
     * most a minute old).
     */
    public static Origin of(ResolvedClassInfo r) {
        return of(r, OSGI, System::currentTimeMillis);
    }

    static Origin of(ResolvedClassInfo r, Bundles bundles, LongSupplier clock) {
        if (r == null) {
            return null;
        }
        Class<?> c = r.loaded() != null ? r.loaded() : OsgiClassResolver.tryLoadClass(r.loader(), r.name());
        Bundle served = c == null ? null : safe(() -> bundles.bundleOf(c));
        CacheKey key = new CacheKey(r.name(), served == null ? -1 : served.getBundleId(), r.bundleId(), r.bundleModified());
        long now = clock.getAsLong();
        synchronized (CACHE) {
            Cached hit = CACHE.get(key);
            if (hit != null && now - hit.at() <= CACHE_TTL_MS) {
                return hit.origin();
            }
        }
        Origin origin = compute(r, c, served, bundles, clock);
        synchronized (CACHE) {
            CACHE.put(key, new Cached(origin, now));
        }
        return origin;
    }

    static void clearCache() {
        synchronized (CACHE) {
            CACHE.clear();
        }
    }

    private static Origin compute(ResolvedClassInfo r, Class<?> c, Bundle served, Bundles bundles, LongSupplier clock) {
        String path = r.name().replace('.', '/') + ".class";
        String kind;
        String location = null;
        Library library = null;
        if (served != null) {
            kind = "bundle";
            String jarEntry = embeddedJar(served, c == null ? null : safe(() -> bundles.resourceOf(c, path)));
            String bundleLocation = safe(served::getLocation);
            if (jarEntry != null) {
                location = (bundleLocation == null ? "bundle " + served.getBundleId() : bundleLocation) + "!/" + jarEntry;
                library = libraryOfEmbeddedJar(served, jarEntry);
            } else {
                location = bundleLocation;
                library = libraryOfBundle(served);
            }
        } else if (c != null && isJdk(c)) {
            kind = "jdk";
            Module module = c.getModule();
            location = module != null && module.isNamed() ? "jrt:/" + module.getName() : "JDK";
            library = new Library(null, module != null && module.isNamed() ? module.getName() : "java",
                    Runtime.version().toString(), "jdk");
        } else if (c != null) {
            kind = "host";
            Path jar = codeSourcePath(c);
            location = jar == null ? null : jar.toString();
            library = jar == null ? null : libraryOfFile(jar);
        } else if (r.bundleId() >= 0) {
            kind = "unknown";   // bytes found in a bundle, but the class could not be loaded to see who serves it
        } else {
            kind = r.loader() == null ? "jdk" : "unknown";
        }
        long servedId = served == null ? -1 : served.getBundleId();
        List<BundleRef> carriers = new ArrayList<>();
        int count = 0;
        boolean truncated = false;
        long start = clock.getAsLong();
        for (Bundle b : safeAll(bundles)) {
            if (clock.getAsLong() - start > CARRIERS_BUDGET_MS) {
                truncated = true;
                break;
            }
            if (b == null || b.getBundleId() == servedId || b.getBundleId() == 0 || !usable(b) || !carries(b, path)) {
                continue;
            }
            count++;
            if (carriers.size() < CARRIERS_SHOWN) {
                carriers.add(ref(b));
            }
        }
        String bytesFrom = null;
        if (c != null && !"unknown".equals(kind) && r.bundleId() != servedId) {
            Bundle other = r.bundleId() >= 0 ? safe(() -> bundles.byId(r.bundleId())) : null;
            bytesFrom = r.bundleId() >= 0
                    ? "bundle " + r.bundleId() + (other == null ? "" : " (" + other.getSymbolicName() + ")")
                    : "the host or JDK";
        }
        return new Origin(kind, served == null ? null : ref(served), OsgiBundleInspector.clip(location), library,
                count, List.copyOf(carriers), truncated, bytesFrom);
    }

    /** Writes the origin as the {@code loadedFrom} object of the code endpoints. */
    public static void write(Json j, Origin o) {
        j.name("loadedFrom");
        if (o == null) {
            j.raw("null");
            return;
        }
        j.beginObject().field("servedBy", o.servedBy());
        if (o.bundle() != null) {
            j.name("bundle");
            writeRef(j, o.bundle());
        }
        j.optional("location", o.location());
        if (o.library() != null) {
            writeLibrary(j, o.library());
        }
        j.name("alsoCarriedBy").beginObject().field("count", o.alsoCarriedByCount()).name("bundles").beginArray();
        for (BundleRef b : o.alsoCarriedBy()) {
            writeRef(j, b);
        }
        j.endArray().field("truncated", o.alsoCarriedByTruncated()).endObject();
        if (o.bytesFrom() != null) {
            j.field("bytesFrom", o.bytesFrom())
                    .field("note", "The bytes shown come from " + o.bytesFrom() + ", not from the copy that runs.");
        }
        j.endObject();
    }

    /**
     * The JSON of a code answer with its {@code loadedFrom} replaced by {@code o}: a {@code /code/class} answer is
     * cached for as long as its bundle does not change, but the other bundles that carry the class can. The JSON as it
     * was when it has no {@code loadedFrom}.
     */
    public static String withOrigin(String json, Origin o) {
        String key = "\"loadedFrom\":";
        int at = json == null ? -1 : json.indexOf(key);
        if (at < 0) {
            return json;
        }
        int end = valueEnd(json, at + key.length());
        if (end < 0) {
            return json;
        }
        Json j = new Json().beginObject();
        write(j, o);
        String member = j.endObject().toString();
        return json.substring(0, at) + member.substring(1, member.length() - 1) + json.substring(end);
    }

    /** Where the JSON object, string or literal that starts at {@code from} ends (exclusive), or -1. */
    static int valueEnd(String json, int from) {
        if (from >= json.length()) {
            return -1;
        }
        if (json.charAt(from) != '{') {
            int i = from;
            while (i < json.length() && ",}]".indexOf(json.charAt(i)) < 0) {
                i++;
            }
            return i;
        }
        int depth = 0;
        boolean inString = false;
        for (int i = from; i < json.length(); i++) {
            char ch = json.charAt(i);
            if (inString) {
                if (ch == '\\') {
                    i++;
                } else if (ch == '"') {
                    inString = false;
                }
            } else if (ch == '"') {
                inString = true;
            } else if (ch == '{' || ch == '[') {
                depth++;
            } else if ((ch == '}' || ch == ']') && --depth == 0) {
                return i + 1;
            }
        }
        return -1;
    }

    /** A library as JSON: groupId, artifactId, version and where they were read from. */
    public static void writeLibrary(Json j, Library l) {
        j.name("library").beginObject()
                .optional("groupId", l.groupId())
                .optional("artifactId", l.artifactId())
                .optional("version", l.version())
                .field("from", l.from())
                .endObject();
    }

    /** A bundle as a JSON object: id, symbolicName, version. */
    public static void writeRef(Json j, BundleRef b) {
        j.beginObject().field("id", b.id()).optional("symbolicName", b.symbolicName()).optional("version", b.version()).endObject();
    }

    // ---- what serves the class

    static boolean isJdk(Class<?> c) {
        ClassLoader loader = c.getClassLoader();
        return loader == null || loader == ClassLoader.getPlatformClassLoader() || c.getName().startsWith("java.");
    }

    static Path codeSourcePath(Class<?> c) {
        try {
            CodeSource cs = c.getProtectionDomain().getCodeSource();
            URL url = cs == null ? null : cs.getLocation();
            return url == null || !"file".equalsIgnoreCase(url.getProtocol()) ? null : Path.of(url.toURI());
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * The Bundle-ClassPath jar a class was read from, from its bundle URL ({@code bundle://42.0:2/a/B.class}). Felix
     * ({@code bundle:}) numbers its content path from 1, port 0 being the bundle's own entries ({@code getEntry}), and
     * leaves out the class path entries that do not exist (its {@code BundleRevisionImpl}); Equinox
     * ({@code bundleresource:}) counts the class path from 0.
     */
    static String embeddedJar(Bundle b, String resourceUrl) {
        if (resourceUrl == null) {
            return null;
        }
        Matcher m = BUNDLE_URL.matcher(resourceUrl);
        if (!m.find()) {
            return null;
        }
        List<String> classPath = bundleClassPath(header(b, "Bundle-ClassPath"));
        int index = Integer.parseInt(m.group(1));
        if (resourceUrl.startsWith("bundle:")) {
            classPath = existing(b, classPath);
            index--;
        }
        if (index < 0 || index >= classPath.size()) {
            return null;
        }
        String entry = classPath.get(index);
        return entry.equals(".") || entry.equals("/") || !entry.toLowerCase(Locale.ROOT).endsWith(".jar") ? null : entry;
    }

    /** The class path entries the bundle holds ("." always): the ones Felix puts in its content path. */
    private static List<String> existing(Bundle b, List<String> classPath) {
        List<String> out = new ArrayList<>();
        for (String entry : classPath) {
            if (entry.equals(".") || entry.equals("/") || safe(() -> b.getEntry(entry)) != null
                    || (!entry.endsWith("/") && safe(() -> b.getEntry(entry + "/")) != null)) {
                out.add(entry);
            }
        }
        return out;
    }

    /** The entries of a Bundle-ClassPath header, attributes dropped; "." when there is none. */
    static List<String> bundleClassPath(String header) {
        if (header == null || header.isBlank()) {
            return List.of(".");
        }
        List<String> out = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        boolean quoted = false;
        for (char ch : header.toCharArray()) {
            if (ch == '"') {
                quoted = !quoted;
            }
            if (ch == ',' && !quoted) {
                out.add(entryName(cur.toString()));
                cur.setLength(0);
            } else {
                cur.append(ch);
            }
        }
        out.add(entryName(cur.toString()));
        return out;
    }

    private static String entryName(String clause) {
        int semi = clause.indexOf(';');
        String name = (semi < 0 ? clause : clause.substring(0, semi)).trim();
        return name.startsWith("/") && name.length() > 1 ? name.substring(1) : name;
    }

    // ---- which library it is

    /** A library from its jar's own metadata: Maven's pom.properties, else the manifest, else the file name. */
    static Library libraryOfFile(Path jar) {
        if (!Files.isRegularFile(jar)) {
            return null;
        }
        try (JarFile jf = new JarFile(jar.toFile())) {
            List<Properties> poms = new ArrayList<>();
            Enumeration<JarEntry> entries = jf.entries();
            while (entries.hasMoreElements() && poms.size() < 20) {
                JarEntry e = entries.nextElement();
                if (isPom(e.getName())) {
                    try (InputStream in = jf.getInputStream(e)) {
                        poms.add(load(in));
                    }
                }
            }
            return choose(poms, jf.getManifest(), String.valueOf(jar.getFileName()));
        } catch (IOException | RuntimeException e) {
            return fromFileName(String.valueOf(jar.getFileName()));
        }
    }

    static Library libraryOfEmbeddedJar(Bundle b, String jarEntry) {
        URL url = safe(() -> b.getEntry(jarEntry));
        String name = jarEntry.substring(jarEntry.lastIndexOf('/') + 1);
        if (url == null) {
            return fromFileName(name);
        }
        try (JarInputStream in = new JarInputStream(url.openStream())) {
            List<Properties> poms = new ArrayList<>();
            for (JarEntry e = in.getNextJarEntry(); e != null && poms.size() < 20; e = in.getNextJarEntry()) {
                if (isPom(e.getName())) {
                    poms.add(load(in));
                }
            }
            return choose(poms, in.getManifest(), name);
        } catch (IOException | RuntimeException e) {
            return fromFileName(name);
        }
    }

    static Library libraryOfBundle(Bundle b) {
        List<Properties> poms = new ArrayList<>();
        try {
            Enumeration<URL> found = b.findEntries("META-INF/maven", "pom.properties", true);
            while (found != null && found.hasMoreElements() && poms.size() < 20) {
                try (InputStream in = found.nextElement().openStream()) {
                    poms.add(load(in));
                }
            }
        } catch (IOException | RuntimeException ignored) {
            // the bundle's headers say enough
        }
        Library pom = pomLibrary(poms, b.getSymbolicName());
        if (pom != null) {
            return pom;
        }
        return new Library(null, b.getSymbolicName(), String.valueOf(b.getVersion()), "bundle");
    }

    private static boolean isPom(String name) {
        return name.startsWith(POM_PREFIX) && name.endsWith("/pom.properties");
    }

    private static Properties load(InputStream in) throws IOException {
        Properties p = new Properties();
        p.load(in);
        return p;
    }

    static Library choose(List<Properties> poms, Manifest manifest, String fileName) {
        Library pom = pomLibrary(poms, fileName);
        if (pom != null) {
            return pom;
        }
        if (manifest != null) {
            Attributes a = manifest.getMainAttributes();
            String version = first(a.getValue("Implementation-Version"), a.getValue("Bundle-Version"));
            String name = first(a.getValue("Bundle-SymbolicName"), a.getValue("Implementation-Title"), a.getValue("Automatic-Module-Name"));
            if (version != null) {
                String cleanName = name == null ? null : entryName(name);
                return new Library(a.getValue("Implementation-Vendor-Id"), cleanName, version, "manifest");
            }
        }
        return fromFileName(fileName);
    }

    /** One pom.properties when there is one; with several (a shaded jar), the one the file is named after. */
    private static Library pomLibrary(List<Properties> poms, String hint) {
        Properties chosen = null;
        if (poms.size() == 1) {
            chosen = poms.get(0);
        } else if (poms.size() > 1 && hint != null) {
            String h = hint.toLowerCase(Locale.ROOT);
            for (Properties p : poms) {
                String artifact = p.getProperty("artifactId");
                if (artifact != null && (h.startsWith(artifact.toLowerCase(Locale.ROOT) + "-") || h.equals(artifact.toLowerCase(Locale.ROOT))
                        || h.endsWith("." + artifact.toLowerCase(Locale.ROOT)))) {
                    chosen = p;
                    break;
                }
            }
        }
        if (chosen == null || chosen.getProperty("version") == null) {
            return null;
        }
        return new Library(chosen.getProperty("groupId"), chosen.getProperty("artifactId"), chosen.getProperty("version"), "pom.properties");
    }

    static Library fromFileName(String fileName) {
        if (fileName == null) {
            return null;
        }
        Matcher m = JAR_NAME.matcher(fileName);
        return m.matches() ? new Library(null, m.group(1), m.group(2), "file-name") : null;
    }

    // ---- who else carries it

    private static boolean usable(Bundle b) {
        int st = b.getState();
        return st == Bundle.ACTIVE || st == Bundle.RESOLVED || st == Bundle.STARTING;
    }

    /** Whether the bundle holds the class itself (its root, WEB-INF/classes or an embedded jar), not by import. */
    static boolean carries(Bundle b, String path) {
        try {
            if (b.getEntry(path) != null || b.getEntry("WEB-INF/classes/" + path) != null) {
                return true;
            }
            BundleWiring wiring = b.adapt(BundleWiring.class);
            if (wiring == null) {
                return false;
            }
            int slash = path.lastIndexOf('/');
            Collection<String> found = wiring.listResources(slash < 0 ? "/" : "/" + path.substring(0, slash),
                    path.substring(slash + 1), BundleWiring.LISTRESOURCES_LOCAL);
            return found != null && !found.isEmpty();
        } catch (RuntimeException | LinkageError e) {
            return false;
        }
    }

    // ---- small helpers

    private static BundleRef ref(Bundle b) {
        return new BundleRef(b.getBundleId(), b.getSymbolicName(), String.valueOf(b.getVersion()));
    }

    private static String header(Bundle b, String name) {
        try {
            Dictionary<String, String> headers = b.getHeaders();
            return headers == null ? null : headers.get(name);
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static Bundle[] safeAll(Bundles bundles) {
        Bundle[] all = safe(bundles::all);
        return all == null ? new Bundle[0] : all;
    }

    private static String first(String... values) {
        for (String v : values) {
            if (v != null && !v.isBlank()) {
                return v.trim();
            }
        }
        return null;
    }

    private interface Get<T> {
        T get() throws Exception;
    }

    private static <T> T safe(Get<T> get) {
        try {
            return get.get();
        } catch (Exception | LinkageError e) {
            return null;
        }
    }
}
