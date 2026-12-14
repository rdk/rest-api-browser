package com.atlassian.labs.restbrowser.inspect.osgi;

import com.atlassian.labs.restbrowser.inspect.ClassGraphTraverser.ResolvedClassInfo;
import com.atlassian.labs.restbrowser.json.Json;
import com.atlassian.labs.restbrowser.json.JsonParser;
import org.junit.After;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.osgi.framework.Bundle;
import org.osgi.framework.Version;
import org.osgi.framework.wiring.BundleWiring;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.CodeSource;
import java.security.ProtectionDomain;
import java.security.cert.Certificate;
import java.util.Hashtable;
import java.util.List;
import java.util.Map;
import java.util.jar.Attributes;
import java.util.jar.JarEntry;
import java.util.jar.JarOutputStream;
import java.util.jar.Manifest;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class ClassOriginTest {

    /** The class the fake loaders define: small, and nothing it needs but Object. */
    public static class Sample {
    }

    static final String NAME = Sample.class.getName();
    static final String PATH = NAME.replace('.', '/') + ".class";
    /** A class that exists only in the temp jars (not on the test class path), made by {@link #classBytes}. */
    static final String HOST_ONLY = "com.example.origin.HostOnly";
    static final String HOST_ONLY_PATH = HOST_ONLY.replace('.', '/') + ".class";

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @After
    public void clear() {
        ClassOrigin.clearCache();
    }

    /** The smallest valid class file: {@code public class <name> extends Object}, no members. */
    static byte[] classBytes(String name) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (DataOutputStream out = new DataOutputStream(bytes)) {
            out.writeInt(0xCAFEBABE);
            out.writeShort(0);
            out.writeShort(52);
            out.writeShort(5);
            out.writeByte(7);
            out.writeShort(2);
            out.writeByte(1);
            out.writeUTF(name.replace('.', '/'));
            out.writeByte(7);
            out.writeShort(4);
            out.writeByte(1);
            out.writeUTF("java/lang/Object");
            out.writeShort(0x0021);
            out.writeShort(1);
            out.writeShort(3);
            out.writeShort(0);
            out.writeShort(0);
            out.writeShort(0);
            out.writeShort(0);
        }
        return bytes.toByteArray();
    }

    static byte[] sampleBytes() throws IOException {
        try (InputStream in = ClassOriginTest.class.getResourceAsStream("/" + PATH)) {
            return in.readAllBytes();
        }
    }

    /** A jar with the sample class, a pom.properties for each coordinate given, and a manifest. */
    Path jar(String fileName, String implementationVersion, String... coords) throws IOException {
        Path p = tmp.getRoot().toPath().resolve(fileName);
        Manifest mf = new Manifest();
        mf.getMainAttributes().put(Attributes.Name.MANIFEST_VERSION, "1.0");
        if (implementationVersion != null) {
            mf.getMainAttributes().put(Attributes.Name.IMPLEMENTATION_VERSION, implementationVersion);
            mf.getMainAttributes().put(Attributes.Name.IMPLEMENTATION_TITLE, "sample-lib");
        }
        try (OutputStream out = Files.newOutputStream(p); JarOutputStream jar = new JarOutputStream(out, mf)) {
            jar.putNextEntry(new JarEntry(HOST_ONLY_PATH));
            jar.write(classBytes(HOST_ONLY));
            for (String c : coords) {
                String[] gav = c.split(":");
                jar.putNextEntry(new JarEntry("META-INF/maven/" + gav[0] + "/" + gav[1] + "/pom.properties"));
                jar.write(("groupId=" + gav[0] + "\nartifactId=" + gav[1] + "\nversion=" + gav[2] + "\n").getBytes(StandardCharsets.UTF_8));
            }
        }
        return p;
    }

    /**
     * A host class loader as some products have: it defines HOST_ONLY from a jar (its code source) but does not
     * serve its classes as resources.
     */
    static final class HostLoader extends ClassLoader {
        private final byte[] bytes;
        private final CodeSource source;

        HostLoader(URL jar) throws IOException {
            super(ClassOriginTest.class.getClassLoader());
            this.bytes = classBytes(HOST_ONLY);
            this.source = jar == null ? null : new CodeSource(jar, (Certificate[]) null);
        }

        @Override
        protected synchronized Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
            if (!name.equals(HOST_ONLY)) {
                return super.loadClass(name, resolve);
            }
            Class<?> c = findLoadedClass(name);
            return c != null ? c : defineClass(name, bytes, 0, bytes.length, new ProtectionDomain(source, null));
        }

        @Override
        public URL getResource(String name) {
            return name.equals(HOST_ONLY_PATH) ? null : super.getResource(name);
        }

        @Override
        public InputStream getResourceAsStream(String name) {
            return name.equals(HOST_ONLY_PATH) ? null : super.getResourceAsStream(name);
        }
    }

    static Bundle bundle(long id, String name, String classPath) {
        Bundle b = mock(Bundle.class);
        when(b.getBundleId()).thenReturn(id);
        when(b.getSymbolicName()).thenReturn(name);
        when(b.getVersion()).thenReturn(new Version(1, 2, 0));
        when(b.getState()).thenReturn(Bundle.ACTIVE);
        when(b.getLocation()).thenReturn("file:/plugins/" + name + ".jar");
        Hashtable<String, String> headers = new Hashtable<>();
        if (classPath != null) {
            headers.put("Bundle-ClassPath", classPath);
        }
        when(b.getHeaders()).thenReturn(headers);
        return b;
    }

    /** A bundle with a private copy of the classes in an embedded jar (found by listResources, not getEntry). */
    static Bundle carrier(long id, String name) {
        Bundle b = bundle(id, name, ".,META-INF/lib/lib.jar");
        BundleWiring wiring = mock(BundleWiring.class);
        when(wiring.listResources(anyString(), anyString(), anyInt())).thenAnswer(a -> List.of(a.getArgument(0) + "/" + a.getArgument(1)));
        when(b.adapt(BundleWiring.class)).thenReturn(wiring);
        return b;
    }

    record Fake(Map<Class<?>, Bundle> owners, Bundle[] all, Map<Class<?>, String> resources) implements ClassOrigin.Bundles {
        @Override
        public Bundle bundleOf(Class<?> c) {
            return owners.get(c);
        }

        @Override
        public Bundle byId(long id) {
            for (Bundle b : all) {
                if (b.getBundleId() == id) {
                    return b;
                }
            }
            return null;
        }

        @Override
        public String resourceOf(Class<?> c, String path) {
            return resources.get(c);
        }
    }

    @Test
    public void hostServedClassNamesItsJarAndLibraryAndThePrivateCopiesElsewhere() throws Exception {
        Path jar = jar("sample-lib-2.4.1.jar", null, "org.sample:sample-lib:2.4.1");
        Class<?> c = Class.forName(HOST_ONLY, false, new HostLoader(jar.toUri().toURL()));
        // the resolver reads the bytes from the jar, as the host loader does not serve them (nor does anyone else)
        ResolvedClassInfo r = OsgiClassResolver.resolveFromCandidates(List.of(HOST_ONLY), List.of(c.getClassLoader()));
        assertNotNull("bytes read from the class's own jar", r);
        assertSame(c, r.loaded());
        assertEquals(-1, r.bundleId());
        assertArrayEquals(classBytes(HOST_ONLY), r.bytes());

        Bundle copy = carrier(42, "other.app");
        Bundle plain = bundle(43, "plain.app", null);
        ClassOrigin.Origin o = ClassOrigin.of(r, new Fake(Map.of(), new Bundle[]{copy, plain}, Map.of()), () -> 0);
        assertEquals("host", o.servedBy());
        assertNull(o.bundle());
        assertEquals(jar.toString(), o.location());
        assertEquals(new ClassOrigin.Library("org.sample", "sample-lib", "2.4.1", "pom.properties"), o.library());
        assertEquals(1, o.alsoCarriedByCount());
        assertEquals(42, o.alsoCarriedBy().get(0).id());
        assertNull(o.bytesFrom());
    }

    @Test
    public void bundleServedClassFromAnEmbeddedJarNamesThatJarsLibrary() throws Exception {
        Path lib = jar("lib.jar", null, "org.sample:sample-lib:3.0.0");   // the class's embedded jar
        Bundle owner = bundle(7, "my.plugin", ".,META-INF/lib/lib.jar");
        when(owner.getEntry("META-INF/lib/lib.jar")).thenReturn(lib.toUri().toURL());
        Bundle copy = carrier(42, "other.app");
        Class<?> c = Sample.class;
        ResolvedClassInfo r = new ResolvedClassInfo(NAME, c, c.getClassLoader(), 7, 1, sampleBytes());
        // Felix: port 1 is the bundle's root ("."), port 2 the jar
        Fake osgi = new Fake(Map.of(c, owner), new Bundle[]{owner, copy}, Map.of(c, "bundle://7.0:2/" + PATH));
        ClassOrigin.Origin o = ClassOrigin.of(r, osgi, () -> 0);
        assertEquals("bundle", o.servedBy());
        assertEquals(7, o.bundle().id());
        assertEquals("file:/plugins/my.plugin.jar!/META-INF/lib/lib.jar", o.location());
        assertEquals("3.0.0", o.library().version());
        assertEquals(1, o.alsoCarriedByCount());   // the serving bundle is not "another copy"
        assertNull(o.bytesFrom());

        // in the bundle's root: its own pom.properties, else its headers
        ClassOrigin.clearCache();
        Fake root = new Fake(Map.of(c, owner), new Bundle[]{owner}, Map.of(c, "bundle://7.0:1/" + PATH));
        ClassOrigin.Origin inRoot = ClassOrigin.of(r, root, () -> 0);
        assertEquals("file:/plugins/my.plugin.jar", inRoot.location());
        assertEquals(new ClassOrigin.Library(null, "my.plugin", "1.2.0", "bundle"), inRoot.library());
    }

    @Test
    public void saysWhenTheBytesShownComeFromAnotherCopyThanTheOneThatRuns() throws Exception {
        Bundle copy = carrier(42, "other.app");
        Class<?> c = Class.forName(HOST_ONLY, false, new HostLoader(null));   // no code source: no bytes of its own
        ResolvedClassInfo fromCopy = new ResolvedClassInfo(HOST_ONLY, null, null, 42, 1, classBytes(HOST_ONLY));
        ResolvedClassInfo kept = OsgiClassResolver.keepServed(fromCopy, c);
        assertSame(c, kept.loaded());
        assertSame(c.getClassLoader(), kept.loader());
        assertEquals(42, kept.bundleId());
        ClassOrigin.Origin o = ClassOrigin.of(kept, new Fake(Map.of(), new Bundle[]{copy}, Map.of()), () -> 0);
        assertEquals("host", o.servedBy());
        assertEquals("bundle 42 (other.app)", o.bytesFrom());

        Json j = new Json().beginObject();
        ClassOrigin.write(j, o);
        Map<String, Object> json = JsonParser.parseObject(j.endObject().toString());
        @SuppressWarnings("unchecked")
        Map<String, Object> loadedFrom = (Map<String, Object>) json.get("loadedFrom");
        assertEquals("host", loadedFrom.get("servedBy"));
        assertTrue(String.valueOf(loadedFrom.get("note")).contains("not from the copy that runs"));
    }

    @Test
    public void jdkClassesNameTheirModule() {
        ResolvedClassInfo r = new ResolvedClassInfo("java.lang.String", String.class, null, -1, 0, new byte[0]);
        ClassOrigin.Origin o = ClassOrigin.of(r, new Fake(Map.of(), new Bundle[0], Map.of()), () -> 0);
        assertEquals("jdk", o.servedBy());
        assertEquals("jrt:/java.base", o.location());
        assertEquals("java.base", o.library().artifactId());
        assertEquals("jdk", o.library().from());
    }

    @Test
    public void readsLibraryCoordinatesFromPomManifestOrFileName() throws Exception {
        Path shaded = jar("big-tool-5.1.jar", null, "org.dep:dep-a:1.0", "org.big:big-tool:5.1");
        assertEquals("big-tool", ClassOrigin.libraryOfFile(shaded).artifactId());
        Path manifestOnly = jar("whatever.jar", "9.9.9");
        assertEquals(new ClassOrigin.Library(null, "sample-lib", "9.9.9", "manifest"), ClassOrigin.libraryOfFile(manifestOnly));
        Path bare = jar("jsoup-1.17.2.jar", null);
        assertEquals(new ClassOrigin.Library(null, "jsoup", "1.17.2", "file-name"), ClassOrigin.libraryOfFile(bare));
        assertNull(ClassOrigin.fromFileName("plain.jar"));
    }

    @Test
    public void parsesBundleClassPathAndBundleUrls() throws Exception {
        assertEquals(List.of("."), ClassOrigin.bundleClassPath(null));
        assertEquals(List.of(".", "META-INF/lib/a-1.0.jar", "lib/b.jar"),
                ClassOrigin.bundleClassPath(".,/META-INF/lib/a-1.0.jar;optional:=true, lib/b.jar"));
        // Felix: port 0 is getEntry, port n the n-th class path entry that exists; Equinox counts from 0
        Bundle b = bundle(1, "x", ".,META-INF/lib/missing.jar,META-INF/lib/a-1.0.jar");
        when(b.getEntry("META-INF/lib/a-1.0.jar")).thenReturn(new URL("file:/x/a-1.0.jar"));
        assertEquals("META-INF/lib/a-1.0.jar", ClassOrigin.embeddedJar(b, "bundle://1.0:2/a/B.class"));
        assertNull(ClassOrigin.embeddedJar(b, "bundle://1.0:1/a/B.class"));
        assertEquals("META-INF/lib/a-1.0.jar", ClassOrigin.embeddedJar(b, "bundleresource://1.fwk123:2/a/B.class"));
        assertNull(ClassOrigin.embeddedJar(b, "bundle://1.0:0/a/B.class"));
        assertNull(ClassOrigin.embeddedJar(b, "bundle://1.0:5/a/B.class"));
        assertNull(ClassOrigin.embeddedJar(b, "file:/x/a/B.class"));
        // no "." in the class path: the jar is the first entry
        Bundle jarOnly = bundle(2, "y", "lib/b.jar");
        when(jarOnly.getEntry("lib/b.jar")).thenReturn(new URL("file:/x/b.jar"));
        assertEquals("lib/b.jar", ClassOrigin.embeddedJar(jarOnly, "bundle://2.0:1/a/B.class"));
    }

    @Test
    public void countsCarriersBeyondTheFirstFew() {
        Bundle[] many = new Bundle[ClassOrigin.CARRIERS_SHOWN + 3];
        for (int i = 0; i < many.length; i++) {
            many[i] = carrier(100 + i, "app" + i);
        }
        ResolvedClassInfo r = new ResolvedClassInfo(NAME, Sample.class, Sample.class.getClassLoader(), -1, 0, new byte[0]);
        ClassOrigin.Origin o = ClassOrigin.of(r, new Fake(Map.of(), many, Map.of()), () -> 0);
        assertEquals(many.length, o.alsoCarriedByCount());
        assertEquals(ClassOrigin.CARRIERS_SHOWN, o.alsoCarriedBy().size());
        assertFalse(o.alsoCarriedByTruncated());
    }

    @Test
    public void theLookForOtherCopiesStopsAtItsBudgetAndSaysSo() {
        Bundle[] many = new Bundle[10];
        for (int i = 0; i < many.length; i++) {
            many[i] = carrier(100 + i, "app" + i);
        }
        ResolvedClassInfo r = new ResolvedClassInfo(NAME, Sample.class, Sample.class.getClassLoader(), -1, 0, new byte[0]);
        long[] now = {0};
        // every bundle asked costs a second of the clock
        ClassOrigin.Origin o = ClassOrigin.of(r, new Fake(Map.of(), many, Map.of()), () -> now[0] += 1_000);
        assertTrue(o.alsoCarriedByTruncated());
        assertTrue(o.alsoCarriedByCount() > 0 && o.alsoCarriedByCount() < many.length);

        Json j = new Json().beginObject();
        ClassOrigin.write(j, o);
        @SuppressWarnings("unchecked")
        Map<String, Object> carriers = (Map<String, Object>) ((Map<String, Object>) JsonParser.parseObject(
                j.endObject().toString()).get("loadedFrom")).get("alsoCarriedBy");
        assertEquals(true, carriers.get("truncated"));
    }

    @Test
    public void aCachedAnswerGetsTheOriginAsItIsNow() {
        Bundle copy = carrier(42, "other.app");
        ResolvedClassInfo r = new ResolvedClassInfo(NAME, Sample.class, Sample.class.getClassLoader(), -1, 0, new byte[0]);
        ClassOrigin.Origin before = ClassOrigin.of(r, new Fake(Map.of(), new Bundle[0], Map.of()), () -> 0);
        Json j = new Json().beginObject().field("name", "a \"loadedFrom\": {not it}").field("bundleId", -1);
        ClassOrigin.write(j, before);
        String cached = j.name("methods").beginArray().value("x{").endArray().field("cached", true).endObject().toString();

        ClassOrigin.clearCache();
        ClassOrigin.Origin now = ClassOrigin.of(r, new Fake(Map.of(), new Bundle[]{copy}, Map.of()), () -> 0);
        String fresh = ClassOrigin.withOrigin(cached, now);

        Map<String, Object> json = JsonParser.parseObject(fresh);
        @SuppressWarnings("unchecked")
        Map<String, Object> carriers = (Map<String, Object>) ((Map<String, Object>) json.get("loadedFrom")).get("alsoCarriedBy");
        assertEquals(1L, ((Number) carriers.get("count")).longValue());
        assertEquals("a \"loadedFrom\": {not it}", json.get("name"));
        assertEquals(List.of("x{"), json.get("methods"));
        assertEquals(true, json.get("cached"));
        assertEquals("{\"a\":1}", ClassOrigin.withOrigin("{\"a\":1}", now));

        Json withNull = new Json().beginObject();
        ClassOrigin.write(withNull, null);
        String nullOrigin = withNull.field("z", 2).endObject().toString();
        assertEquals(2L, ((Number) JsonParser.parseObject(ClassOrigin.withOrigin(nullOrigin, now)).get("z")).longValue());
        assertTrue(ClassOrigin.withOrigin(nullOrigin, now).contains("\"servedBy\":\"host\""));
    }
}
