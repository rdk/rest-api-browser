package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.labs.restbrowser.catalog.Model.ModuleEntry;
import com.atlassian.labs.restbrowser.catalog.Model.Operation;
import com.atlassian.labs.restbrowser.catalog.Model.OperationSpec;
import com.atlassian.labs.restbrowser.catalog.Model.Param;
import com.atlassian.labs.restbrowser.catalog.Model.State;
import com.atlassian.labs.restbrowser.json.JsonParser;
import com.atlassian.labs.restbrowser.rest.OpenApiResource;
import com.atlassian.plugin.PluginAccessor;
import com.atlassian.sal.api.ApplicationProperties;
import com.atlassian.sal.api.UrlMode;
import com.atlassian.sal.api.user.UserKey;
import com.atlassian.sal.api.user.UserManager;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Response;
import org.junit.Test;

import java.util.List;
import java.util.Map;

import static org.junit.Assert.*;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class OpenApiExporterTest {

    @Test
    @SuppressWarnings("unchecked")
    public void selfSpecRespectsSysadminFilterAndEmitsOpenApi31() {
        Map<String, Object> licensedOnly = JsonParser.parseObject(
                OpenApiExporter.selfSpecJson("https://example.test/jira/", "1.2.3-SNAPSHOT", false));
        assertEquals("3.1.0", licensedOnly.get("openapi"));
        Map<String, Object> licensedPaths = (Map<String, Object>) licensedOnly.get("paths");
        assertTrue(licensedPaths.containsKey("/catalog/brief"));
        assertTrue(licensedPaths.containsKey("/catalog/operations"));
        assertTrue(licensedPaths.containsKey("/catalog/openapi"));
        assertTrue(licensedPaths.containsKey("/openapi"));
        assertTrue(licensedPaths.containsKey("/mcp"));
        assertFalse(licensedPaths.containsKey("/code/context"));
        assertFalse(licensedPaths.containsKey("/code/resource"));
        assertFalse(licensedPaths.containsKey("/code/class"));
        assertFalse(licensedPaths.containsKey("/code/plugins"));
        assertFalse(licensedPaths.containsKey("/code/filters"));
        assertFalse(licensedPaths.containsKey("/environment"));

        Map<String, Object> briefGet = (Map<String, Object>) ((Map<String, Object>) licensedPaths.get("/catalog/brief")).get("get");
        List<Map<String, Object>> briefParams = (List<Map<String, Object>>) briefGet.get("parameters");
        assertEquals("integer", ((Map<String, Object>) briefParams.get(0).get("schema")).get("type"));

        Map<String, Object> sysadmin = JsonParser.parseObject(
                OpenApiExporter.selfSpecJson("https://example.test/jira/", "1.2.3-SNAPSHOT", true));
        Map<String, Object> adminPaths = (Map<String, Object>) sysadmin.get("paths");
        assertTrue(adminPaths.containsKey("/code/context"));
        assertTrue(adminPaths.containsKey("/code/resource"));
        assertTrue(adminPaths.containsKey("/code/class"));
        assertTrue(adminPaths.containsKey("/code/plugins"));
        assertTrue(adminPaths.containsKey("/code/filters"));
        assertTrue(adminPaths.containsKey("/catalog/refresh"));
        assertTrue(adminPaths.containsKey("/environment"));
        Map<String, Object> envGet = (Map<String, Object>) ((Map<String, Object>) adminPaths.get("/environment")).get("get");
        assertTrue(((List<?>) envGet.get("parameters")).size() >= 1);
        Map<String, Object> ctxPost = (Map<String, Object>) ((Map<String, Object>) adminPaths.get("/code/context")).get("post");
        List<Map<String, Object>> ctxParams = (List<Map<String, Object>>) ctxPost.get("parameters");
        Map<String, Object> maxCharsParam = ctxParams.stream()
                .filter(p -> "maxChars".equals(p.get("name")))
                .findFirst().orElseThrow();
        assertEquals("integer", ((Map<String, Object>) maxCharsParam.get("schema")).get("type"));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void openApiResourcePathAvoidsDotJsonAndSupportsEtag() {
        Path path = OpenApiResource.class.getAnnotation(Path.class);
        assertNotNull(path);
        assertEquals("/openapi", path.value());

        ApplicationProperties appProps = mock(ApplicationProperties.class);
        when(appProps.getBaseUrl(UrlMode.CANONICAL)).thenReturn("https://example.test/jira");
        PluginAccessor accessor = mock(PluginAccessor.class);
        UserManager users = mock(UserManager.class);
        HttpServletRequest req = mock(HttpServletRequest.class);
        UserKey alice = new UserKey("alice");
        when(users.getRemoteUserKey(req)).thenReturn(alice);
        when(users.isLicensed(alice)).thenReturn(true);

        OpenApiResource resource = new OpenApiResource(appProps, accessor, users);
        Response first = resource.spec(req);
        assertEquals(200, first.getStatus());
        String etag = first.getHeaderString("ETag");
        assertNotNull(etag);
        Map<String, Object> body = JsonParser.parseObject((String) first.getEntity());
        assertEquals("3.1.0", body.get("openapi"));
        Map<String, Object> paths = (Map<String, Object>) body.get("paths");
        assertTrue(paths.containsKey("/openapi"));

        HttpServletRequest cachedReq = mock(HttpServletRequest.class);
        when(users.getRemoteUserKey(cachedReq)).thenReturn(alice);
        when(cachedReq.getHeader("If-None-Match")).thenReturn(etag);
        Response notModified = resource.spec(cachedReq);
        assertEquals(304, notModified.getStatus());
    }

    private static Operation op(String key, String method, String path, String consumes, String returnType, Param... params) {
        return new Operation(key, "demo", new OperationSpec(method, path, consumes == null ? List.of() : List.of(consumes),
                List.of("application/json"), List.of(params), null, false, null, null, null, null, returnType, null));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void moduleSpecMergesTemplatesKeepsEveryHandlerAndMapsTypesWhole() {
        ModuleEntry m = CatalogTestSupport.module("demo", "demo/1", State.ok, "1.0");
        CatalogSnapshot snap = CatalogTestSupport.snapshot(List.of(m), List.of(
                op("demo:GET:item/{}", "GET", "item/{id: [0-9]+}", null, "Interval",
                        new Param("id", "path", "Interval", true, null, List.of(), false),
                        new Param("tags", "query", "Settings", false, null, List.of(), false)),
                op("demo:PUT:item/{}", "PUT", "item/{id}", "application/json", "Boolean"),
                op("demo:PUT:item/{}#xml", "PUT", "item/{id}", "application/xml", null),
                op("demo:GET:a_b", "GET", "a_b", null, "List<String>"),
                op("demo:GET:a/b", "GET", "a/b", null, null)), true, "1");
        Map<String, Object> paths = (Map<String, Object>) JsonParser.parseObject(
                OpenApiExporter.moduleSpecJson(snap, "demo", "/jira", false, 2, null)).get("paths");
        assertEquals(List.of("/demo/1/item/{id}", "/demo/1/a_b", "/demo/1/a/b").stream().sorted().toList(),
                paths.keySet().stream().sorted().toList());
        Map<String, Object> item = (Map<String, Object>) paths.get("/demo/1/item/{id}");
        Map<String, Object> get = (Map<String, Object>) item.get("get");
        assertEquals("item/{id: [0-9]+}", get.get("x-jaxrs-path"));
        List<Map<String, Object>> params = (List<Map<String, Object>>) get.get("parameters");
        assertEquals("string", ((Map<String, Object>) params.get(0).get("schema")).get("type"));
        assertEquals("string", ((Map<String, Object>) params.get(1).get("schema")).get("type"));
        Map<String, Object> getSchema = (Map<String, Object>) ((Map<String, Object>) ((Map<String, Object>)
                ((Map<String, Object>) ((Map<String, Object>) get.get("responses")).get("200")).get("content"))
                .get("application/json")).get("schema");
        assertEquals("object", getSchema.get("type"));
        Map<String, Object> put = (Map<String, Object>) item.get("put");
        List<Map<String, Object>> others = (List<Map<String, Object>>) put.get("x-other-handlers");
        assertEquals(1, others.size());
        assertEquals("demo:PUT:item/{}#xml", others.get(0).get("x-operation-key"));
        String idAB = (String) ((Map<String, Object>) ((Map<String, Object>) paths.get("/demo/1/a_b")).get("get")).get("operationId");
        String idASlashB = (String) ((Map<String, Object>) ((Map<String, Object>) paths.get("/demo/1/a/b")).get("get")).get("operationId");
        assertNotEquals(idAB, idASlashB);

        assertEquals("array", OpenApiExporter.mapOpenApiType("List<String>", "object"));
        assertEquals("array", OpenApiExporter.mapOpenApiType("long[]", "object"));
        assertEquals("integer", OpenApiExporter.mapOpenApiType("long", "string"));
        assertEquals("number", OpenApiExporter.mapOpenApiType("BigDecimal", "string"));
        assertEquals("object", OpenApiExporter.mapOpenApiType("Settings", "object"));
        assertEquals("string", OpenApiExporter.mapOpenApiType("Point", "string"));
    }

    /**
     * OpenAPI has one entry per path, whatever each handler calls its variables. A path parameter the entry's template
     * does not name is not a parameter of that path, so each one is written under the name the entry uses for its
     * place, and the handler's own template says what it was called.
     */
    @Test
    @SuppressWarnings("unchecked")
    public void moduleSpecNamesPathParametersAsThePathEntryDoes() {
        ModuleEntry m = CatalogTestSupport.module("demo", "demo/1", State.ok, "1.0");
        CatalogSnapshot snap = CatalogTestSupport.snapshot(List.of(m), List.of(
                op("demo:GET:item/{}/part/{}", "GET", "item/{id}/part/{no}", null, null,
                        new Param("id", "path", "long", true, null, List.of(), false),
                        new Param("no", "path", "int", true, null, List.of(), false)),
                op("demo:DELETE:item/{}/part/{}", "DELETE", "item/{key}/part/{id}", null, null,
                        new Param("id", "path", "int", true, null, List.of(), false),
                        new Param("key", "path", "String", true, null, List.of(), false),
                        new Param("key", "query", "String", false, null, List.of(), false)),
                op("demo:GET:plain/{}", "GET", "plain/{id}", null, null,
                        new Param("id", "path", "long", true, null, List.of(), false))), true, "1");
        Map<String, Object> paths = (Map<String, Object>) JsonParser.parseObject(
                OpenApiExporter.moduleSpecJson(snap, "demo", "/jira", false, 2, null)).get("paths");
        // the entry is named after the first handler of the path: operations come sorted by key, DELETE before GET
        assertEquals(List.of("/demo/1/item/{key}/part/{id}", "/demo/1/plain/{id}"), List.copyOf(paths.keySet()));
        Map<String, Object> item = (Map<String, Object>) paths.get("/demo/1/item/{key}/part/{id}");

        Map<String, Object> delete = (Map<String, Object>) item.get("delete");
        assertEquals(List.of("path:id", "path:key", "query:key"), parameterNames(delete));
        assertNull(delete.get("x-jaxrs-path"));

        Map<String, Object> get = (Map<String, Object>) item.get("get");
        assertEquals(List.of("path:key", "path:id"), parameterNames(get));   // its {id} is the entry's {key}, its {no} the {id}
        assertEquals("item/{id}/part/{no}", get.get("x-jaxrs-path"));

        Map<String, Object> plain = (Map<String, Object>) ((Map<String, Object>) paths.get("/demo/1/plain/{id}")).get("get");
        assertEquals(List.of("path:id"), parameterNames(plain));
        assertNull(plain.get("x-jaxrs-path"));
    }

    @SuppressWarnings("unchecked")
    private static List<String> parameterNames(Map<String, Object> operation) {
        return ((List<Map<String, Object>>) operation.get("parameters")).stream()
                .map(p -> p.get("in") + ":" + p.get("name")).toList();
    }

    @Test
    @SuppressWarnings("unchecked")
    public void moduleSpecExportsPathsParamsFormBodiesAndHandlesUnknownModule() {
        ModuleEntry m1 = new ModuleEntry("demo", "demo/1", "product", "supported", "jersey", State.ok,
                null, null, 2, "com.example.demo", "Demo Plugin", "2.1.0");
        Operation op1 = new Operation("demo:GET:item/{id}", "demo",
                new OperationSpec("GET", "item/{id}", List.of(), List.of("application/json"),
                        List.of(
                                new Param("id", "path", "long", true, null, List.of(), false, "Item id", "java.lang.Long"),
                                new Param("expand", "query", "string", false, "all", List.of("all", "none"), true)),
                        "LicensedOnly", true, null, "Fetch item", "Loads one item",
                        null, "ItemDto", "com.example.ItemDto"));
        Operation op2 = new Operation("demo:POST:item", "demo",
                new OperationSpec("POST", "item", List.of("application/x-www-form-urlencoded"), List.of("application/json"),
                        List.of(new Param("title", "form", "string", true, null, List.of(), false)),
                        "AdminOnly", false, null, "Create item", null,
                        null, null, null));

        CatalogSnapshot snap = CatalogTestSupport.snapshot(List.of(m1), List.of(op1, op2), true, "1.2.3-SNAPSHOT");
        assertNull(OpenApiExporter.moduleSpecJson(snap, "missing", "/jira", false, 2, null));

        Map<String, Object> spec = JsonParser.parseObject(
                OpenApiExporter.moduleSpecJson(snap, "demo", "/jira", false, 2, null));
        assertEquals("3.1.0", spec.get("openapi"));
        assertEquals("demo", spec.get("x-module"));
        Map<String, Object> paths = (Map<String, Object>) spec.get("paths");
        Map<String, Object> getItem = (Map<String, Object>) ((Map<String, Object>) paths.get("/demo/1/item/{id}")).get("get");
        assertEquals(Boolean.TRUE, getItem.get("deprecated"));
        assertEquals("demo:GET:item/{id}", getItem.get("x-operation-key"));
        List<Map<String, Object>> params = (List<Map<String, Object>>) getItem.get("parameters");
        assertEquals(2, params.size());

        Map<String, Object> postItem = (Map<String, Object>) ((Map<String, Object>) paths.get("/demo/1/item")).get("post");
        assertNotNull(postItem.get("requestBody"));
    }
}
