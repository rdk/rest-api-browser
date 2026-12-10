package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.labs.restbrowser.catalog.OperationDetails.Result;
import com.atlassian.labs.restbrowser.json.JsonParser;
import com.atlassian.plugin.ModuleDescriptor;
import com.atlassian.plugin.Plugin;
import com.atlassian.plugin.PluginAccessor;
import com.atlassian.plugin.PluginInformation;
import com.atlassian.plugin.PluginState;
import org.junit.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.Assert.*;
import static org.mockito.Mockito.*;

public class PluginAndFilterInspectorTest {

    public static abstract class FakeServletFilterModuleDescriptor implements ModuleDescriptor<Object> {
        public abstract String getLocation();
        public abstract int getWeight();
        public abstract List<String> getPaths();
        public abstract Set<String> getDispatcherTypes();
        public abstract String getModuleClassName();
    }

    public static abstract class FakeRestServletFilterModuleDescriptor extends FakeServletFilterModuleDescriptor {
    }

    @Test
    @SuppressWarnings("unchecked")
    public void listsFiltersAndMatchesUrlsWithoutCallingGetModule() {
        PluginAccessor plugins = mock(PluginAccessor.class);
        ProductAdapter product = mock(ProductAdapter.class);

        Plugin appPlugin = mockPlugin("com.example.app", "Example App", "1.2.3", "Example Vendor", false, PluginState.ENABLED, 2, true);
        when(product.origin(appPlugin)).thenReturn("user");

        FakeServletFilterModuleDescriptor lateFilter = mockFilter(
                "com.example.app:late-filter", "late-filter", "Late Filter",
                "com.example.app.LateFilter", "BEFORE_DISPATCH", 200,
                List.of("/rest/*"), Set.of("REQUEST"), appPlugin,
                FakeServletFilterModuleDescriptor.class);

        FakeServletFilterModuleDescriptor earlyFilter = mockFilter(
                "com.example.app:early-filter", "early-filter", "Early Filter",
                "com.example.app.EarlyFilter", "AFTER_ENCODING", 10,
                List.of("/*"), Set.of("REQUEST", "ASYNC"), appPlugin,
                FakeServletFilterModuleDescriptor.class);

        FakeServletFilterModuleDescriptor dotActionFilter = mockFilter(
                "com.example.app:action-filter", "action-filter", "Action Filter",
                "com.example.app.ActionFilter", "before-login", 50,
                List.of("*.action"), Set.of(), appPlugin,
                FakeServletFilterModuleDescriptor.class);

        FakeRestServletFilterModuleDescriptor restModuleDesc = mock(FakeRestServletFilterModuleDescriptor.class);
        when(restModuleDesc.getCompleteKey()).thenReturn("com.example.app:rest");
        when(restModuleDesc.getKey()).thenReturn("rest");
        when(restModuleDesc.getLocation()).thenReturn("before-dispatch");
        when(restModuleDesc.getWeight()).thenReturn(100);
        when(restModuleDesc.getPaths()).thenReturn(List.of("/rest/example/*"));
        when(restModuleDesc.getPlugin()).thenReturn(appPlugin);

        when(plugins.getEnabledModuleDescriptorsByClass(ModuleDescriptor.class))
                .thenReturn(List.of(lateFilter, dotActionFilter, earlyFilter, restModuleDesc));

        // Context-prefixed URL matches /rest/* and /*, omits *.action, omits FakeServletFilter subclass without REST descriptor name mismatch
        Result res = PluginAndFilterInspector.findServletFilters(
                plugins, product, "https://host.example/jira/rest/api/2/issue/1?expand=names", null, null, false, 100);
        assertEquals(200, res.status());
        Map<String, Object> body = JsonParser.parseObject(res.json());
        assertEquals("/jira/rest/api/2/issue/1", body.get("url"));
        List<Map<String, Object>> filters = (List<Map<String, Object>>) body.get("filters");
        assertEquals(2, filters.size());
        // Sorted after-encoding -> before-dispatch
        assertEquals("com.example.app:early-filter", filters.get(0).get("completeKey"));
        assertEquals("after-encoding", filters.get(0).get("location"));
        assertEquals("com.example.app:late-filter", filters.get(1).get("completeKey"));
        assertEquals("before-dispatch", filters.get(1).get("location"));
        assertEquals("com.example.app.LateFilter", filters.get(1).get("className"));

        // Never instantiate filter instances via getModule()
        verify(lateFilter, never()).getModule();
        verify(earlyFilter, never()).getModule();
        verify(dotActionFilter, never()).getModule();
    }

    @Test
    @SuppressWarnings("unchecked")
    public void matchesServletFilterUrlPatternsAccurately() {
        assertTrue(PluginAndFilterInspector.matchesFilterPattern("/*", "/rest/api/2/issue"));
        assertTrue(PluginAndFilterInspector.matchesFilterPattern("/rest/*", "/rest/api/2/issue"));
        assertTrue(PluginAndFilterInspector.matchesFilterPattern("/rest/*", "/rest"));
        assertFalse(PluginAndFilterInspector.matchesFilterPattern("/rest/*", "/restore/item"));
        assertTrue(PluginAndFilterInspector.matchesFilterPattern("*.action", "/secure/ViewProfile.action?x=1"));
        assertFalse(PluginAndFilterInspector.matchesFilterPattern("*.action", "/rest/api/2/serverInfo"));
        assertTrue(PluginAndFilterInspector.matchesFilterPattern("/plugins/servlet/*", "/plugins/servlet/rest-api-browser"));
        assertTrue(PluginAndFilterInspector.matchesFilterPattern("/secure/*/edit", "/secure/admin/edit"));
        assertTrue(PluginAndFilterInspector.matchesFilterPattern("/exact/path", "/exact/path"));
        assertFalse(PluginAndFilterInspector.matchesFilterPattern("/exact/path", "/exact/path/2"));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void listsAndFiltersPluginsSortedUserFirstWithLimits() {
        PluginAccessor plugins = mock(PluginAccessor.class);
        ProductAdapter product = mock(ProductAdapter.class);

        Plugin pUser = mockPlugin("com.acme.user", "Acme Custom App", "2.0.0", "Acme", true, PluginState.ENABLED, 3, true);
        Plugin pProd = mockPlugin("com.atlassian.core", "Core System", "11.0", "Atlassian", true, PluginState.ENABLED, 5, true);
        Plugin pDisabled = mockPlugin("com.vendor.old", "Disabled Bundled App", "0.9", "Vendor", true, PluginState.DISABLED, 1, false);
        when(plugins.getPlugins()).thenReturn(List.of(pProd, pDisabled, pUser));
        when(plugins.isPluginEnabled("com.acme.user")).thenReturn(true);
        when(plugins.isPluginEnabled("com.atlassian.core")).thenReturn(true);
        when(plugins.isPluginEnabled("com.vendor.old")).thenReturn(false);
        when(product.origin(pUser)).thenReturn("user");
        when(product.origin(pProd)).thenReturn("product");
        when(product.origin(pDisabled)).thenReturn("bundled");

        Result all = PluginAndFilterInspector.listPlugins(plugins, product, null, null, null, 10);
        assertEquals(200, all.status());
        Map<String, Object> allMap = JsonParser.parseObject(all.json());
        assertEquals(3L, allMap.get("totalPlugins"));
        assertEquals(2L, allMap.get("enabledCount"));
        assertEquals(1L, allMap.get("userInstalledCount"));
        List<Map<String, Object>> list = (List<Map<String, Object>>) allMap.get("plugins");
        assertEquals("com.acme.user", list.get(0).get("key"));
        assertEquals("com.atlassian.core", list.get(1).get("key"));
        assertEquals("com.vendor.old", list.get(2).get("key"));

        // origin=app aliases origin=user
        Result userOnly = PluginAndFilterInspector.listPlugins(plugins, product, null, "app", true, 10);
        Map<String, Object> userMap = JsonParser.parseObject(userOnly.json());
        assertEquals(1L, userMap.get("totalMatches"));
        List<Map<String, Object>> userList = (List<Map<String, Object>>) userMap.get("plugins");
        assertEquals("com.acme.user", userList.get(0).get("key"));
    }

    private static <T extends FakeServletFilterModuleDescriptor> T mockFilter(
            String completeKey, String key, String name, String className, String location, int weight,
            List<String> paths, Set<String> dispatchers, Plugin plugin, Class<T> cls) {
        T d = mock(cls);
        when(d.getCompleteKey()).thenReturn(completeKey);
        when(d.getKey()).thenReturn(key);
        when(d.getName()).thenReturn(name);
        when(d.getLocation()).thenReturn(location);
        when(d.getWeight()).thenReturn(weight);
        when(d.getPaths()).thenReturn(paths);
        when(d.getDispatcherTypes()).thenReturn(dispatchers);
        when(d.getPlugin()).thenReturn(plugin);
        when(d.getModuleClassName()).thenReturn(className);
        return d;
    }

    private static Plugin mockPlugin(String key, String name, String ver, String vendor,
                                     boolean system, PluginState state, int mods, boolean enabled) {
        Plugin p = mock(Plugin.class);
        PluginInformation info = mock(PluginInformation.class);
        when(p.getKey()).thenReturn(key);
        when(p.getName()).thenReturn(name);
        when(p.getPluginInformation()).thenReturn(info);
        when(info.getVersion()).thenReturn(ver);
        when(info.getVendorName()).thenReturn(vendor);
        when(p.isSystemPlugin()).thenReturn(system);
        when(p.getPluginState()).thenReturn(state);
        ModuleDescriptor<?> md = mock(ModuleDescriptor.class);
        when(md.isEnabled()).thenReturn(enabled);
        when(p.getModuleDescriptors()).thenReturn(mods > 0 ? List.of(md) : List.of());
        return p;
    }
}
