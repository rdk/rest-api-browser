package com.atlassian.labs.restbrowser.catalog;

import org.junit.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class PathTemplateTest {

    @Test
    public void readsVariablesWhoseRegexHoldsBracesAndSlashes() {
        String t = "issue/{key: [^/]+}/x/{id: [0-9]{3}}/{rest: .*}";
        assertEquals(List.of("key", "id", "rest"), PathTemplate.names(t));
        assertEquals("issue/{}/x/{}/{}", PathTemplate.normalize(t));
        assertEquals("issue/{key}/x/{id}/{rest}", PathTemplate.withoutRegex(t));
        assertEquals(List.of("issue", "{key: [^/]+}", "x", "{id: [0-9]{3}}", "{rest: .*}"), PathTemplate.segments(t));
        assertEquals(List.of("a", "b"), PathTemplate.segments("/a//b/"));
    }

    /** Jersey counts the braces of a variable's regular expression, and a backslash before one changes nothing. */
    @Test
    public void countsBracesTheWayJerseyDoesBackslashOrNot() {
        String t = "x/{a:\\{}}/y";
        assertEquals(List.of("a"), PathTemplate.names(t));
        assertEquals("\\{}", PathTemplate.parse("{a:\\{}}").get(0).regex());
        assertEquals("x/{a}/y", PathTemplate.withoutRegex(t));
        assertEquals(List.of("x", "{a:\\{}}", "y"), PathTemplate.segments(t));
        assertEquals(new org.glassfish.jersey.uri.UriTemplate(t).getTemplateVariables(), PathTemplate.names(t));
        // a brace that nothing closes is no variable to match, and what its key was is in OperationKeysTest
        assertEquals(List.of(), PathTemplate.names("a/{b"));
        assertEquals(List.of("a", "{b"), PathTemplate.segments("a/{b"));
    }

    private static Map<String, String> match(String template, String url) {
        CatalogQuery.SegmentMatch m = CatalogQuery.matchSegments(PathTemplate.segments(template), List.of(url.split("/")));
        return m == null ? null : m.params();
    }

    /**
     * A variable that takes slashes and is not last tries every split of the URL. Each try joined and decoded what the
     * variable would hold before it looked at the rest: 5.6 s for these segments. The value is built once, for the
     * split that matched.
     */
    @Test(timeout = 30_000)
    public void aSpanningVariableBeforeTheEndBuildsItsValueOnlyForTheSplitThatMatched() {
        List<String> template = PathTemplate.segments("repos/{slug}/browse/{path: .*}/raw");
        List<String> url = new ArrayList<>(List.of("repos", "x", "browse"));
        for (int i = 0; i < 32_000; i++) {
            url.add("a");
        }
        url.add("zzz");
        CatalogQuery.matchSegments(template, url.subList(0, 200));   // classes loaded before the clock starts
        long t = System.nanoTime();
        assertNull(CatalogQuery.matchSegments(template, url));
        long ms = (System.nanoTime() - t) / 1_000_000;
        assertTrue("took " + ms + " ms", ms < 1_000);

        CatalogQuery.SegmentMatch m = CatalogQuery.matchSegments(
                PathTemplate.segments("{a: .*}/x/{b}/{c: .+}/y/{a}"), List.of("p", "q", "x", "r", "s%20t", "u", "y", "z"));
        assertEquals(List.of("a", "b", "c"), new ArrayList<>(m.params().keySet()));   // in the template's order
        assertEquals(Map.of("a", "z", "b", "r", "c", "s t/u"), m.params());           // a later variable of the same name wins
    }

    /**
     * A segment of several variables is matched with one group per variable, and a segment that does not match tries
     * every way to split it: 5 s for these 400 characters and four variables, and sixteen times as long for twice as
     * many. The match stops after a budget of steps and counts as none.
     */
    @Test(timeout = 60_000)
    public void aSegmentOfSeveralVariablesGivesUpOnALongSegmentThatDoesNotMatch() {
        assertEquals(Map.of("a", "1", "b", "2", "c", "3", "d", "4"), match("{a}-{b}-{c}-{d}.json", "1-2-3-4.json"));
        long t = System.nanoTime();
        assertNull(match("{a}-{b}-{c}-{d}.json", "-".repeat(400)));
        long ms = (System.nanoTime() - t) / 1_000_000;
        assertTrue("took " + ms + " ms", ms < 1_000);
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
        // the first variable of a segment takes all it can, as in Jersey
        assertEquals(Map.of("a", "x-y", "b", "z"), match("{a}-{b}", "x-y-z"));
        assertEquals(Map.of("name", "a.b", "ext", "json"), match("file/{name}.{ext}", "file/a.b.json"));
    }
}
