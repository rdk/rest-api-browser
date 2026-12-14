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
        String emoji = "\uD83D\uDE00".repeat(300);   // no newline: cut anywhere
        String cut = AgentMarkdown.truncateToChars(emoji, 300);
        String kept = cut.substring(0, cut.indexOf("\n\n…"));
        assertFalse(Character.isHighSurrogate(kept.charAt(kept.length() - 1)));

        String md = "# Source\n\n```java\n" + "int x = 1;\n".repeat(100) + "```\n";
        String capped = AgentMarkdown.truncateToChars(md, 400);
        assertTrue(capped.length() <= 400);
        assertEquals(0, (capped.split("\n```", -1).length - 1 + (capped.startsWith("```") ? 1 : 0)) % 2);
        assertTrue(capped.contains("\n```\n\n… [truncated"));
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
