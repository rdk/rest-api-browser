package com.atlassian.labs.restbrowser.inspect;

import com.atlassian.labs.restbrowser.json.JsonParser;
import com.atlassian.labs.restbrowser.spring.LocalBeans;
import com.atlassian.plugin.Plugin;
import com.atlassian.plugin.PluginAccessor;
import com.atlassian.plugin.PluginInformation;
import com.atlassian.sal.api.ApplicationProperties;
import com.atlassian.sal.api.UrlMode;
import org.junit.Test;

import java.io.File;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class EnvironmentInspectorTest {

    @Test
    public void resolvesRuntimePathsAcrossOptionalPathFileAndStringVariants() {
        Object optionalApp = new Object() {
            @SuppressWarnings("unused") public Optional<Path> getLocalHomeDirectory() {
                return Optional.of(Path.of("opt-local-home"));
            }
            @SuppressWarnings("unused") public Optional<Path> getSharedHomeDirectory() {
                return Optional.of(Path.of("opt-shared-home"));
            }
        };
        EnvironmentInspector.RuntimePaths optPaths = EnvironmentInspector.runtimePaths(optionalApp);
        assertTrue(optPaths.home().endsWith("opt-local-home"));
        assertTrue(optPaths.sharedHome().endsWith("opt-shared-home"));
        assertFalse(optPaths.javaHome().isEmpty());

        Object fileApp = new Object() {
            @SuppressWarnings("unused") public File getHomeDirectory() {
                return new File("legacy-home");
            }
            @SuppressWarnings("unused") public String getSharedHomeDirectory() {
                return " /var/shared/confluence ";
            }
        };
        EnvironmentInspector.RuntimePaths filePaths = EnvironmentInspector.runtimePaths(fileApp);
        assertTrue(filePaths.home().endsWith("legacy-home"));
        assertEquals("/var/shared/confluence", filePaths.sharedHome());
    }

    @Test
    @SuppressWarnings("unchecked")
    public void collectsCompleteJsonSnapshotWithClusterCompanionAndNoSecrets() {
        ApplicationProperties props = mock(ApplicationProperties.class);
        when(props.getBaseUrl(UrlMode.CANONICAL)).thenReturn("https://example.test/confluence/");
        when(props.getBaseUrl(UrlMode.RELATIVE)).thenReturn("/confluence/");
        when(props.getDisplayName()).thenReturn("Confluence");
        when(props.getVersion()).thenReturn("10.2.20");
        when(props.getBuildNumber()).thenReturn("23584");
        when(props.getLocalHomeDirectory()).thenReturn(Optional.of(Path.of("/var/atlassian/confluence-local")));
        when(props.getSharedHomeDirectory()).thenReturn(Optional.of(Path.of("/var/atlassian/confluence-shared")));

        PluginAccessor plugins = mock(PluginAccessor.class);
        Plugin own = mock(Plugin.class);
        PluginInformation ownInfo = mock(PluginInformation.class);
        when(ownInfo.getVersion()).thenReturn("1.2.3-SNAPSHOT");
        when(own.getPluginInformation()).thenReturn(ownInfo);
        when(plugins.getPlugin(LocalBeans.PLUGIN_KEY)).thenReturn(own);

        Plugin scalpel = mock(Plugin.class);
        PluginInformation scalpelInfo = mock(PluginInformation.class);
        when(scalpelInfo.getVersion()).thenReturn("0.5.0");
        when(scalpel.getPluginInformation()).thenReturn(scalpelInfo);
        when(plugins.isPluginEnabled(LocalBeans.LIVE_SCALPEL_KEY)).thenReturn(true);
        when(plugins.getPlugin(LocalBeans.LIVE_SCALPEL_KEY)).thenReturn(scalpel);

        ClusterInfoCollector cluster = ClusterInfoCollector.fixed(new ClusterInfoCollector.ClusterInfo(
                true, "dc-cluster", "c0ffee01", "wiki-node-1", 432_000_000L, 2,
                List.of(
                        new ClusterInfoCollector.ClusterNode("c0ffee01", "wiki-node-1", "10.0.0.11:5801", "ACTIVE", true),
                        new ClusterInfoCollector.ClusterNode("c0ffee02", "wiki-node-2", "10.0.0.12:5801", "ACTIVE", false))));

        EnvironmentInspector inspector = new EnvironmentInspector(
                cluster,
                ignored -> new EnvironmentInspector.RuntimeCounts(142, 148, 290, 295),
                "app-host.internal");

        String secretPropKey = "rab.test.secret.token";
        System.setProperty(secretPropKey, "TOP_SECRET_VALUE_999");
        try {
            String raw = inspector.collectJson(props, plugins);
            assertFalse("must not leak system properties", raw.contains("TOP_SECRET_VALUE_999"));
            assertFalse("must not include secret property key", raw.contains(secretPropKey));

            Map<String, Object> parsed = JsonParser.parseObject(raw);
            assertEquals(1L, parsed.get("format"));
            assertEquals("https://example.test/confluence", parsed.get("baseUrl"));
            assertEquals("/confluence", parsed.get("contextPath"));
            assertEquals("app-host.internal", parsed.get("host"));
            assertTrue(((Number) parsed.get("pid")).longValue() > 0);
            assertTrue(((Number) parsed.get("uptimeMs")).longValue() >= 0);

            Map<String, Object> prod = (Map<String, Object>) parsed.get("product");
            assertEquals("Confluence", prod.get("name"));
            assertEquals("10.2.20", prod.get("version"));
            assertEquals("23584", prod.get("build"));

            Map<String, Object> plugin = (Map<String, Object>) parsed.get("plugin");
            assertEquals("1.2.3-SNAPSHOT", plugin.get("version"));

            Map<String, Object> vm = (Map<String, Object>) parsed.get("vm");
            assertNotNull(vm.get("name"));
            assertNotNull(vm.get("specVersion"));

            Map<String, Object> heap = (Map<String, Object>) parsed.get("heap");
            assertTrue(((Number) heap.get("used")).longValue() >= 0);
            assertTrue(((Number) heap.get("committed")).longValue() > 0);

            Map<String, Object> cl = (Map<String, Object>) parsed.get("cluster");
            assertEquals(true, cl.get("clustered"));
            assertEquals("dc-cluster", cl.get("name"));
            assertEquals("c0ffee01", cl.get("nodeId"));
            assertEquals(2L, cl.get("nodeCount"));
            assertEquals(2, ((List<?>) cl.get("nodes")).size());

            Map<String, Object> rt = (Map<String, Object>) parsed.get("runtime");
            assertEquals(142L, rt.get("pluginsEnabled"));
            assertEquals(295L, rt.get("bundlesTotal"));

            Map<String, Object> companions = (Map<String, Object>) parsed.get("companions");
            Map<String, Object> liveScalpel = (Map<String, Object>) companions.get("liveScalpel");
            assertEquals(true, liveScalpel.get("enabled"));
            assertEquals("0.5.0", liveScalpel.get("version"));
        } finally {
            System.clearProperty(secretPropKey);
        }
    }
}
