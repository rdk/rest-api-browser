package com.atlassian.labs.restbrowser.log;

import org.junit.Test;

import java.time.ZoneOffset;
import java.time.OffsetDateTime;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class LogLinesTest {

    private static final String JIRA_THREAD = "http-nio-8080-exec-5 url: /jira/rest/api/2/issue/X-1; user: admin";

    private static long at(String iso) {
        return OffsetDateTime.parse(iso).toInstant().toEpochMilli();
    }

    private static long[] starts(int n) {
        long[] s = new long[n];
        for (int i = 0; i < n; i++) {
            s[i] = i * 100L;
        }
        return s;
    }

    @Test
    public void groupsAStackTraceWithItsEntryAndReadsLevelAndTime() {
        List<String> lines = List.of(
                "\tat a.leftover.from.Before(Before.java:1)",
                "2026-12-10 14:33:44,123+0100 " + JIRA_THREAD + " ERROR admin 873x1x1 abc /rest/api/2/issue/X-1 [c.a.j.Foo] Boom",
                "java.lang.IllegalStateException: boom",
                "\tat c.a.j.Foo.bar(Foo.java:12)",
                "2026-12-10 14:33:45,001+0100 http-nio-8080-exec-6 WARNING other");
        List<LogLines.Entry> entries = LogLines.group(lines, starts(lines.size()), ZoneOffset.UTC);
        assertEquals(3, entries.size());
        assertEquals(-1, entries.get(0).time());
        assertEquals("ERROR", entries.get(1).level());
        assertEquals(at("2026-12-10T14:33:44.123+01:00"), entries.get(1).time());
        assertEquals(100L, entries.get(1).offset());
        assertTrue(entries.get(1).text().endsWith("\tat c.a.j.Foo.bar(Foo.java:12)"));
        assertEquals("WARN", entries.get(2).level());
    }

    @Test
    public void readsConfluenceStyleLinesWithoutAZoneInTheGivenZone() {
        List<String> lines = List.of("2026-12-10 14:33:44,500 WARN [http-nio-8090-exec-7] [atlassian.confluence.Foo] bar -- url: /rest/x");
        LogLines.Entry e = LogLines.group(lines, starts(1), ZoneOffset.ofHours(2)).get(0);
        assertEquals(at("2026-12-10T14:33:44.500+02:00"), e.time());
        assertEquals("WARN", e.level());
    }

    @Test
    public void matchesByProductRequestIdOrByThreadWhileTheRequestRan() {
        long start = at("2026-12-10T14:33:44.000+01:00");
        long end = at("2026-12-10T14:33:46.000+01:00");
        LogLines.Criteria criteria = new LogLines.Criteria(JIRA_THREAD, "873x1x1", start, end);
        LogLines.Entry byId = new LogLines.Entry("INFO", end + 60_000, "2026 x other-thread INFO admin 873x1x1 late async line", 0);
        LogLines.Entry byThread = new LogLines.Entry("WARN", start + 500, "2026 x " + JIRA_THREAD + " WARN y", 0);
        LogLines.Entry byBaseName = new LogLines.Entry("WARN", start + 500, "2026 x WARN [http-nio-8080-exec-5] y", 0);
        LogLines.Entry otherThreadSamePrefix = new LogLines.Entry("WARN", start + 500, "2026 x http-nio-8080-exec-51 WARN y", 0);
        LogLines.Entry afterTheRequest = new LogLines.Entry("WARN", end + 5_000, "2026 x " + JIRA_THREAD + " WARN y", 0);
        LogLines.Entry idInAStackTraceOnly = new LogLines.Entry("WARN", end + 60_000, "2026 x t WARN y\n873x1x1", 0);
        assertTrue(LogLines.matches(byId, criteria, end));
        assertTrue(LogLines.matches(byThread, criteria, end));
        assertTrue(LogLines.matches(byBaseName, criteria, end));
        assertFalse(LogLines.matches(otherThreadSamePrefix, criteria, end));
        assertFalse(LogLines.matches(afterTheRequest, criteria, end));
        assertFalse(LogLines.matches(idInAStackTraceOnly, criteria, end));
        // while the request runs, its window ends now
        LogLines.Criteria running = new LogLines.Criteria(JIRA_THREAD, null, start, 0);
        assertTrue(LogLines.matches(afterTheRequest, running, end + 6_000));
    }

    @Test
    public void hidesWhatLooksLikeCredentials() {
        String redacted = LogLines.redact("Authorization: Bearer abcdefghijkl; password=hunter2 \"apiToken\": \"xyz123\" "
                + "Cookie: JSESSIONID=abc; seraph=1\nnext line jsessionid=ABCDEF bearer 0123456789abcdef");
        assertFalse(redacted, redacted.contains("abcdefghijkl"));
        assertFalse(redacted, redacted.contains("hunter2"));
        assertFalse(redacted, redacted.contains("xyz123"));
        assertFalse(redacted, redacted.contains("JSESSIONID=abc"));
        assertFalse(redacted, redacted.contains("ABCDEF"));
        assertFalse(redacted, redacted.contains("0123456789abcdef"));
        assertTrue(redacted, redacted.contains("password=(hidden)"));
        assertTrue(redacted, redacted.contains("next line"));
        assertEquals("url: /rest/api/2/issue/X-1; user: admin", LogLines.redact("url: /rest/api/2/issue/X-1; user: admin"));
    }

    @Test
    public void hidesQuotedValuesWholeAndXmlElements() {
        assertEquals("login failed for user=x password=(hidden) next",
                LogLines.redact("login failed for user=x password='S3cret!' next"));
        assertEquals("{\"password\": (hidden), \"user\": \"bob\"}",
                LogLines.redact("{\"password\": \"two words\", \"user\": \"bob\"}"));
        assertEquals("<user><name>bob</name><password>(hidden)</password><apiToken kind=\"pat\">(hidden)</apiToken></user>",
                LogLines.redact("<user><name>bob</name><password>p w</password><apiToken kind=\"pat\">abc</apiToken></user>"));
        assertEquals("Authorization=(hidden) rest", LogLines.redact("Authorization=\"Bearer a b\" rest"));
        assertEquals("tokenizer=standard", LogLines.redact("tokenizer=standard"));
    }

    @Test
    public void matchesTheThreadsBaseNameOnlyWhileTheRequestRan() {
        long start = at("2026-12-10T14:33:44.000+01:00");
        long end = at("2026-12-10T14:33:45.000+01:00");
        LogLines.Criteria criteria = new LogLines.Criteria(JIRA_THREAD, null, start, end);
        // the pooled thread served another request just before: its lines name only the base name
        LogLines.Entry before = new LogLines.Entry("ERROR", start - 300, "2026 x ERROR [http-nio-8080-exec-5] other request", 0);
        LogLines.Entry after = new LogLines.Entry("ERROR", end + 300, "2026 x ERROR [http-nio-8080-exec-5] next request", 0);
        LogLines.Entry during = new LogLines.Entry("ERROR", start + 300, "2026 x ERROR [http-nio-8080-exec-5] ours", 0);
        LogLines.Entry fullNameJustBefore = new LogLines.Entry("WARN", start - 300, "2026 x " + JIRA_THREAD + " WARN product filter", 0);
        assertFalse(LogLines.matches(before, criteria, end));
        assertFalse(LogLines.matches(after, criteria, end));
        assertTrue(LogLines.matches(during, criteria, end));
        assertTrue(LogLines.matches(fullNameJustBefore, criteria, end));
    }
}
