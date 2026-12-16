package com.atlassian.labs.restbrowser.inspect.osgi;

import com.atlassian.labs.restbrowser.inspect.osgi.OsgiBytecodeScanner.ScanOutcome;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiClassSearcher.SearchHit;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiClassSearcher.SearchResult;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiImplementationFinder.BundleClasses;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiImplementationFinder.ImplHit;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiImplementationFinder.SubtypeScan;
import org.junit.Test;
import org.osgi.framework.Bundle;
import org.osgi.framework.Version;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URL;
import java.net.URLConnection;
import java.net.URLStreamHandler;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The bundle scans of the code search endpoints against fake bundles whose entries are real class files: subtypes
 * across bundles, the provider bundle of a class, scan order and caps, and the class-name search.
 */
public class OsgiBundleScanTest {

    public interface Api {
        void run();
    }

    public abstract static class AbstractApi implements Api {
    }

    public static class Impl extends AbstractApi {
        @Override
        public void run() {
        }
    }

    public static final class Sealed implements Api {
        @Override
        public void run() {
        }
    }

    private static final String API = Api.class.getName();
    private static final long FAR = Long.MAX_VALUE / 4;

    /** A bundle with these classes as its entries, served from the test class path. */
    public static Bundle bundle(long id, int state, Class<?>... classes) {
        Bundle b = mock(Bundle.class);
        when(b.getBundleId()).thenReturn(id);
        when(b.getState()).thenReturn(state);
        when(b.getSymbolicName()).thenReturn("fake.bundle" + id);
        when(b.getVersion()).thenReturn(new Version(1, 0, 0));
        when(b.findEntries("/", "*.class", true)).thenAnswer(inv -> {
            List<URL> urls = new ArrayList<>();
            for (Class<?> c : classes) {
                urls.add(entry(id, c));
            }
            return Collections.enumeration(urls);
        });
        return b;
    }

    public static Bundle bundle(long id, Class<?>... classes) {
        return bundle(id, Bundle.ACTIVE, classes);
    }

    private static URL entry(long id, Class<?> c) throws IOException {
        String path = c.getName().replace('.', '/') + ".class";
        URLStreamHandler handler = new URLStreamHandler() {
            @Override
            protected URLConnection openConnection(URL u) {
                return new URLConnection(u) {
                    @Override
                    public void connect() {
                    }

                    @Override
                    public InputStream getInputStream() {
                        return OsgiBundleScanTest.class.getClassLoader().getResourceAsStream(path);
                    }
                };
            }
        };
        return URL.of(URI.create("bundle://" + id + ".0:0/" + path), handler);
    }

    private static final BiFunction<Bundle, String, List<Bundle>> ONLY_ITSELF = (b, pkg) -> List.of(b);

    // ---- subtypes

    @Test
    public void aSubtypeWhoseSuperclassSitsInAnotherBundleIsFound() {
        Bundle withImpl = bundle(3, Impl.class);
        Bundle withAbstract = bundle(2, AbstractApi.class);
        Bundle withApi = bundle(1, Api.class);

        SubtypeScan scan = OsgiImplementationFinder.scanSubtypes(API, List.of(withImpl, withAbstract, withApi), false,
                false, 10, null, null, ONLY_ITSELF, 8_000, System.nanoTime() + FAR, new BundleClasses());

        assertEquals(1, scan.hits().size());
        ImplHit hit = scan.hits().get(0);
        assertEquals(Impl.class.getName(), hit.fqcn());
        assertEquals(3L, hit.bundleId());
        assertEquals("fake.bundle3 1.0.0", hit.bundleLabel());
        assertEquals("extends/implements " + AbstractApi.class.getName(), hit.via());
        assertEquals(3, scan.scannedBundles());
        assertFalse(scan.truncated());
    }

    @Test
    public void aSubtypeIsFollowedIntoTheBundlesWiredToItsPackage() {
        Bundle withApi = bundle(1, Api.class, Sealed.class);
        Bundle withAbstract = bundle(2, AbstractApi.class);
        Bundle usesAbstract = bundle(3, Impl.class);
        List<Long> followed = new ArrayList<>();
        BiFunction<Bundle, String, List<Bundle>> users = (b, pkg) -> {
            followed.add(b.getBundleId());
            return b == withAbstract ? List.of(withAbstract, usesAbstract) : List.of(b);
        };

        SubtypeScan scan = OsgiImplementationFinder.scanSubtypes(API, List.of(withApi, withAbstract), true, false, 10,
                null, null, users, 8_000, System.nanoTime() + FAR, new BundleClasses());
        assertEquals(List.of(Sealed.class.getName(), Impl.class.getName()),
                scan.hits().stream().map(ImplHit::fqcn).toList());
        assertEquals("Sealed, a final subtype, is not followed", List.of(2L, 3L), followed);
        assertEquals(3, scan.scannedBundles());

        SubtypeScan notFollowed = OsgiImplementationFinder.scanSubtypes(API, List.of(withApi, withAbstract), false,
                true, 10, null, null, users, 8_000, System.nanoTime() + FAR, new BundleClasses());
        assertEquals(List.of(Sealed.class.getName(), AbstractApi.class.getName()),
                notFollowed.hits().stream().map(ImplHit::fqcn).toList());
    }

    @Test
    public void subtypeScanStopsAtItsLimitAndClassCapAndSaysSo() {
        Bundle all = bundle(1, Api.class, AbstractApi.class, Impl.class, Sealed.class);

        SubtypeScan limited = OsgiImplementationFinder.scanSubtypes(API, List.of(all), false, false, 1, null, null,
                ONLY_ITSELF, 8_000, System.nanoTime() + FAR, new BundleClasses());
        assertEquals(1, limited.hits().size());
        assertTrue(limited.truncated());

        SubtypeScan capped = OsgiImplementationFinder.scanSubtypes(API, List.of(all, bundle(2, Impl.class)), false,
                false, 10, null, null, ONLY_ITSELF, 2, System.nanoTime() + FAR, new BundleClasses());
        assertTrue(capped.truncated());
        assertEquals(List.of(), capped.hits());
        assertEquals(2, capped.scannedClasses());

        SubtypeScan late = OsgiImplementationFinder.scanSubtypes(API, List.of(all), false, false, 10, null, null,
                ONLY_ITSELF, 8_000, System.nanoTime() - 1, new BundleClasses());
        assertTrue(late.truncated());
        assertEquals(0, late.scannedBundles());
    }

    @Test
    public void theSubtypeScanReadsUserAppsFirstSoTheClassCapCutsProductBundles() {
        // The importers of a host package come in bundle-id order, and user-installed apps have the highest ids.
        Bundle product = bundle(5, Api.class, AbstractApi.class, Sealed.class);
        Bundle userApp = bundle(200, Impl.class);
        java.util.function.Predicate<Bundle> userInstalled = b -> b.getBundleId() >= 200;

        SubtypeScan idOrder = OsgiImplementationFinder.scanSubtypes(API, List.of(product, userApp), false, false, 10,
                null, null, ONLY_ITSELF, 3, System.nanoTime() + FAR, new BundleClasses());
        assertTrue(idOrder.truncated());
        assertEquals("the cap cut the app", List.of(Sealed.class.getName()),
                idOrder.hits().stream().map(ImplHit::fqcn).toList());

        SubtypeScan userFirst = OsgiImplementationFinder.scanSubtypes(API, List.of(product, userApp), false, false, 10,
                null, userInstalled, ONLY_ITSELF, 3, System.nanoTime() + FAR, new BundleClasses());
        assertTrue(userFirst.truncated());
        assertEquals(3, userFirst.scannedClasses());
        assertEquals("the cap cut a product class", List.of(Impl.class.getName()),
                userFirst.hits().stream().map(ImplHit::fqcn).toList());

        // The bundles a subtype leads to are read in that order too.
        Bundle withApi = bundle(1, Api.class, AbstractApi.class);
        Bundle productToo = bundle(6, Sealed.class);
        BiFunction<Bundle, String, List<Bundle>> users = (b, pkg) -> List.of(withApi, productToo, userApp);
        SubtypeScan followed = OsgiImplementationFinder.scanSubtypes(API, List.of(withApi), true, false, 10,
                null, userInstalled, users, 3, System.nanoTime() + FAR, new BundleClasses());
        assertTrue(followed.truncated());
        assertEquals(List.of(Impl.class.getName()), followed.hits().stream().map(ImplHit::fqcn).toList());
    }

    @Test
    public void scansThatShareTheirReadBundlesReadEachWholeBundleOnce() {
        Bundle whole = bundle(1, Api.class, AbstractApi.class, Impl.class);
        Bundle cut = bundle(2, Sealed.class, String.class);
        BundleClasses read = new BundleClasses();

        SubtypeScan first = OsgiImplementationFinder.scanSubtypes(API, List.of(whole, cut), false, false, 10, null,
                null, ONLY_ITSELF, 4, System.nanoTime() + FAR, read);
        assertTrue("the cap cut the second bundle", first.truncated());
        assertEquals(List.of(Sealed.class.getName(), Impl.class.getName()),
                first.hits().stream().map(ImplHit::fqcn).toList());

        SubtypeScan second = OsgiImplementationFinder.scanSubtypes(AbstractApi.class.getName(), List.of(whole, cut),
                false, false, 10, null, null, ONLY_ITSELF, 8_000, System.nanoTime() + FAR, read);
        assertEquals(List.of(Impl.class.getName()), second.hits().stream().map(ImplHit::fqcn).toList());
        assertEquals(5, second.scannedClasses());
        assertFalse(second.truncated());
        verify(whole, times(1)).findEntries("/", "*.class", true);
        verify(cut, times(2)).findEntries("/", "*.class", true);

        // The classes taken from memory count for the cap as the ones read do: the answer is the one a scan alone gives.
        SubtypeScan capped = OsgiImplementationFinder.scanSubtypes(API, List.of(whole, cut), false, false, 10, null,
                null, ONLY_ITSELF, 2, System.nanoTime() + FAR, read);
        assertTrue(capped.truncated());
        assertEquals(2, capped.scannedClasses());
        assertEquals(List.of(), capped.hits());
        verify(whole, times(1)).findEntries("/", "*.class", true);
    }

    // ---- which bundle's wiring says who can use a class

    @Test
    public void providerBundleIsTheLoadingBundleThenTheBytesBundleThenTheSystemBundle() {
        Bundle system = bundle(0);
        Bundle loading = bundle(7);
        Bundle bytes = bundle(9);
        OsgiBundleInspector.Bundles fw = new OsgiBundleInspector.Bundles() {
            @Override
            public Bundle[] all() {
                return new Bundle[]{system, loading, bytes};
            }

            @Override
            public Bundle byId(long id) {
                return id == 0 ? system : id == 9 ? bytes : null;
            }
        };
        assertSame(loading, OsgiBundleInspector.providerBundle(API, Impl.class, 9, c -> loading, fw));
        assertSame(bytes, OsgiBundleInspector.providerBundle(API, Impl.class, 9, c -> null, fw));
        assertSame("a class the host serves has no bundle id: its packages are the system bundle's", system,
                OsgiBundleInspector.providerBundle("com.example.host.Service", null, -1, c -> null, fw));
        assertNull("java.* is seen by every bundle without a wire",
                OsgiBundleInspector.providerBundle("java.lang.Runnable", Runnable.class, -1, c -> null, fw));
        assertNull(OsgiBundleInspector.providerBundle("com.example.Gone", null, -1, c -> null, new OsgiBundleInspector.Bundles() {
            @Override
            public Bundle[] all() {
                throw new IllegalStateException("framework stopped");
            }

            @Override
            public Bundle byId(long id) {
                throw new IllegalStateException("framework stopped");
            }
        }));
    }

    // ---- grep, callers and listeners

    @Test
    public void scanOrderPutsThePreferredBundlesFirstAndKeepsEachGroupsOrder() {
        Bundle b1 = bundle(1);
        Bundle b2 = bundle(2);
        Bundle b3 = bundle(3);
        Bundle b4 = bundle(4);
        assertEquals(List.of(b2, b4, b1, b3), OsgiBundleInspector.scanOrder(List.of(b1, b2, b3, b4),
                b -> b.getBundleId() % 2 == 0));
        assertEquals(List.of(b1, b2), OsgiBundleInspector.scanOrder(List.of(b1, b2), null));
        assertEquals("a failing predicate leaves the bundle in place", List.of(b1, b2),
                OsgiBundleInspector.scanOrder(List.of(b1, b2), b -> {
                    throw new IllegalStateException("uninstalled");
                }));
    }

    @Test
    public void aUserBundleScannedFirstIsReadBeforeTheClassCapCutsTheScan() {
        Bundle product = bundle(1, Api.class, AbstractApi.class, Sealed.class);
        Bundle userApp = bundle(200, Impl.class);
        List<Bundle> inIdOrder = List.of(product, userApp);

        ScanOutcome<String> idOrder = OsgiBytecodeScanner.scanBundles(inIdOrder, "", 10, null,
                (fqcn, bytes, bid, label, key) -> bid == 200 ? fqcn : null, 3, System.nanoTime() + FAR);
        assertTrue(idOrder.truncated());
        assertEquals(List.of(), idOrder.hits());

        ScanOutcome<String> userFirst = OsgiBytecodeScanner.scanBundles(
                OsgiBundleInspector.scanOrder(inIdOrder, b -> b.getBundleId() == 200), "", 10, null,
                (fqcn, bytes, bid, label, key) -> bid == 200 ? fqcn : null, 3, System.nanoTime() + FAR);
        assertEquals(List.of(Impl.class.getName()), userFirst.hits());
    }

    @Test
    public void scanBundlesSkipsUnusableBundlesAndFiltersByPackage() {
        Bundle installed = bundle(1, Bundle.INSTALLED, Impl.class);
        Bundle gone = mock(Bundle.class);
        when(gone.getBundleId()).thenReturn(2L);
        when(gone.getState()).thenReturn(Bundle.ACTIVE);
        when(gone.findEntries("/", "*.class", true)).thenThrow(new IllegalStateException("uninstalled"));
        Bundle good = bundle(3, Api.class, Impl.class, String.class);

        ScanOutcome<String> out = OsgiBytecodeScanner.scanBundles(List.of(installed, gone, good),
                OsgiBundleScanTest.class.getPackageName(), 10, b -> "plugin" + b.getBundleId(),
                (fqcn, bytes, bid, label, key) -> fqcn + "@" + key + ":" + bytes.length, 8_000, System.nanoTime() + FAR);
        assertEquals(2, out.scannedBundles());
        assertEquals("String is outside the package prefix", 2, out.scannedClasses());
        assertEquals(2, out.hits().size());
        assertTrue(out.hits().get(0).startsWith(Api.class.getName() + "@plugin3:"));
        assertFalse(out.truncated());

        ScanOutcome<String> limited = OsgiBytecodeScanner.scanBundles(List.of(good), "", 1, null,
                (fqcn, bytes, bid, label, key) -> fqcn, 8_000, System.nanoTime() + FAR);
        assertEquals(1, limited.hits().size());
        assertTrue(limited.truncated());
    }

    // ---- class search

    @Test
    public void classSearchFindsNamesInTheFrameworksBundles() {
        Bundle one = bundle(1, Api.class, AbstractApi.class);
        Bundle stopped = bundle(2, Bundle.INSTALLED, Impl.class);
        Bundle three = bundle(3, Impl.class, Sealed.class);
        OsgiBundleInspector.Bundles fw = new OsgiBundleInspector.Bundles() {
            @Override
            public Bundle[] all() {
                return new Bundle[]{one, stopped, three};
            }

            @Override
            public Bundle byId(long id) {
                return Map.of(1L, one, 2L, stopped, 3L, three).get(id);
            }
        };
        long far = System.nanoTime() + FAR;

        SearchResult api = OsgiClassSearcher.search("osgibundlescantest$abstractapi", 10, null, List.of(),
                b -> "key" + b.getBundleId(), fw, far);
        assertEquals(List.of(new SearchHit(AbstractApi.class.getName(), 1, "fake.bundle1 1.0.0", "key1")), api.hits());

        SearchResult impl = OsgiClassSearcher.search("OsgiBundleScanTest$Impl", 10, null, List.of(), null, fw, far);
        assertEquals("a stopped bundle is not read", List.of(3L), impl.hits().stream().map(SearchHit::bundleId).toList());

        SearchResult limited = OsgiClassSearcher.search("OsgiBundleScanTest", 2, null, List.of(), null, fw, far);
        assertEquals(2, limited.hits().size());
        assertTrue(limited.truncated());

        SearchResult inBundle = OsgiClassSearcher.search("OsgiBundleScanTest", 10, 3L, List.of(), null, fw, far);
        assertEquals(List.of(Impl.class.getName(), Sealed.class.getName()),
                inBundle.hits().stream().map(SearchHit::fqcn).toList());

        SearchResult late = OsgiClassSearcher.search("OsgiBundleScanTest", 10, null, List.of(), null, fw,
                System.nanoTime() - 1);
        assertTrue(late.truncated());
        assertEquals(List.of(), late.hits());
    }
}
