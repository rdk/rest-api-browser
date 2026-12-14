package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.labs.restbrowser.json.JsonParser;
import com.atlassian.labs.restbrowser.rest.CatalogResource;
import com.atlassian.labs.restbrowser.rest.CodeResource;
import com.atlassian.labs.restbrowser.rest.EchoResource;
import com.atlassian.labs.restbrowser.rest.EnvironmentResource;
import com.atlassian.labs.restbrowser.rest.LogResource;
import com.atlassian.labs.restbrowser.rest.McpResource;
import com.atlassian.labs.restbrowser.rest.OpenApiResource;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.QueryParam;
import org.junit.Test;

import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import static org.junit.Assert.assertEquals;

/**
 * The self OpenAPI ({@code GET /openapi}) is written by hand; this ties it to the resources: every endpoint and query
 * parameter they declare is in it, and it lists nothing they do not have.
 */
public class SelfSpecMatchesResourcesTest {

    private static final List<Class<?>> RESOURCES = List.of(CatalogResource.class, CodeResource.class,
            EchoResource.class, EnvironmentResource.class, LogResource.class, McpResource.class, OpenApiResource.class);

    @Test
    @SuppressWarnings("unchecked")
    public void selfSpecListsEveryEndpointAndQueryParameterOfTheResources() {
        Set<String> declared = new TreeSet<>();
        for (Class<?> resource : RESOURCES) {
            String root = resource.getAnnotation(Path.class).value();
            for (Method m : resource.getMethods()) {
                String verb = m.isAnnotationPresent(GET.class) ? "get" : m.isAnnotationPresent(POST.class) ? "post" : null;
                if (verb == null || (resource == McpResource.class && "get".equals(verb))) {
                    continue;   // GET /mcp only answers 405
                }
                Path sub = m.getAnnotation(Path.class);
                String path = (root + (sub == null ? "" : "/" + sub.value())).replaceAll("/+", "/").replaceAll("/$", "");
                List<String> params = new ArrayList<>();
                for (Parameter p : m.getParameters()) {
                    QueryParam q = p.getAnnotation(QueryParam.class);
                    if (q != null) {
                        params.add(q.value());
                    }
                }
                declared.add(verb + " " + path + " " + new TreeSet<>(params));
            }
        }

        Map<String, Object> spec = JsonParser.parseObject(OpenApiExporter.selfSpecJson("/jira", "1.0.0", true));
        Set<String> documented = new TreeSet<>();
        for (Map.Entry<String, Object> path : ((Map<String, Object>) spec.get("paths")).entrySet()) {
            for (Map.Entry<String, Object> op : ((Map<String, Object>) path.getValue()).entrySet()) {
                List<String> params = new ArrayList<>();
                Object list = ((Map<String, Object>) op.getValue()).get("parameters");
                for (Object p : list instanceof List<?> l ? l : List.of()) {
                    Map<String, Object> pm = (Map<String, Object>) p;
                    if ("query".equals(pm.get("in"))) {
                        params.add((String) pm.get("name"));
                    }
                }
                documented.add(op.getKey() + " " + path.getKey() + " " + new TreeSet<>(params));
            }
        }
        assertEquals(String.join("\n", declared), String.join("\n", documented));
    }
}
