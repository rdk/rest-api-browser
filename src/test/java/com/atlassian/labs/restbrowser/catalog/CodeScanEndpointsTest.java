package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.labs.restbrowser.catalog.OperationDetails.Result;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiBundleInspector;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiBundleScanTest;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiImplementationFinder;
import org.junit.Test;
import org.mockito.MockedStatic;
import org.osgi.framework.Bundle;
import org.osgi.framework.BundleContext;
import org.osgi.framework.FrameworkUtil;
import org.osgi.framework.wiring.BundleCapability;
import org.osgi.framework.wiring.BundleRevision;
import org.osgi.framework.wiring.BundleWire;
import org.osgi.framework.wiring.BundleWiring;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static com.atlassian.labs.restbrowser.catalog.CatalogTestSupport.parseJson;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The code scan endpoints against a framework of fake bundles: the system bundle exports a host package, a product
 * bundle and a user-installed app import it, in bundle-id order.
 */
public class CodeScanEndpointsTest {

    /** The user-installed app's implementation of the host's interface. */
    public static final class UserTask implements OsgiBundleScanTest.Api {
        @Override
        public void run() {
        }
    }

    /** A class that calls the host's interface. */
    public static final class Caller {
        void call(OsgiBundleScanTest.Api api) {
            api.run();
        }
    }

    /** A REST resource with two injected collaborators of the host's package. */
    public static class TaskResource {
        private OsgiBundleScanTest.Api api;
        private OsgiBundleScanTest.AbstractApi base;

        public String run() {
            return String.valueOf(api) + base;
        }
    }

    private static final String API = OsgiBundleScanTest.Api.class.getName();
    private static final long USER_APP = 200;

    /** OperationSource with the bundle of id 200 as the user-installed app. */
    private static OperationSource source() {
        return new OperationSource(mock(ModuleDiscovery.class), () -> null, null, null, () -> true) {
            @Override
            boolean userInstalled(Bundle b) {
                return b.getBundleId() == USER_APP;
            }
        };
    }

    /** The framework as the scanners find it: the system bundle wired, for the API's package, to each importer. */
    private static MockedStatic<FrameworkUtil> framework(Bundle... importers) {
        return framework(List.of(importers), List.of());
    }

    /** The same, with bundles that do not import the API's package. */
    private static MockedStatic<FrameworkUtil> framework(List<Bundle> importers, List<Bundle> others) {
        Bundle system = OsgiBundleScanTest.bundle(0);
        Map<Long, Bundle> byId = new LinkedHashMap<>();
        byId.put(0L, system);
        others.forEach(other -> byId.put(other.getBundleId(), other));
        List<BundleWire> wires = new ArrayList<>();
        for (Bundle importer : importers) {
            byId.put(importer.getBundleId(), importer);
            BundleCapability exported = mock(BundleCapability.class);
            when(exported.getAttributes()).thenReturn(Map.of(BundleRevision.PACKAGE_NAMESPACE,
                    OsgiBundleScanTest.class.getPackageName()));
            BundleWiring importing = mock(BundleWiring.class);
            when(importing.getBundle()).thenReturn(importer);
            BundleWire wire = mock(BundleWire.class);
            when(wire.getCapability()).thenReturn(exported);
            when(wire.getRequirerWiring()).thenReturn(importing);
            wires.add(wire);
        }
        BundleWiring exporting = mock(BundleWiring.class);
        when(exporting.getProvidedWires(BundleRevision.PACKAGE_NAMESPACE)).thenReturn(wires);
        when(system.adapt(BundleWiring.class)).thenReturn(exporting);

        BundleContext context = mock(BundleContext.class);
        when(context.getBundles()).thenReturn(byId.values().toArray(new Bundle[0]));
        when(context.getBundle(anyLong())).thenAnswer(call -> byId.get(call.<Long>getArgument(0)));
        Bundle self = mock(Bundle.class);
        when(self.getBundleContext()).thenReturn(context);
        MockedStatic<FrameworkUtil> osgi = mockStatic(FrameworkUtil.class);
        osgi.when(() -> FrameworkUtil.getBundle(OsgiBundleInspector.class)).thenReturn(self);
        osgi.when(() -> FrameworkUtil.getBundle(OsgiImplementationFinder.class)).thenReturn(self);
        return osgi;
    }

    @SuppressWarnings("unchecked")
    private static List<String> classesOf(Map<String, Object> answer, String list) {
        return ((List<Map<String, Object>>) answer.get(list)).stream().map(hit -> (String) hit.get("class")).toList();
    }

    @Test
    @SuppressWarnings("unchecked")
    public void implementationsReadTheUserAppFirstAndATruncatedAnswerSaysHowToNarrowIt() {
        Bundle product = OsgiBundleScanTest.bundle(5, OsgiBundleScanTest.Sealed.class);
        Bundle userApp = OsgiBundleScanTest.bundle(USER_APP, UserTask.class);
        try (MockedStatic<FrameworkUtil> osgi = framework(product, userApp)) {
            OperationSource source = source();

            // Cut after one result: it is the app's class, not the product's, though the app's bundle id is higher.
            Result first = source.findImplementations(null, API, -1, null, null, false, 1);
            assertEquals(200, first.status());
            Map<String, Object> cut = (Map<String, Object>) parseJson(first.json());
            assertEquals(List.of(UserTask.class.getName()), classesOf(cut, "implementations"));
            assertEquals(Boolean.TRUE, cut.get("truncated"));
            assertEquals(2L, ((Number) cut.get("scannedClasses")).longValue());
            assertTrue(String.valueOf(cut.get("hint")),
                    String.valueOf(cut.get("hint")).contains("?plugin=") && String.valueOf(cut.get("hint")).contains("?bundleId="));

            // The whole answer has no hint.
            Map<String, Object> whole = (Map<String, Object>) parseJson(
                    source.findImplementations(null, API, -1, null, null, false, 10).json());
            assertEquals(List.of(UserTask.class.getName(), OsgiBundleScanTest.Sealed.class.getName()),
                    classesOf(whole, "implementations"));
            assertEquals(Boolean.FALSE, whole.get("truncated"));
            assertEquals(2L, ((Number) whole.get("scannedClasses")).longValue());
            assertFalse(whole.containsKey("hint"));

            // Already narrowed to one bundle: nothing more to suggest.
            Map<String, Object> narrowed = (Map<String, Object>) parseJson(
                    source.findImplementations(null, API, -1, 5L, null, false, 1).json());
            assertEquals(List.of(OsgiBundleScanTest.Sealed.class.getName()), classesOf(narrowed, "implementations"));
            assertFalse(narrowed.containsKey("hint"));
        }
    }

    @Test
    @SuppressWarnings("unchecked")
    public void callersOfAHostClassNoBundleImportsAreLookedForInEveryBundle() {
        // A boot-delegated package (sun.*, org.apache.xerces.*) reaches every bundle without a wire: the system
        // bundle has no importer to name, and the callers may sit anywhere.
        Bundle userApp = OsgiBundleScanTest.bundle(USER_APP, Caller.class);
        Bundle product = OsgiBundleScanTest.bundle(5, OsgiBundleScanTest.Sealed.class);
        try (MockedStatic<FrameworkUtil> osgi = framework(List.of(), List.of(product, userApp))) {
            Map<String, Object> answer = (Map<String, Object>) parseJson(
                    source().findCallers(null, API, null, -1, null, null, null, 10).json());
            assertEquals(List.of(Caller.class.getName()), classesOf(answer, "results"));
            assertEquals(2L, ((Number) answer.get("scannedClasses")).longValue());
            assertTrue(String.valueOf(answer.get("note")), String.valueOf(answer.get("note"))
                    .contains("in every bundle for a java.* class and for a host class whose package no bundle imports"));
        }

        // With importers the wiring says who can call it, and only they are read.
        Bundle stranger = OsgiBundleScanTest.bundle(6, Caller.class);
        try (MockedStatic<FrameworkUtil> osgi = framework(List.of(product), List.of(stranger))) {
            Map<String, Object> answer = (Map<String, Object>) parseJson(
                    source().findCallers(null, API, null, -1, null, null, null, 10).json());
            assertEquals(List.of(), classesOf(answer, "results"));
            assertEquals(1L, ((Number) answer.get("scannedClasses")).longValue());
        }
    }

    @Test
    @SuppressWarnings("unchecked")
    public void theContextReadsEachBundleOnceForAllTheFieldsOfOneCall() throws Exception {
        Bundle product = OsgiBundleScanTest.bundle(5, OsgiBundleScanTest.Sealed.class, OsgiBundleScanTest.Impl.class);
        Bundle userApp = OsgiBundleScanTest.bundle(USER_APP, UserTask.class);
        ModuleDiscovery discovery = mock(ModuleDiscovery.class);
        JerseyModelSource jersey = mock(JerseyModelSource.class);
        ModuleDiscovery.RestModule mod = new ModuleDiscovery.RestModule("p:mod", "demo/1", "/demo", "1", true,
                "p", "Plugin P", "1.0", "Demo module", mock(com.atlassian.plugin.Plugin.class), null);
        when(discovery.discover()).thenReturn(List.of(mod));
        java.lang.reflect.Method run = TaskResource.class.getDeclaredMethod("run");
        when(jersey.handler(mod, "p:mod:GET:run")).thenReturn(java.util.Optional.of(
                new JerseyModelSource.Handler(run, run, TaskResource.class, List.of())));
        OperationSource source = new OperationSource(discovery, () -> jersey, null, null, () -> true) {
            @Override
            boolean userInstalled(Bundle b) {
                return b.getBundleId() == USER_APP;
            }
        };
        OperationDetails details = new OperationDetails(discovery, () -> jersey,
                new ProductAdapter(mock(com.atlassian.sal.api.ApplicationProperties.class), () -> null));

        try (MockedStatic<FrameworkUtil> osgi = framework(product, userApp)) {
            Result ctx = source.investigationContext(null, "p:mod:GET:run", null, null, 120, 2, false, true, false,
                    false, "cfr", details);
            assertEquals(200, ctx.status());
            Map<String, List<String>> implementations = new LinkedHashMap<>();
            for (Map<String, Object> dep : (List<Map<String, Object>>) ((Map<String, Object>) parseJson(ctx.json()))
                    .get("dependencies")) {
                implementations.put((String) dep.get("field"), (List<String>) dep.get("implementations"));
            }
            assertEquals(List.of(UserTask.class.getName(), OsgiBundleScanTest.Sealed.class.getName()),
                    implementations.get("api"));
            assertEquals(List.of(OsgiBundleScanTest.Impl.class.getName()), implementations.get("base"));

            // Two fields, two scans of the same bundles: each bundle's classes were read once.
            verify(product, times(1)).findEntries("/", "*.class", true);
            verify(userApp, times(1)).findEntries("/", "*.class", true);
        }
    }
}
