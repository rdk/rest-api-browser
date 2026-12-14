package com.atlassian.labs.restbrowser.catalog;

import org.junit.Test;

import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

public class PathTemplateTest {

    @Test
    public void readsVariablesWhoseRegexHoldsBracesAndSlashes() {
        String t = "issue/{key: [^/]+}/x/{id: [0-9]{3}}/{rest: .*}";
        assertEquals(List.of("key", "id", "rest"), PathTemplate.names(t));
        assertEquals("issue/{}/x/{}/{}", PathTemplate.normalize(t));
        assertEquals("issue/{key}/x/{id}/{rest}", PathTemplate.withoutRegex(t));
        assertEquals(List.of("issue", "{key: [^/]+}", "x", "{id: [0-9]{3}}", "{rest: .*}"), PathTemplate.segments(t));
        assertEquals(List.of("a", "b"), PathTemplate.segments("/a//b/"));
        assertEquals("{}", PathTemplate.normalize("{x:\\{\\d}"));   // an escaped brace in the regex
        assertEquals("a/{b", PathTemplate.normalize("a/{b"));      // unclosed: literal text
    }

    private static Map<String, String> match(String template, String url) {
        CatalogQuery.SegmentMatch m = CatalogQuery.matchSegments(PathTemplate.segments(template), List.of(url.split("/")));
        return m == null ? null : m.params();
    }

    @Test
    public void matchesUrlsAgainstTemplatesTheWayJerseyDoes() {
        assertEquals(Map.of("key", "ABC-1"), match("issue/{key: [^/]+}", "issue/ABC-1"));
        assertEquals(Map.of("path", "a/b", "v", "3"), match("files/{path: .+}/v/{v}", "files/a/b/v/3"));
        assertEquals(Map.of("path", ""), match("files/{path: .*}", "files"));
        assertNull(match("files/{path: .+}", "files"));
        assertEquals(Map.of("name", "a+b c"), match("tag/{name}", "tag/a+b%20c"));
        assertEquals(Map.of("id", "7"), match("api/2/item/{id}", "api/latest/item/7"));
        assertNull(match("api/2/item/{id}", "api/later/item/7"));
        assertEquals(Map.of("a", "x", "b", "y.z"), match("{a}-{b}.json", "x-y.z.json"));
    }
}
