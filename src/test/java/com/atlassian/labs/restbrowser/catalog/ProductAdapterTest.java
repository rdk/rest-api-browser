package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.labs.restbrowser.catalog.ModuleDiscovery.RestModule;
import com.atlassian.plugin.Plugin;
import com.atlassian.plugin.metadata.PluginMetadataManager;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class ProductAdapterTest {

    private static RestModule module(String path) {
        return new RestModule("p:" + path, path, path, "1", true, "p", "P", "1", null, null, null);
    }

    private static String stability(String product, String path, String origin) {
        return new ProductAdapter(product, () -> null).stability(module(path), origin);
    }

    @Test
    public void jiraPublicApis() {
        assertEquals("supported", stability("jira", "api/2", "product"));
        assertEquals("supported", stability("jira", "api/2/", "product"));
        assertEquals("supported", stability("jira", "auth/1", "product"));
        assertEquals("supported", stability("jira", "activities/1.0", "product"));
    }

    @Test
    public void jiraDottedVersionIsNotApi2() {
        // The rule is ^api/2(/|$): "api/2.0" and "api/latest" do not match it, they are not the "api/2" module
        assertEquals("internal", stability("jira", "api/2.0", "product"));
        assertEquals("internal", stability("jira", "api/latest", "product"));
        assertEquals("internal", stability("jira", "api/3", "product"));
    }

    @Test
    public void crowdApplicationApisAreExcludedInEveryProduct() {
        for (String product : new String[]{"jira", "conf", "unknown"}) {
            ProductAdapter adapter = new ProductAdapter(product, () -> null);
            assertTrue(adapter.excluded(module("usermanagement/1")));
            assertTrue(adapter.excluded(module("appmanagement/1")));
            assertFalse(adapter.excluded(module("api/2")));
            assertFalse(adapter.excluded(module("myusermanagement/1")));
        }
    }

    @Test
    public void jiraOtherModulesAreInternal() {
        assertEquals("internal", stability("jira", "agile/1.0", "product"));
        assertEquals("internal", stability("jira", "agile/1.0", "bundled"));
    }

    @Test
    public void userInstalledPluginsAreApps() {
        assertEquals("app", stability("jira", "myplugin/1.0", "user"));
        assertEquals("app", stability("conf", "myplugin/1.0", "user"));
    }

    @Test
    public void supportedWinsOverUserOrigin() {
        assertEquals("supported", stability("jira", "api/2", "user"));
    }

    @Test
    public void confluence() {
        assertEquals("supported", stability("conf", "api", "product"));
        assertEquals("supported", stability("conf", "api/user", "product"));
        assertEquals("internal", stability("conf", "apiv2", "product"));
        assertEquals("internal", stability("conf", "experimental/1", "bundled"));
    }

    @Test
    public void unknownProductHasNoSupportedModules() {
        assertEquals("internal", stability("nope", "api/2", "product"));
        assertEquals("app", stability("nope", "api/2", "user"));
        assertEquals("internal", stability(null, "api/2", "product"));
    }

    @Test
    public void productIdIsKept() {
        assertEquals("jira", new ProductAdapter("jira", () -> null).productId());
    }

    private static Plugin plugin(boolean bundled, boolean system) {
        Plugin p = mock(Plugin.class);
        when(p.getKey()).thenReturn("the.plugin");
        when(p.isBundledPlugin()).thenReturn(bundled);
        when(p.isSystemPlugin()).thenReturn(system);
        return p;
    }

    @Test
    public void originFromMetadataManager() {
        PluginMetadataManager pmm = mock(PluginMetadataManager.class);
        Plugin user = plugin(false, false);
        Plugin system = plugin(true, true);
        Plugin bundled = plugin(true, false);
        when(pmm.isUserInstalled(user)).thenReturn(true);
        when(pmm.isSystemProvided(system)).thenReturn(true);
        ProductAdapter adapter = new ProductAdapter("jira", () -> pmm);
        assertEquals("user", adapter.origin(user));
        assertEquals("product", adapter.origin(system));
        assertEquals("bundled", adapter.origin(bundled));
    }

    @Test
    public void metadataManagerWinsOverPluginFlags() {
        PluginMetadataManager pmm = mock(PluginMetadataManager.class);
        Plugin p = plugin(false, false); // flags say user, manager says product
        when(pmm.isSystemProvided(p)).thenReturn(true);
        assertEquals("product", new ProductAdapter("jira", () -> pmm).origin(p));
    }

    @Test
    public void originFallsBackToPluginFlagsWithoutManager() {
        for (ProductAdapter adapter : new ProductAdapter[]{
                new ProductAdapter("jira", null),
                new ProductAdapter("jira", () -> null),
                new ProductAdapter("jira", () -> {
                    throw new NoClassDefFoundError("not exported");
                })}) {
            assertEquals("user", adapter.origin(plugin(false, false)));
            assertEquals("product", adapter.origin(plugin(true, true)));
            assertEquals("bundled", adapter.origin(plugin(true, false)));
        }
    }

    @Test
    public void originFallsBackWhenManagerThrows() {
        PluginMetadataManager pmm = mock(PluginMetadataManager.class);
        when(pmm.isUserInstalled(org.mockito.ArgumentMatchers.any())).thenThrow(new IllegalStateException("x"));
        assertEquals("bundled", new ProductAdapter("jira", () -> pmm).origin(plugin(true, false)));
    }

    @Test
    public void managerIsAskedAgainAfterOnePluginFailedButNotAfterItsApiWentMissing() {
        PluginMetadataManager pmm = mock(PluginMetadataManager.class);
        Plugin broken = plugin(true, false);
        Plugin fine = plugin(false, false);   // flags say user, manager says product
        when(pmm.isUserInstalled(broken)).thenThrow(new IllegalStateException("x"));
        when(pmm.isSystemProvided(fine)).thenReturn(true);
        ProductAdapter adapter = new ProductAdapter("jira", () -> pmm);
        assertEquals("bundled", adapter.origin(broken));
        assertEquals("product", adapter.origin(fine));

        PluginMetadataManager gone = mock(PluginMetadataManager.class);
        when(gone.isUserInstalled(org.mockito.ArgumentMatchers.any())).thenThrow(new NoSuchMethodError("isUserInstalled"));
        ProductAdapter old = new ProductAdapter("jira", () -> gone);
        assertEquals("bundled", old.origin(plugin(true, false)));
        assertEquals("product", old.origin(plugin(true, true)));
        assertEquals("user", old.origin(plugin(false, false)));
        org.mockito.Mockito.verify(gone, org.mockito.Mockito.times(1))
                .isUserInstalled(org.mockito.ArgumentMatchers.any());
    }

    /** Named as the OSGi importer's exception: an optional service that nobody registered throws it after its timeout. */
    private static final class ServiceUnavailableException extends RuntimeException {
        ServiceUnavailableException() {
            super("service matching filter=[(objectClass=...PluginMetadataManager)] unavailable");
        }
    }

    @Test
    public void aManagerWhoseServiceIsNotThereIsAskedOnce() {
        for (RuntimeException failure : new RuntimeException[]{
                new ServiceUnavailableException(),
                new IllegalStateException("wrapped", new ServiceUnavailableException())}) {
            PluginMetadataManager absent = mock(PluginMetadataManager.class);
            when(absent.isUserInstalled(org.mockito.ArgumentMatchers.any())).thenThrow(failure);
            ProductAdapter adapter = new ProductAdapter("jira", () -> absent);
            assertEquals("bundled", adapter.origin(plugin(true, false)));
            assertEquals("product", adapter.origin(plugin(true, true)));
            assertEquals("user", adapter.origin(plugin(false, false)));
            org.mockito.Mockito.verify(absent, org.mockito.Mockito.times(1))
                    .isUserInstalled(org.mockito.ArgumentMatchers.any());
        }
    }

    @Test
    public void aManagerThatFailedThreeTimesInARowIsNotAskedAgain() {
        PluginMetadataManager pmm = mock(PluginMetadataManager.class);
        Plugin broken = plugin(true, false);
        Plugin fine = plugin(false, false);   // flags say user, manager says product
        when(pmm.isUserInstalled(broken)).thenThrow(new IllegalStateException("x"));
        when(pmm.isSystemProvided(fine)).thenReturn(true);
        ProductAdapter adapter = new ProductAdapter("jira", () -> pmm);
        // two failures, an answer, two failures: never three in a row, so it is still asked
        for (Plugin p : new Plugin[]{broken, broken, fine, broken, broken}) {
            adapter.origin(p);
        }
        assertEquals("product", adapter.origin(fine));
        for (int i = 0; i < 3; i++) {
            assertEquals("bundled", adapter.origin(broken));
        }
        assertEquals("user", adapter.origin(fine));   // its own flags now
        org.mockito.Mockito.verify(pmm, org.mockito.Mockito.times(7)).isUserInstalled(broken);
    }
}
