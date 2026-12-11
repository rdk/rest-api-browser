package com.atlassian.labs.restbrowser.inspect.osgi;

import com.atlassian.labs.restbrowser.inspect.osgi.OsgiPackageInspector.Exporter;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiPackageInspector.Report;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.osgi.framework.Bundle;
import org.osgi.framework.Version;
import org.osgi.framework.wiring.BundleCapability;
import org.osgi.framework.wiring.BundleRevision;
import org.osgi.framework.wiring.BundleWire;
import org.osgi.framework.wiring.BundleWiring;

import java.io.File;
import java.io.FileOutputStream;
import java.net.URL;
import java.net.URLClassLoader;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.jar.JarEntry;
import java.util.jar.JarOutputStream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class OsgiPackageInspectorTest {

    private static final String PKG = "com.example.lib";
    private static final String PATH = "com/example/lib";

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    /** A small framework of mocked bundles and wirings. */
    private final class Fake implements OsgiPackageInspector.Framework {
        final Map<Long, Bundle> bundles = new HashMap<>();
        final Map<Long, BundleWiring> wirings = new HashMap<>();
        final Map<Long, List<BundleCapability>> caps = new HashMap<>();
        final Map<Long, List<BundleWire>> provided = new HashMap<>();
        final Map<Long, List<BundleWire>> required = new HashMap<>();
        ClassLoader host;

        Bundle bundle(long id, String name, List<String> local) {
            Bundle b = mock(Bundle.class);
            when(b.getBundleId()).thenReturn(id);
            when(b.getSymbolicName()).thenReturn(name);
            when(b.getVersion()).thenReturn(new Version(1, 0, 0));
            when(b.getState()).thenReturn(Bundle.ACTIVE);
            BundleWiring w = mock(BundleWiring.class);
            when(w.getBundle()).thenReturn(b);
            when(b.adapt(BundleWiring.class)).thenReturn(w);
            caps.put(id, new ArrayList<>());
            provided.put(id, new ArrayList<>());
            required.put(id, new ArrayList<>());
            when(w.getCapabilities(BundleRevision.PACKAGE_NAMESPACE)).thenReturn(caps.get(id));
            when(w.getProvidedWires(BundleRevision.PACKAGE_NAMESPACE)).thenReturn(provided.get(id));
            when(w.getRequiredWires(BundleRevision.PACKAGE_NAMESPACE)).thenReturn(required.get(id));
            when(w.listResources(eq("/" + PATH), eq("*.class"), eq(BundleWiring.LISTRESOURCES_LOCAL))).thenReturn(local);
            bundles.put(id, b);
            wirings.put(id, w);
            return b;
        }

        BundleCapability export(long id, String version) {
            BundleCapability c = mock(BundleCapability.class);
            when(c.getAttributes()).thenReturn(Map.of(BundleRevision.PACKAGE_NAMESPACE, PKG, "version", new Version(version)));
            caps.get(id).add(c);
            return c;
        }

        void wire(long importer, long exporter, BundleCapability cap) {
            BundleWire w = mock(BundleWire.class);
            when(w.getCapability()).thenReturn(cap);
            when(w.getRequirerWiring()).thenReturn(wirings.get(importer));
            when(w.getProviderWiring()).thenReturn(wirings.get(exporter));
            provided.get(exporter).add(w);
            required.get(importer).add(w);
        }

        @Override
        public Bundle[] all() {
            return bundles.values().toArray(new Bundle[0]);
        }

        @Override
        public Bundle byId(long id) {
            return bundles.get(id);
        }

        @Override
        public ClassLoader hostLoader() {
            return host;
        }
    }

    private Fake framework() throws Exception {
        Fake fw = new Fake();
        fw.bundle(0, "org.apache.felix.framework", List.of());
        fw.bundle(5, "com.example.lib-bundle", List.of(PATH + "/A.class", PATH + "/A$1.class", PATH + "/B.class",
                PATH + "/package-info.class"));
        fw.bundle(7, "app.seven", List.of());
        fw.bundle(8, "app.eight", List.of());
        fw.bundle(9, "app.nine", List.of(PATH + "/A.class", PATH + "/C.class"));
        fw.bundle(12, "app.twelve", List.of());
        fw.bundle(3, "app.three", List.of());
        BundleCapability host = fw.export(0, "1.0.0");
        BundleCapability lib = fw.export(5, "2.3.0");
        fw.wire(12, 0, host);
        fw.wire(7, 5, lib);
        fw.wire(8, 5, lib);
        fw.host = hostLoaderWith("H.class", "I.class", "I$Inner.class");
        return fw;
    }

    /** A class loader over a temp jar holding the package's directory entry and the given class files. */
    private ClassLoader hostLoaderWith(String... classes) throws Exception {
        File jar = new File(tmp.newFolder(), "host-lib-4.5.6.jar");
        try (JarOutputStream out = new JarOutputStream(new FileOutputStream(jar))) {
            out.putNextEntry(new JarEntry("com/"));
            out.putNextEntry(new JarEntry("com/example/"));
            out.putNextEntry(new JarEntry(PATH + "/"));
            for (String c : classes) {
                out.putNextEntry(new JarEntry(PATH + "/" + c));
                out.write(new byte[] {(byte) 0xCA, (byte) 0xFE});
            }
            out.putNextEntry(new JarEntry(PATH + "/sub/Deeper.class"));
        }
        return new URLClassLoader(new URL[] {jar.toURI().toURL()}, null);
    }

    @Test
    public void listsEveryExportWithItsVersionAndImportersAndThePrivateCopies() throws Exception {
        Report r = OsgiPackageInspector.inspect(PKG, null, 100, null, framework());
        assertFalse(r.jdk());
        assertEquals(2, r.exporters().size());
        Exporter lib = r.exporters().stream().filter(e -> e.bundle().id() == 5).findFirst().orElseThrow();
        assertEquals("2.3.0", lib.version());
        assertEquals(2, lib.importerCount());
        assertEquals(List.of(7L, 8L), lib.importers().stream().map(ClassOrigin.BundleRef::id).sorted().toList());
        assertEquals("bundle", lib.library().from());
        Exporter host = r.exporters().stream().filter(e -> e.bundle().id() == 0).findFirst().orElseThrow();
        assertEquals("1.0.0", host.version());
        assertEquals(1, host.importerCount());
        assertNull(host.library());

        assertEquals(1, r.privateCount());
        assertEquals(9L, r.privateCopies().get(0).bundle().id());
        assertEquals(2, r.privateCopies().get(0).classes());
        assertNull(r.fromBundle());
        // no bundle named: the classes of the export most bundles are wired to, top-level only
        assertEquals("bundle 5 (com.example.lib-bundle)", r.classes().from());
        assertEquals(List.of(PKG + ".A", PKG + ".B"), r.classes().names());
    }

    @Test
    public void saysHowOneBundleSeesThePackage() throws Exception {
        Fake fw = framework();
        Report imports = OsgiPackageInspector.inspect(PKG, 7L, 100, null, fw);
        assertEquals("imports", imports.fromBundle().sees());
        assertEquals(5L, imports.fromBundle().provider().id());
        assertEquals("2.3.0", imports.fromBundle().version());
        assertEquals("bundle 5 (com.example.lib-bundle)", imports.classes().from());

        Report own = OsgiPackageInspector.inspect(PKG, 9L, 100, null, fw);
        assertEquals("private", own.fromBundle().sees());
        assertEquals(List.of(PKG + ".A", PKG + ".C"), own.classes().names());

        Report exporter = OsgiPackageInspector.inspect(PKG, 5L, 100, null, fw);
        assertEquals("exports", exporter.fromBundle().sees());

        Report none = OsgiPackageInspector.inspect(PKG, 3L, 100, null, fw);
        assertEquals("none", none.fromBundle().sees());
        assertTrue(none.fromBundle().note().contains("DynamicImport-Package"));
        assertEquals("bundle 5 (com.example.lib-bundle)", none.classes().from());
    }

    @Test
    public void listsTheHostsClassesFromItsJarWhenTheHostProvidesThePackage() throws Exception {
        Report r = OsgiPackageInspector.inspect(PKG, 12L, 2, null, framework());
        assertEquals("imports", r.fromBundle().sees());
        assertEquals(0L, r.fromBundle().provider().id());
        assertTrue(r.fromBundle().note().contains("host application"));
        assertEquals("host host-lib-4.5.6.jar", r.classes().from());
        assertEquals(2, r.classes().count());   // H and I; not I$Inner, not sub/Deeper
        assertEquals(List.of(PKG + ".H", PKG + ".I"), r.classes().names());
        assertFalse(r.classes().truncated());
        assertEquals("4.5.6", r.classes().library().version());
        assertEquals("host-lib", r.classes().library().artifactId());
    }

    @Test
    public void capsTheClassListAndKnowsJdkPackages() throws Exception {
        Report capped = OsgiPackageInspector.inspect(PKG, null, 1, null, framework());
        assertEquals(2, capped.classes().count());
        assertEquals(List.of(PKG + ".A"), capped.classes().names());
        assertTrue(capped.classes().truncated());

        Report jdk = OsgiPackageInspector.inspect("java.util", 7L, 10, null, framework());
        assertTrue(jdk.jdk());
        assertEquals("jdk", jdk.fromBundle().sees());
        assertNull(jdk.classes());
    }

    @Test
    public void acceptsOnlyPackageNames() {
        assertTrue(OsgiPackageInspector.PACKAGE_NAME.matcher("com.fasterxml.jackson.databind").matches());
        assertTrue(OsgiPackageInspector.PACKAGE_NAME.matcher("javax.ws.rs").matches());
        assertFalse(OsgiPackageInspector.PACKAGE_NAME.matcher("com/example").matches());
        assertFalse(OsgiPackageInspector.PACKAGE_NAME.matcher("com..example").matches());
        assertFalse(OsgiPackageInspector.PACKAGE_NAME.matcher("com.example.").matches());
        assertFalse(OsgiPackageInspector.PACKAGE_NAME.matcher("../etc").matches());
        assertFalse(OsgiPackageInspector.PACKAGE_NAME.matcher("").matches());
    }
}
