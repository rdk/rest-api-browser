package com.atlassian.labs.restbrowser.rest;

import com.atlassian.labs.restbrowser.catalog.CatalogService;
import com.atlassian.labs.restbrowser.catalog.CatalogSnapshot;
import com.atlassian.labs.restbrowser.catalog.CatalogTestSupport;
import com.atlassian.labs.restbrowser.catalog.Model.ModuleEntry;
import com.atlassian.labs.restbrowser.catalog.Model.Operation;
import com.atlassian.labs.restbrowser.catalog.Model.OperationSpec;
import com.atlassian.labs.restbrowser.catalog.Model.State;
import com.atlassian.labs.restbrowser.catalog.ModuleDiscovery;
import com.atlassian.labs.restbrowser.catalog.OperationDetails;
import com.atlassian.labs.restbrowser.catalog.OperationSource;
import com.atlassian.labs.restbrowser.catalog.OperationSourceTest;
import com.atlassian.labs.restbrowser.json.JsonParser;
import com.atlassian.plugin.PluginAccessor;
import com.atlassian.sal.api.ApplicationProperties;
import com.atlassian.sal.api.UrlMode;
import com.atlassian.sal.api.user.UserKey;
import com.atlassian.sal.api.user.UserManager;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.ws.rs.core.Response;
import org.junit.Before;
import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

public class McpResourceTest {

    private final CatalogService catalog = mock(CatalogService.class);
    private final UserManager userManager = mock(UserManager.class);
    private final ApplicationProperties props = mock(ApplicationProperties.class);
    private final PluginAccessor plugins = mock(PluginAccessor.class);
    private final OperationDetails details = mock(OperationDetails.class);
    private final OperationSource source = new OperationSource(mock(ModuleDiscovery.class), () -> null);
    private final HttpServletRequest request = mock(HttpServletRequest.class);
    private McpResource resource;

    @Before
    public void setUp() {
        ModuleEntry m = CatalogTestSupport.module("demo", "demo/1", State.ok, "1.0");
        CatalogSnapshot snap = CatalogTestSupport.snapshot(
                List.of(m),
                List.of(new Operation("demo:GET:ping", "demo", CatalogTestSupport.spec("GET", "ping"))),
                true, "1.2.3-SNAPSHOT");
        when(catalog.current(any())).thenReturn(snap);
        when(props.getDisplayName()).thenReturn("Jira");
        when(props.getVersion()).thenReturn("11.3.13");
        when(props.getBuildNumber()).thenReturn("1");
        when(props.getBaseUrl(UrlMode.RELATIVE)).thenReturn("/jira");
        resource = new McpResource(catalog, userManager, props, plugins, details, source);

        UserKey admin = new UserKey("admin");
        when(userManager.getRemoteUserKey(request)).thenReturn(admin);
        when(userManager.isLicensed(admin)).thenReturn(true);
        when(userManager.isSystemAdmin(admin)).thenReturn(true);
    }

    @Test
    public void enforcesAuthMethodAndCrossOriginProtection() {
        Response getResp = resource.getNotAllowed();
        assertEquals(405, getResp.getStatus());
        assertEquals("POST", getResp.getHeaderString("Allow"));

        when(userManager.getRemoteUserKey(request)).thenReturn(null);
        assertEquals(401, resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}"), request).getStatus());

        UserKey licensedUser = new UserKey("dev");
        when(userManager.getRemoteUserKey(request)).thenReturn(licensedUser);
        when(userManager.isLicensed(licensedUser)).thenReturn(true);
        when(userManager.isSystemAdmin(licensedUser)).thenReturn(false);

        // Cross-origin cookie POST without PAT or XSRF token is blocked
        when(request.getHeader("Origin")).thenReturn("https://evil.example");
        when(request.getScheme()).thenReturn("https");
        when(request.getServerName()).thenReturn("jira.example");
        when(request.getServerPort()).thenReturn(443);
        assertEquals(403, resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}"), request).getStatus());

        // Bearer PAT bypasses browser XSRF friction even with Origin header
        when(request.getHeader("Authorization")).thenReturn("Bearer pat-secret");
        assertEquals(200, resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}"), request).getStatus());
    }

    @Test
    public void acceptsSameOriginCookiePostsBehindAProxyThatEndsTls() {
        when(props.getBaseUrl(UrlMode.CANONICAL)).thenReturn("https://jira.example/jira");
        when(request.getHeader("Origin")).thenReturn("https://jira.example");
        when(request.getScheme()).thenReturn("http");
        when(request.getServerName()).thenReturn("jira.example");
        when(request.getServerPort()).thenReturn(8080);
        assertEquals(200, resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}"), request).getStatus());
        when(request.getHeader("Origin")).thenReturn("https://jira.example.evil");
        assertEquals(403, resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}"), request).getStatus());
        when(request.getHeader("Origin")).thenReturn("http://jira.example");
        assertEquals(403, resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}"), request).getStatus());
    }

    @Test
    @SuppressWarnings("unchecked")
    public void answersBatchesNotificationsAndClientResponsesAsJsonRpcSays() {
        Response batch = resource.rpc(bytes("[{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"},"
                + "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"},"
                + "{\"jsonrpc\":\"2.0\",\"id\":\"b\",\"method\":\"nope\"}]"), request);
        assertEquals(200, batch.getStatus());
        List<Object> answers = (List<Object>) JsonParser.parse((String) batch.getEntity());
        assertEquals(2, answers.size());
        assertEquals(1L, ((Map<String, Object>) answers.get(0)).get("id"));
        assertEquals("b", ((Map<String, Object>) answers.get(1)).get("id"));
        assertEquals(202, resource.rpc(bytes("[{\"jsonrpc\":\"2.0\",\"method\":\"notifications/x\"}]"), request).getStatus());
        assertEquals(202, resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"method\":\"tools/list\"}"), request).getStatus());
        assertEquals(202, resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{}}"), request).getStatus());
        Response fractional = resource.rpc(bytes("\uFEFF{\"jsonrpc\":\"2.0\",\"id\":1.5,\"method\":\"ping\"}"), request);
        assertEquals(1.5, JsonParser.parseObject((String) fractional.getEntity()).get("id"));
        Response empty = resource.rpc(bytes("[]"), request);
        assertEquals(-32600L, ((Map<String, Object>) JsonParser.parseObject((String) empty.getEntity()).get("error")).get("code"));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void aBatchTakesTwentyMessagesAndStopsRunningRequestsOnceItsAnswerIsLarge() {
        UserKey dev = new UserKey("dev");   // a licensed user who is no administrator can send a batch
        when(userManager.getRemoteUserKey(request)).thenReturn(dev);
        when(userManager.isLicensed(dev)).thenReturn(true);
        when(userManager.isSystemAdmin(dev)).thenReturn(false);

        Response twenty = resource.rpc(bytes(pings(20)), request);
        assertEquals(20, ((List<Object>) JsonParser.parse((String) twenty.getEntity())).size());
        Response tooMany = resource.rpc(bytes(pings(21)), request);
        Map<String, Object> refused = JsonParser.parseObject((String) tooMany.getEntity());   // one error, not 21 answers
        Map<String, Object> error = (Map<String, Object>) refused.get("error");
        assertEquals(-32600L, error.get("code"));
        assertTrue(String.valueOf(error.get("message")), String.valueOf(error.get("message")).contains("at most 20 messages"));
        assertNull(refused.get("id"));

        // a module whose OpenAPI document has about 600,000 characters: two of them pass 1 MiB
        ModuleEntry big = CatalogTestSupport.module("big", "big/1", State.ok, "1.0");
        OperationSpec spec = new OperationSpec("GET", "thing", List.of(), List.of("application/json"), List.of(), null,
                false, null, "Thing", "x".repeat(600_000));
        CatalogService bigCatalog = mock(CatalogService.class);
        when(bigCatalog.current(any())).thenReturn(CatalogTestSupport.snapshot(
                List.of(big), List.of(new Operation("big:GET:thing", "big", spec)), true, "1.0"));
        McpResource bigResource = new McpResource(bigCatalog, userManager, props, plugins, details, source);
        Response large = bigResource.rpc(bytes("[" + export("1") + "," + export("2") + "," + export("3")
                + ",{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"},"
                + "{\"jsonrpc\":\"2.0\",\"id\":\"last\",\"method\":\"ping\"}]"), request);
        assertEquals(200, large.getStatus());
        String text = (String) large.getEntity();
        assertTrue("answer of " + text.length() + " characters", text.length() < 1_500_000);
        List<Map<String, Object>> answers = (List<Map<String, Object>>) JsonParser.parse(text);
        assertEquals(4, answers.size());   // the notification gets none
        assertTrue(answers.get(0).containsKey("result"));
        assertTrue(answers.get(1).containsKey("result"));
        for (int i = 2; i < 4; i++) {
            Map<String, Object> left = (Map<String, Object>) answers.get(i).get("error");
            assertEquals(-32000L, left.get("code"));
            assertTrue(String.valueOf(left.get("message")), String.valueOf(left.get("message")).contains("fewer requests per batch"));
        }
        assertEquals(3L, answers.get(2).get("id"));
        assertEquals("last", answers.get(3).get("id"));
        verify(bigCatalog, times(2)).current(any());   // the third export was not run
    }

    private static String pings(int count) {
        StringBuilder b = new StringBuilder("[");
        for (int i = 0; i < count; i++) {
            b.append(i == 0 ? "" : ",").append("{\"jsonrpc\":\"2.0\",\"id\":").append(i).append(",\"method\":\"ping\"}");
        }
        return b.append(']').toString();
    }

    private static String export(String id) {
        return "{\"jsonrpc\":\"2.0\",\"id\":" + id + ",\"method\":\"tools/call\",\"params\":"
                + "{\"name\":\"export_module_openapi\",\"arguments\":{\"module\":\"big\"}}}";
    }

    @Test
    @SuppressWarnings("unchecked")
    public void resolveUrlRefusesAPathOverItsLimits() {
        Response r = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":"
                + "{\"name\":\"resolve_url\",\"arguments\":{\"url\":\"/rest/demo/1/" + "a/".repeat(2_000) + "\"}}}"), request);
        Map<String, Object> result = (Map<String, Object>) JsonParser.parseObject((String) r.getEntity()).get("result");
        assertEquals(Boolean.TRUE, result.get("isError"));
        String text = String.valueOf(((List<Map<String, Object>>) result.get("content")).get(0).get("text"));
        assertTrue(text, text.contains("\"url-too-long\"") && text.contains("64 segments"));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void readsNumbersAndBooleansSentAsStringsAndRejectsOtherTypes() {
        Response ok = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":"
                + "{\"name\":\"search_operations\",\"arguments\":{\"q\":\"ping\",\"limit\":\"1\",\"deprecated\":\"false\"}}}"), request);
        Map<String, Object> okMap = JsonParser.parseObject((String) ok.getEntity());
        assertTrue(String.valueOf(okMap), okMap.containsKey("result"));
        Response bad = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":"
                + "{\"name\":\"search_operations\",\"arguments\":{\"limit\":\"many\"}}}"), request);
        Map<String, Object> err = (Map<String, Object>) JsonParser.parseObject((String) bad.getEntity()).get("error");
        assertEquals(-32602L, err.get("code"));
        assertTrue(String.valueOf(err.get("message")).contains("limit"));
    }

    /** A decompile that ran out of time is not a class that does not exist: only a 404 is "Resource not found". */
    @Test
    @SuppressWarnings("unchecked")
    public void aResourceReadThatFailedSaysWhyAndOnlyA404IsNotFound() {
        OperationSource failing = mock(OperationSource.class);
        McpResource mcp = new McpResource(catalog, userManager, props, plugins, details, failing);
        String read = "{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"resources/read\",\"params\":{\"uri\":\"rab://code/source/demo.Hello\"}}";
        Object[][] failures = {
                {503, "decompile-timeout", "The decompiler had no result within 30 s and was stopped. Try decompiler=cfr."},
                {503, "decompile-busy", "Other decompiles hold every slot; try again shortly."},
                {500, "decompile-empty", "The class was read, but the decompiler produced no source. Try decompiler=cfr."},
        };
        for (Object[] f : failures) {
            when(failing.decompile(any(), any(), anyLong(), any(), any(), any(), any(), any(), anyBoolean(), anyBoolean()))
                    .thenReturn(new OperationDetails.Result((Integer) f[0],
                            "{\"error\":\"" + f[1] + "\",\"hint\":\"" + f[2] + "\",\"decompilerFallback\":\"cfr\"}"));
            Map<String, Object> err = (Map<String, Object>) JsonParser.parseObject((String) mcp.rpc(bytes(read), request).getEntity()).get("error");
            assertEquals(String.valueOf(f[1]), -32603L, err.get("code"));
            String message = (String) err.get("message");
            assertTrue(message, message.contains((String) f[1]) && message.contains((String) f[2])
                    && message.contains(String.valueOf(f[0])) && message.contains("rab://code/source/demo.Hello"));
            assertFalse(message, message.contains("not found"));
        }

        when(failing.decompile(any(), any(), anyLong(), any(), any(), any(), any(), any(), anyBoolean(), anyBoolean()))
                .thenReturn(new OperationDetails.Result(404, "{\"error\":\"class-not-found\",\"hint\":\"Check the name.\"}"));
        Map<String, Object> notFound = (Map<String, Object>) JsonParser.parseObject((String) mcp.rpc(bytes(read), request).getEntity()).get("error");
        assertEquals(-32002L, notFound.get("code"));
        assertEquals("Resource not found: rab://code/source/demo.Hello", notFound.get("message"));

        // an answer that is no JSON object still says its status
        when(failing.decompile(any(), any(), anyLong(), any(), any(), any(), any(), any(), anyBoolean(), anyBoolean()))
                .thenReturn(new OperationDetails.Result(500, "oops"));
        Map<String, Object> odd = (Map<String, Object>) JsonParser.parseObject((String) mcp.rpc(bytes(read), request).getEntity()).get("error");
        assertEquals(-32603L, odd.get("code"));
        assertTrue((String) odd.get("message"), ((String) odd.get("message")).contains("500"));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void anExceptionInAToolIsAJsonRpcErrorNotAnHttp500() {
        when(catalog.current(any())).thenThrow(new IllegalStateException("boom"));
        Response r = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":"
                + "{\"name\":\"search_operations\",\"arguments\":{}}}"), request);
        assertEquals(200, r.getStatus());
        Map<String, Object> err = (Map<String, Object>) JsonParser.parseObject((String) r.getEntity()).get("error");
        assertEquals(-32603L, err.get("code"));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void supportsLifecycleToolsListRoleFilteringAndToolCalls() {
        Response init = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\"}"), request);
        assertEquals(200, init.getStatus());
        Map<String, Object> initMap = JsonParser.parseObject((String) init.getEntity());
        Map<String, Object> initRes = (Map<String, Object>) initMap.get("result");
        assertEquals(McpResource.PROTOCOL_VERSION, initRes.get("protocolVersion"));
        Map<String, Object> caps = (Map<String, Object>) initRes.get("capabilities");
        assertTrue(caps.containsKey("tools"));
        assertTrue(caps.containsKey("resources"));
        assertTrue(caps.containsKey("prompts"));

        Response notif = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}"), request);
        assertEquals(202, notif.getStatus());

        // Sysadmin sees all 21 tools
        Response adminToolsResp = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}"), request);
        List<Map<String, Object>> adminTools = (List<Map<String, Object>>)
                ((Map<String, Object>) JsonParser.parseObject((String) adminToolsResp.getEntity()).get("result")).get("tools");
        assertEquals(21, adminTools.size());

        // Resources & templates for sysadmin
        Response resListResp = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":21,\"method\":\"resources/list\"}"), request);
        List<Map<String, Object>> resList = (List<Map<String, Object>>)
                ((Map<String, Object>) JsonParser.parseObject((String) resListResp.getEntity()).get("result")).get("resources");
        assertEquals(6, resList.size());
        assertTrue(resList.stream().anyMatch(r -> "rab://environment".equals(r.get("uri"))));

        Response tplListResp = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":22,\"method\":\"resources/templates/list\"}"), request);
        List<Map<String, Object>> tplList = (List<Map<String, Object>>)
                ((Map<String, Object>) JsonParser.parseObject((String) tplListResp.getEntity()).get("result")).get("resourceTemplates");
        assertEquals(4, tplList.size());

        String cls = OperationSourceTest.SampleResource.class.getName();
        for (String uri : List.of("rab://llms.txt", "rab://llms-full.txt", "rab://catalog/summary",
                "rab://catalog/brief", "rab://openapi/self", "rab://environment", "rab://catalog/openapi/demo",
                "rab://code/class/" + cls, "rab://code/source/" + cls)) {
            Response rr = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":23,\"method\":\"resources/read\",\"params\":{\"uri\":\"" + uri + "\"}}"), request);
            Map<String, Object> rRes = (Map<String, Object>) JsonParser.parseObject((String) rr.getEntity()).get("result");
            List<Map<String, Object>> contents = (List<Map<String, Object>>) rRes.get("contents");
            assertEquals(1, contents.size());
            assertFalse(String.valueOf(contents.get(0).get("text")).isBlank());
        }

        // get_catalog_summary supports format='brief' and maxChars capping on tools
        Response briefCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":27,\"method\":\"tools/call\",\"params\":{\"name\":\"get_catalog_summary\",\"arguments\":{\"format\":\"brief\",\"top\":5}}}"), request);
        Map<String, Object> briefRes = (Map<String, Object>) JsonParser.parseObject((String) briefCall.getEntity()).get("result");
        String briefText = String.valueOf(((List<Map<String, Object>>) briefRes.get("content")).get(0).get("text"));
        assertTrue(briefText.contains("RAB Jira 11.3.13"));
        assertTrue(briefText.contains("role: sysadmin"));

        Response cappedSrcCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":28,\"method\":\"tools/call\",\"params\":{\"name\":\"decompile_source\",\"arguments\":{\"class\":\"" + cls + "\",\"maxChars\":220}}}"), request);
        Map<String, Object> cappedRes = (Map<String, Object>) JsonParser.parseObject((String) cappedSrcCall.getEntity()).get("result");
        String cappedText = String.valueOf(((List<Map<String, Object>>) cappedRes.get("content")).get(0).get("text"));
        assertTrue(cappedText.length() <= 220);
        assertTrue(cappedText.contains("truncated to 220 chars"));

        // Prompts for sysadmin
        Response promptsResp = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":24,\"method\":\"prompts/list\"}"), request);
        List<Map<String, Object>> prompts = (List<Map<String, Object>>)
                ((Map<String, Object>) JsonParser.parseObject((String) promptsResp.getEntity()).get("result")).get("prompts");
        assertEquals(3, prompts.size());

        // When Live Scalpel is enabled, sysadmin sees dual-profile-and-decompile prompt
        when(plugins.isPluginEnabled(com.atlassian.labs.restbrowser.spring.LocalBeans.LIVE_SCALPEL_KEY)).thenReturn(true);
        Response dualPromptsResp = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":29,\"method\":\"prompts/list\"}"), request);
        List<Map<String, Object>> dualPrompts = (List<Map<String, Object>>)
                ((Map<String, Object>) JsonParser.parseObject((String) dualPromptsResp.getEntity()).get("result")).get("prompts");
        assertEquals(4, dualPrompts.size());
        assertTrue(dualPrompts.stream().anyMatch(p -> "dual-profile-and-decompile".equals(p.get("name"))));

        Response dualPromptGet = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":30,\"method\":\"prompts/get\",\"params\":{\"name\":\"dual-profile-and-decompile\",\"arguments\":{\"target\":\"/rest/api/2/search\"}}}"), request);
        Map<String, Object> dpRes = (Map<String, Object>) JsonParser.parseObject((String) dualPromptGet.getEntity()).get("result");
        String dpText = String.valueOf(((Map<String, Object>) ((List<Map<String, Object>>) dpRes.get("messages")).get(0).get("content")).get("text"));
        assertTrue(dpText.contains("/rest/api/2/search"));
        assertTrue(dpText.contains("scalpel_trace"));
        assertTrue(dpText.contains("decompile_source"));

        Response debugPrompt = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":25,\"method\":\"prompts/get\",\"params\":{\"name\":\"debug-stuck-endpoint\",\"arguments\":{\"target\":\"/rest/api/2/issue\"}}}"), request);
        Map<String, Object> pRes = (Map<String, Object>) JsonParser.parseObject((String) debugPrompt.getEntity()).get("result");
        List<Map<String, Object>> msgs = (List<Map<String, Object>>) pRes.get("messages");
        String pText = String.valueOf(((Map<String, Object>) msgs.get(0).get("content")).get("text"));
        assertTrue(pText.contains("/rest/api/2/issue"));

        // Unknown resource yields -32002
        Response unknownRes = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":26,\"method\":\"resources/read\",\"params\":{\"uri\":\"rab://no/such\"}}"), request);
        assertEquals(-32002L, ((Map<String, Object>) JsonParser.parseObject((String) unknownRes.getEntity()).get("error")).get("code"));

        // Call search_operations & inspect_class as sysadmin
        Response searchCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"search_operations\",\"arguments\":{\"q\":\"ping\"}}}"), request);
        Map<String, Object> searchRes = (Map<String, Object>) JsonParser.parseObject((String) searchCall.getEntity()).get("result");
        assertEquals(Boolean.FALSE, searchRes.get("isError"));
        String searchText = String.valueOf(((List<Map<String, Object>>) searchRes.get("content")).get(0).get("text"));
        assertTrue(searchText.contains("demo:GET:ping"));

        Response clsCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"inspect_class\",\"arguments\":{\"class\":\"" + cls + "\",\"outline\":true}}}"), request);
        Map<String, Object> clsRes = (Map<String, Object>) JsonParser.parseObject((String) clsCall.getEntity()).get("result");
        assertEquals(Boolean.FALSE, clsRes.get("isError"));
        assertTrue(String.valueOf(((List<Map<String, Object>>) clsRes.get("content")).get(0).get("text")).contains("\"outline\""));

        Response listenersCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":45,\"method\":\"tools/call\",\"params\":{\"name\":\"find_event_listeners\",\"arguments\":{\"class\":\"" + cls + "\"}}}"), request);
        Map<String, Object> listenersRes = (Map<String, Object>) JsonParser.parseObject((String) listenersCall.getEntity()).get("result");
        assertEquals(Boolean.FALSE, listenersRes.get("isError"));
        assertTrue(String.valueOf(((List<Map<String, Object>>) listenersRes.get("content")).get(0).get("text")).contains("\"eventTypes\""));

        Response packageCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":46,\"method\":\"tools/call\",\"params\":{\"name\":\"inspect_package\",\"arguments\":{\"name\":\"com.example.nothing\"}}}"), request);
        Map<String, Object> packageRes = (Map<String, Object>) JsonParser.parseObject((String) packageCall.getEntity()).get("result");
        assertEquals(Boolean.FALSE, packageRes.get("isError"));
        assertTrue(String.valueOf(((List<Map<String, Object>>) packageRes.get("content")).get(0).get("text")).contains("\"exporters\""));

        Response envCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":41,\"method\":\"tools/call\",\"params\":{\"name\":\"get_environment\",\"arguments\":{\"format\":\"markdown\"}}}"), request);
        Map<String, Object> envRes = (Map<String, Object>) JsonParser.parseObject((String) envCall.getEntity()).get("result");
        assertEquals(Boolean.FALSE, envRes.get("isError"));
        assertTrue(String.valueOf(((List<Map<String, Object>>) envRes.get("content")).get(0).get("text")).contains("# Environment: Jira 11.3.13"));

        Response envBriefCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":44,\"method\":\"tools/call\",\"params\":{\"name\":\"get_environment\",\"arguments\":{\"format\":\"brief\"}}}"), request);
        Map<String, Object> envBriefRes = (Map<String, Object>) JsonParser.parseObject((String) envBriefCall.getEntity()).get("result");
        assertEquals(Boolean.FALSE, envBriefRes.get("isError"));
        String envBriefText = String.valueOf(((List<Map<String, Object>>) envBriefRes.get("content")).get(0).get("text"));
        assertTrue(envBriefText, envBriefText.startsWith("ENV Jira 11.3.13"));
        assertFalse(envBriefText, envBriefText.contains("# Environment"));

        Response pluginsCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":42,\"method\":\"tools/call\",\"params\":{\"name\":\"list_plugins\",\"arguments\":{\"limit\":10}}}"), request);
        Map<String, Object> pluginsRes = (Map<String, Object>) JsonParser.parseObject((String) pluginsCall.getEntity()).get("result");
        assertEquals(Boolean.FALSE, pluginsRes.get("isError"));
        assertTrue(String.valueOf(((List<Map<String, Object>>) pluginsRes.get("content")).get(0).get("text")).contains("\"plugins\""));

        Response filtersCall = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":43,\"method\":\"tools/call\",\"params\":{\"name\":\"find_servlet_filters\",\"arguments\":{\"url\":\"/rest/api/2/issue\"}}}"), request);
        Map<String, Object> filtersRes = (Map<String, Object>) JsonParser.parseObject((String) filtersCall.getEntity()).get("result");
        assertEquals(Boolean.FALSE, filtersRes.get("isError"));
        assertTrue(String.valueOf(((List<Map<String, Object>>) filtersRes.get("content")).get(0).get("text")).contains("\"filters\""));

        // Non-sysadmin sees only 4 catalog tools, 1 resource template, 1 prompt, and gets JSON-RPC -32003 on code/sysadmin resources & prompts
        UserKey dev = new UserKey("dev");
        when(userManager.getRemoteUserKey(request)).thenReturn(dev);
        when(userManager.isLicensed(dev)).thenReturn(true);
        when(userManager.isSystemAdmin(dev)).thenReturn(false);

        Response devToolsResp = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"tools/list\"}"), request);
        List<Map<String, Object>> devTools = (List<Map<String, Object>>)
                ((Map<String, Object>) JsonParser.parseObject((String) devToolsResp.getEntity()).get("result")).get("tools");
        assertEquals(4, devTools.size());

        Response devResListResp = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":50,\"method\":\"resources/list\"}"), request);
        List<Map<String, Object>> devResList = (List<Map<String, Object>>)
                ((Map<String, Object>) JsonParser.parseObject((String) devResListResp.getEntity()).get("result")).get("resources");
        assertEquals(5, devResList.size());
        assertFalse(devResList.stream().anyMatch(r -> "rab://environment".equals(r.get("uri"))));

        Response forbiddenEnvRes = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":501,\"method\":\"resources/read\",\"params\":{\"uri\":\"rab://environment\"}}"), request);
        assertEquals(-32003L, ((Map<String, Object>) JsonParser.parseObject((String) forbiddenEnvRes.getEntity()).get("error")).get("code"));

        for (String tool : List.of("inspect_class", "get_environment", "list_plugins", "find_servlet_filters")) {
            Response forbiddenTool = resource.rpc(bytes(
                    "{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"tools/call\",\"params\":{\"name\":\"" + tool + "\",\"arguments\":{\"class\":\"" + cls + "\"}}}"), request);
            Map<String, Object> errMap = (Map<String, Object>) JsonParser.parseObject((String) forbiddenTool.getEntity()).get("error");
            assertEquals(tool, -32003L, errMap.get("code"));
        }

        Response devTplResp = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":51,\"method\":\"resources/templates/list\"}"), request);
        List<Map<String, Object>> devTpls = (List<Map<String, Object>>)
                ((Map<String, Object>) JsonParser.parseObject((String) devTplResp.getEntity()).get("result")).get("resourceTemplates");
        assertEquals(1, devTpls.size());

        Response devPromptsResp = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":52,\"method\":\"prompts/list\"}"), request);
        List<Map<String, Object>> devPrompts = (List<Map<String, Object>>)
                ((Map<String, Object>) JsonParser.parseObject((String) devPromptsResp.getEntity()).get("result")).get("prompts");
        assertEquals(1, devPrompts.size());

        Response forbiddenCodeRes = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":53,\"method\":\"resources/read\",\"params\":{\"uri\":\"rab://code/class/" + cls + "\"}}"), request);
        assertEquals(-32003L, ((Map<String, Object>) JsonParser.parseObject((String) forbiddenCodeRes.getEntity()).get("error")).get("code"));

        Response forbiddenPrompt = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":54,\"method\":\"prompts/get\",\"params\":{\"name\":\"debug-stuck-endpoint\"}}"), request);
        assertEquals(-32003L, ((Map<String, Object>) JsonParser.parseObject((String) forbiddenPrompt.getEntity()).get("error")).get("code"));

        Response forbiddenDualPrompt = resource.rpc(bytes(
                "{\"jsonrpc\":\"2.0\",\"id\":55,\"method\":\"prompts/get\",\"params\":{\"name\":\"dual-profile-and-decompile\"}}"), request);
        assertEquals(-32003L, ((Map<String, Object>) JsonParser.parseObject((String) forbiddenDualPrompt.getEntity()).get("error")).get("code"));

        // Unknown method & parse error
        Response badMethod = resource.rpc(bytes("{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"no/such\"}"), request);
        assertEquals(-32601L, ((Map<String, Object>) JsonParser.parseObject((String) badMethod.getEntity()).get("error")).get("code"));

        Response parseErr = resource.rpc(bytes("{bad"), request);
        assertEquals(-32700L, ((Map<String, Object>) JsonParser.parseObject((String) parseErr.getEntity()).get("error")).get("code"));
    }

    private static InputStream bytes(String s) {
        return new ByteArrayInputStream(s.getBytes(StandardCharsets.UTF_8));
    }
}
