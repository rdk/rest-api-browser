package com.atlassian.labs.restbrowser.rest;

import com.atlassian.annotations.security.SystemAdminOnly;
import com.atlassian.labs.restbrowser.inspect.ClusterInfoCollector;
import com.atlassian.labs.restbrowser.inspect.EnvironmentInspector;
import com.atlassian.labs.restbrowser.json.JsonParser;
import com.atlassian.plugin.PluginAccessor;
import com.atlassian.sal.api.ApplicationProperties;
import com.atlassian.sal.api.UrlMode;
import com.atlassian.sal.api.user.UserKey;
import com.atlassian.sal.api.user.UserManager;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Response;
import org.junit.Before;
import org.junit.Test;

import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class EnvironmentResourceTest {

    private final UserManager users = mock(UserManager.class);
    private final ApplicationProperties props = mock(ApplicationProperties.class);
    private final PluginAccessor plugins = mock(PluginAccessor.class);
    private final HttpServletRequest request = mock(HttpServletRequest.class);
    private EnvironmentResource resource;

    @Before
    public void setUp() {
        when(props.getBaseUrl(UrlMode.CANONICAL)).thenReturn("https://example.test/jira");
        when(props.getBaseUrl(UrlMode.RELATIVE)).thenReturn("/jira");
        when(props.getDisplayName()).thenReturn("Jira");
        when(props.getVersion()).thenReturn("11.3.13");
        when(props.getBuildNumber()).thenReturn("11030014");

        ClusterInfoCollector cluster = ClusterInfoCollector.fixed(new ClusterInfoCollector.ClusterInfo(
                false, "", "node-1", "node-1", -1L, 1,
                List.of(new ClusterInfoCollector.ClusterNode("node-1", "node-1", "10.0.0.1:40001", "ACTIVE", true))));
        resource = new EnvironmentResource(users, props, plugins, new EnvironmentInspector(cluster));
    }

    @Test
    public void enforcesSystemAdminOnlyAndNoStoreCacheControl() {
        assertEquals("/environment", EnvironmentResource.class.getAnnotation(Path.class).value());
        assertTrue(EnvironmentResource.class.isAnnotationPresent(SystemAdminOnly.class));

        // Anonymous rejected with 401
        Response anon = resource.get(request);
        assertEquals(401, anon.getStatus());
        assertEquals("no-store", anon.getHeaderString("Cache-Control"));

        // Licensed non-admin rejected with 403
        UserKey dev = new UserKey("dev");
        when(users.getRemoteUserKey(request)).thenReturn(dev);
        when(users.isLicensed(dev)).thenReturn(true);
        when(users.isAdmin(dev)).thenReturn(false);
        when(users.isSystemAdmin(dev)).thenReturn(false);
        assertEquals(403, resource.get(request).getStatus());

        // Ordinary admin (not sysadmin) rejected with 403
        UserKey admin = new UserKey("admin");
        when(users.getRemoteUserKey(request)).thenReturn(admin);
        when(users.isLicensed(admin)).thenReturn(true);
        when(users.isAdmin(admin)).thenReturn(true);
        when(users.isSystemAdmin(admin)).thenReturn(false);
        assertEquals(403, resource.get(request).getStatus());

        // Sysadmin receives 200 with private, no-store and complete JSON
        UserKey sysadmin = new UserKey("sysadmin");
        when(users.getRemoteUserKey(request)).thenReturn(sysadmin);
        when(users.isLicensed(sysadmin)).thenReturn(true);
        when(users.isAdmin(sysadmin)).thenReturn(true);
        when(users.isSystemAdmin(sysadmin)).thenReturn(true);

        Response ok = resource.get(request);
        assertEquals(200, ok.getStatus());
        assertEquals("private, no-store", ok.getHeaderString("Cache-Control"));
        Map<String, Object> body = JsonParser.parseObject((String) ok.getEntity());
        assertEquals("https://example.test/jira", body.get("baseUrl"));
        assertEquals(1L, ((Map<?, ?>) body.get("cluster")).get("nodeCount"));

        Response md = resource.get("markdown", request);
        assertEquals(200, md.getStatus());
        assertEquals("private, no-store", md.getHeaderString("Cache-Control"));
        assertTrue(md.getMediaType().toString().contains("text/markdown"));
        assertTrue(((String) md.getEntity()).contains("# Environment: Jira 11.3.13"));

        Response brief = resource.get("brief", request);
        assertEquals(200, brief.getStatus());
        assertTrue(brief.getMediaType().toString().startsWith("text/plain"));
        String briefText = (String) brief.getEntity();
        assertTrue(briefText, briefText.startsWith("ENV Jira 11.3.13"));
        assertTrue(briefText, briefText.contains("cluster: standalone, 1 node(s)"));
        assertFalse(briefText, briefText.contains("## "));
    }
}
