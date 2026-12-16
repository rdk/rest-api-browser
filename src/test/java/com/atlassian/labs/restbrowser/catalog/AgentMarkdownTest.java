package com.atlassian.labs.restbrowser.catalog;

import org.junit.Test;

import static org.junit.Assert.*;

public class AgentMarkdownTest {

    @Test
    public void truncateToCharsRespectsNullLimitsBoundariesAndNewlines() {
        String sample = "Line one\nLine two\nLine three\n" + "x".repeat(400);

        assertNull(AgentMarkdown.truncateToChars(null, 300));
        assertSame(sample, AgentMarkdown.truncateToChars(sample, null));
        assertSame(sample, AgentMarkdown.truncateToChars(sample, 0));
        assertSame(sample, AgentMarkdown.truncateToChars(sample, -10));

        // Short strings stay untouched
        assertEquals("short", AgentMarkdown.truncateToChars("short", 200));

        // Values below minimum budget clamp safely to 200
        String belowMin = "a\n".repeat(150);
        String cappedMin = AgentMarkdown.truncateToChars(belowMin, 50);
        assertTrue(cappedMin.length() <= 200);
        assertTrue(cappedMin.contains("truncated to 200 chars"));

        // Preserves clean newline boundary when near budget
        String multi = "row-001\n".repeat(40); // 320 chars
        String cut = AgentMarkdown.truncateToChars(multi, 240);
        assertTrue(cut.length() <= 240);
        assertTrue(cut.contains("\n\n… [truncated to 240 chars"));
        String prefix = cut.substring(0, cut.indexOf("\n\n…"));
        assertTrue(prefix.endsWith("row-001"));
    }

    @Test
    public void truncateToCharsNeverSplitsACharacterAndClosesAnOpenCodeBlock() {
        // no newline: cut anywhere. One character before the pairs and every limit of a run, so that the cut falls
        // on both halves of a pair (pairs alone sit at even offsets, where an even cut never splits one)
        for (String text : new String[]{"\uD83D\uDE00".repeat(300), "a" + "\uD83D\uDE00".repeat(300)}) {
            for (int limit = 200; limit <= 208; limit++) {
                String cut = AgentMarkdown.truncateToChars(text, limit);
                String kept = cut.substring(0, cut.indexOf("\n\n…"));
                assertFalse("limit " + limit, Character.isHighSurrogate(kept.charAt(kept.length() - 1)));
                assertTrue("limit " + limit, cut.length() <= limit);
            }
        }

        String md = "# Source\n\n```java\n" + "int x = 1;\n".repeat(100) + "```\n";
        String capped = AgentMarkdown.truncateToChars(md, 400);
        assertTrue(capped.length() <= 400);
        assertEquals(0, (capped.split("\n```", -1).length - 1 + (capped.startsWith("```") ? 1 : 0)) % 2);
        assertTrue(capped.contains("\n```\n\n… [truncated"));
    }

    /**
     * A block whose code holds three backticks is opened with four (appendCodeBlock), and three do not close it: the
     * note about the cut stayed inside the block. Nor does a line of the code that starts with three backticks and
     * goes on close the block it is in.
     */
    @Test
    public void truncateToCharsClosesACodeBlockWithTheFenceThatOpenedIt() {
        StringBuilder md = new StringBuilder("# Source\n\n");
        AgentMarkdown.appendCodeBlock(md, "java", "String s = \"\"\"\n```json\n{}\n```\n\"\"\";\n" + "int x = 1;\n".repeat(100));
        assertTrue(md.toString(), md.toString().startsWith("# Source\n\n````java\n"));
        for (int limit = 300; limit <= 304; limit++) {
            String capped = AgentMarkdown.truncateToChars(md.toString(), limit);
            assertTrue("limit " + limit + ": " + capped, capped.contains("int x = 1;\n````\n\n… [truncated"));
            assertTrue("limit " + limit, capped.length() <= limit);
        }

        String inner = "```java\nString s = \"\"\"\n```json\n{\"a\":1}\n" + "more();\n".repeat(60) + "\"\"\";\n```\n";
        assertTrue(AgentMarkdown.truncateToChars(inner, 300).contains("more();\n```\n\n… [truncated"));

        // a block that was closed before the cut needs nothing
        String closed = "````md\n```java\ncode\n```\n````\n" + "text line\n".repeat(60);
        assertTrue(AgentMarkdown.truncateToChars(closed, 300).contains("text line\n\n… [truncated"));

        // a long fence that closes just after the cut is still the one to close with, within the limit
        String five = "`````\n" + "y".repeat(193) + "\n`````\n" + "z".repeat(400);
        for (int limit = 290; limit <= 300; limit++) {
            String capped = AgentMarkdown.truncateToChars(five, limit);
            assertTrue("limit " + limit + ": " + capped, capped.contains("\n`````\n\n… [truncated"));
            assertTrue("limit " + limit + ": " + capped.length(), capped.length() <= limit);
        }
    }

    /** Following the hint to the last lines and past them gave "76-75 / 75 (use startLine=76)" for ever. */
    @Test
    public void theHintToContinueIsOnlyThereWhileLinesAreLeft() {
        String more = AgentMarkdown.renderSource("demo.Hello", "class", null, "CFR", 1, 40, 75, true, "x", true, false);
        assertTrue(more, more.contains("**Lines**: 1-40 / 75 _(sliced; use `startLine=41` to continue)_"));
        String last = AgentMarkdown.renderSource("demo.Hello", "class", null, "CFR", 41, 75, 75, true, "x", true, false);
        assertTrue(last, last.contains("**Lines**: 41-75 / 75 _(sliced; no lines after these)_"));
        assertFalse(last, last.contains("startLine="));
        String past = AgentMarkdown.renderSource("demo.Hello", "class", null, "CFR", 76, 75, 75, true, "", true, false);
        assertFalse(past, past.contains("startLine="));
    }

    /** The Markdown of a failed decompile names the other decompiler and the warnings, as its JSON does. */
    @Test
    public void anErrorInMarkdownKeepsTheDecompilerFallbackAndTheWarnings() {
        String md = AgentMarkdown.renderSourceJson("{\"error\":\"decompile-empty\","
                + "\"hint\":\"The class was read, but the decompiler produced no source. Try decompiler=cfr.\","
                + "\"warnings\":[\"Vineflower: could not decompile run()\",\"Vineflower: 2 methods left out\"],"
                + "\"decompilerFallback\":\"cfr\"}");
        assertTrue(md, md.startsWith("**Error**: `decompile-empty`\n\n**Hint**: The class was read"));
        assertTrue(md, md.contains("\n\n**Decompiler fallback**: `cfr`"));
        assertTrue(md, md.contains("\n\n**Warnings**:\n- Vineflower: could not decompile run()\n- Vineflower: 2 methods left out\n"));

        // an error without them reads as before
        assertEquals("**Error**: `method-not-found`\n\n**Hint**: Pick one.\n\n**Suggestions**:\n- `run`\n",
                AgentMarkdown.renderErrorJson("{\"error\":\"method-not-found\",\"hint\":\"Pick one.\",\"suggestions\":[\"run\"]}"));
        assertEquals("**Error**: `decompile-busy`\n\n**Hint**: Try again shortly.",
                AgentMarkdown.renderErrorJson("{\"error\":\"decompile-busy\",\"hint\":\"Try again shortly.\"}"));
    }

    @Test
    public void rendersSourceAndClassMarkdownFromJson() {
        String srcJson = "{\"format\":1,\"class\":\"demo.Hello\",\"scope\":\"method\",\"method\":\"run\","
                + "\"decompiler\":\"Vineflower\",\"startLine\":10,\"endLine\":12,\"totalLines\":40,"
                + "\"truncated\":true,\"lineNumbers\":true,\"source\":\"10 | return true;\"}";
        String md = AgentMarkdown.renderSourceJson(srcJson);
        assertTrue(md.contains("# demo.Hello"));
        assertTrue(md.contains("`run`"));
        assertTrue(md.contains("Lines**: 10-12 / 40"));
        assertTrue(md.contains("startLine=13"));
        assertTrue(md.contains("10 | return true;"));

        String errMd = AgentMarkdown.renderClassJson("{\"error\":\"class-not-found\",\"hint\":\"Try search.\"}");
        assertTrue(errMd.contains("class-not-found"));
    }

    @Test
    public void rendersEnvironmentPluginsAndFiltersMarkdown() {
        String envJson = "{\"product\":{\"name\":\"Jira\",\"version\":\"11.3.13\",\"build\":\"110\"},"
                + "\"baseUrl\":\"https://example.test/jira\",\"host\":\"node1\",\"pid\":42,"
                + "\"vm\":{\"name\":\"OpenJDK\",\"version\":\"21\",\"vendor\":\"Eclipse\",\"specVersion\":\"21\"},"
                + "\"os\":{\"name\":\"Linux\",\"arch\":\"amd64\",\"cpus\":8},"
                + "\"heap\":{\"used\":104857600,\"committed\":209715200,\"max\":419430400},"
                + "\"cluster\":{\"clustered\":true,\"nodeCount\":1,\"nodes\":[{\"id\":\"n1\",\"name\":\"Node 1\",\"address\":\"10.0.0.1\",\"state\":\"ACTIVE\",\"local\":true}]},"
                + "\"paths\":{\"home\":\"/var/jira\"},\"runtime\":{\"pluginsEnabled\":10,\"pluginsTotal\":12,\"bundlesActive\":11,\"bundlesTotal\":12},"
                + "\"companions\":{\"liveScalpel\":{\"enabled\":true,\"version\":\"0.5.0\"}}}";
        String envMd = AgentMarkdown.renderEnvironmentJson(envJson);
        assertTrue(envMd.contains("# Environment: Jira 11.3.13"));
        assertTrue(envMd.contains("Live Scalpel**: enabled (`0.5.0`)"));
        assertTrue(envMd.contains("100 MiB used"));

        String brief = AgentMarkdown.renderEnvironmentBrief(envJson.replace("\"pid\":42,", "\"pid\":42,\"uptimeMs\":93780000,"));
        assertTrue(brief, brief.startsWith("ENV Jira 11.3.13 (build 110) | up 1d 2h\n"));
        assertTrue(brief, brief.contains("jvm: Eclipse 21 | os: Linux amd64 (8 cpus) | heap: 100/400 MiB (25%)\n"));
        assertTrue(brief, brief.contains("cluster: clustered, 1 node(s): n1* ACTIVE\n"));
        assertTrue(brief, brief.contains("plugins 10/12 enabled | bundles 11/12 active | live-scalpel: 0.5.0\n"));
        assertTrue(brief, brief.endsWith("baseUrl: https://example.test/jira\n"));
        assertTrue(brief, brief.contains("paths: home /var/jira\n"));
        assertFalse("brief is plain text", brief.contains("#") || brief.contains("**"));
        assertTrue("brief is shorter than markdown", brief.length() < envMd.length());
        assertTrue(AgentMarkdown.renderEnvironmentBrief("{\"error\":\"system-admin-only\"}").contains("system-admin-only"));
        assertEquals("5m", AgentMarkdown.compactDuration(5 * 60_000L));
        assertEquals("3h 7m", AgentMarkdown.compactDuration((3 * 60 + 7) * 60_000L));

        String pluginsMd = AgentMarkdown.renderPluginsJson(
                "{\"totalPlugins\":2,\"enabledCount\":1,\"userInstalledCount\":1,\"totalMatches\":1,\"limit\":10,\"truncated\":false,"
                        + "\"plugins\":[{\"key\":\"com.acme.app\",\"name\":\"Acme\",\"version\":\"1.0\",\"origin\":\"user\",\"state\":\"ENABLED\",\"enabledModuleCount\":2,\"moduleCount\":3,\"bundleId\":99}]}");
        assertTrue(pluginsMd.contains("com.acme.app"));
        assertTrue(pluginsMd.contains("#99"));

        String filtersMd = AgentMarkdown.renderFiltersJson(
                "{\"url\":\"/rest/api/2/issue\",\"count\":1,\"totalFilters\":4,\"filters\":[{\"location\":\"after-encoding\",\"weight\":10,\"plugin\":{\"key\":\"com.acme.app\"},\"className\":\"com.acme.Filter\",\"paths\":[\"/*\",\"/rest/*\"]}]}");
        assertTrue(filtersMd.contains("for `/rest/api/2/issue`"));
        assertTrue(filtersMd.contains("com.acme.Filter"));
    }

    @Test
    public void otherCopiesSayWhenTheLookRanOutOfTime() {
        java.util.Map<String, Object> m = com.atlassian.labs.restbrowser.json.JsonParser.parseObject(
                "{\"loadedFrom\":{\"servedBy\":\"host\",\"alsoCarriedBy\":{\"count\":2,\"truncated\":true,"
                        + "\"bundles\":[{\"id\":7,\"symbolicName\":\"a\"}]}}}");
        String md = AgentMarkdown.loadedFromLines(m);
        assertTrue(md, md.contains("2 bundles carry their own (#7 `a`, …) (more may exist"));
    }
}
