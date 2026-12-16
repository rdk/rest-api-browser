package com.atlassian.labs.restbrowser.log;

import org.junit.Test;

import java.time.ZoneOffset;
import java.time.OffsetDateTime;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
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
    public void hidesTheWholeAuthorizationValueWhateverItsScheme() {
        assertEquals("Authorization: (hidden)", LogLines.redact("Authorization: NTLM TlRMTVNTUAABAAAA"));
        assertEquals("authorization: (hidden)", LogLines.redact("authorization: token ghp_abcdefghijk"));
        assertEquals("Headers: {Authorization=(hidden), X=1}",
                LogLines.redact("Headers: {Authorization=[Basic dXNlcjpwYXNzd29yZA==], X=1}"));
        assertEquals("authorization: (hidden)", LogLines.redact("authorization: [Bearer abcdefghijklmnop]"));
        assertEquals("Authorization: (hidden); next=1",
                LogLines.redact("Authorization: Digest username=\"a\", response=\"6629fae49393a053\"; next=1"));
    }

    @Test
    public void hidesUrlPasswordsPemKeysAndPass() {
        assertEquals("GET https://admin:(hidden)@host/x", LogLines.redact("GET https://admin:S3cretPw@host/x"));
        assertEquals("see https://host:8080/x@y", LogLines.redact("see https://host:8080/x@y"));
        String pem = LogLines.redact("key -----BEGIN RSA PRIVATE KEY-----\nMIIEvQ abc\n-----END RSA PRIVATE KEY----- done");
        assertFalse(pem, pem.contains("MIIEvQ"));
        assertTrue(pem, pem.endsWith("-----END RSA PRIVATE KEY----- done"));
        String cut = LogLines.redact("private_key=-----BEGIN PRIVATE KEY----- MIIEvQ abc");
        assertFalse(cut, cut.contains("MIIEvQ"));
        assertEquals("user=x pass=(hidden) ok", LogLines.redact("user=x pass=hunter2 ok"));
        assertEquals("compass=north", LogLines.redact("compass=north"));
    }

    @Test
    public void hidesASecretWhateverTheLengthOfItsNameAndAnAuthorizationValueOnTheNextLine() {
        assertEquals("SPRING_DATASOURCE_HIKARI_DATA_SOURCE_PROPERTIES_CONNECTION_PASSWORD=(hidden)",
                LogLines.redact("SPRING_DATASOURCE_HIKARI_DATA_SOURCE_PROPERTIES_CONNECTION_PASSWORD=hunter2"));
        assertEquals("someVeryLongConfigurationPropertyNameForTheExternalServicePassword=(hidden)",
                LogLines.redact("someVeryLongConfigurationPropertyNameForTheExternalServicePassword=hunter2"));
        assertEquals("Authorization: (hidden)",
                LogLines.redact("Authorization: Bearer\n\teyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhIn0.c2ln"));
        assertEquals("Authorization: (hidden)", LogLines.redact("Authorization: Basic \r\n dXNlcjpwYXNzd29yZA=="));
    }

    @Test
    public void hidesUrlPasswordsWithNoUserOrWithAnAtSignPgpKeysEscapedJsonAndJsonCookies() {
        assertEquals("redis://:(hidden)@cache.example:6379/0", LogLines.redact("redis://:S3cretPw@cache.example:6379/0"));
        assertEquals("jdbc:postgresql://jira:(hidden)@db.example/jira",
                LogLines.redact("jdbc:postgresql://jira:p@ss@db.example/jira"));
        assertEquals("ssh://git@bitbucket.example:7999/proj/repo.git",
                LogLines.redact("ssh://git@bitbucket.example:7999/proj/repo.git"));
        assertEquals("ftp://files.example:21/pub/readme@v2 http://h:80?to=a@b",
                LogLines.redact("ftp://files.example:21/pub/readme@v2 http://h:80?to=a@b"));
        String pgp = LogLines.redact("-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF abc\n-----END PGP PRIVATE KEY BLOCK----- done");
        assertFalse(pgp, pgp.contains("lQOYBF"));
        assertTrue(pgp, pgp.endsWith("-----END PGP PRIVATE KEY BLOCK----- done"));
        assertEquals("{\\\"Authorization\\\":(hidden)}",
                LogLines.redact("{\\\"Authorization\\\":\\\"Basic dXNlcjpwYXNzd29yZA==\\\"}"));
        assertEquals("{\\\"password\\\":(hidden),\\\"user\\\":\\\"bob\\\"}",
                LogLines.redact("{\\\"password\\\":\\\"two words\\\",\\\"user\\\":\\\"bob\\\"}"));
        assertEquals("headers={\"cookie\":(hidden)",
                LogLines.redact("headers={\"cookie\":\"crowd.token_key=AbCdEf123456; other=1\"}"));
        assertEquals("authorization -> (hidden)", LogLines.redact("authorization -> Basic dXNlcjpwYXNzd29yZA=="));
    }

    @Test
    public void leavesAPassThatIsNoPasswordAndTheOtherHeadersOfAJavaMap() {
        assertEquals("Tests pass: 12, fail: 0", LogLines.redact("Tests pass: 12, fail: 0"));
        assertEquals("first pass: 120 ms, second pass: 80 ms", LogLines.redact("first pass: 120 ms, second pass: 80 ms"));
        assertEquals("{Authorization=(hidden), Accept=*/*, Host=jira.example}",
                LogLines.redact("{Authorization=Bearer abcdefgh12345678, Accept=*/*, Host=jira.example}"));
        assertEquals("{Authorization=(hidden), Accept=*/*}",
                LogLines.redact("{Authorization=Basic dXNlcjpwYXNzd29yZA==, Accept=*/*}"));
        // parameters after the scheme are no single token: hidden to the end, as a header line is
        assertEquals("{Authorization=(hidden)}",
                LogLines.redact("{Authorization=Digest username=\"a\", response=\"6629fae49393a053\", Accept=*/*}"));
        assertEquals("Request headers: Authorization: (hidden)",
                LogLines.redact("Request headers: Authorization: Bearer abcdefgh12345678, Accept: application/json"));
    }

    /**
     * The longest text redact() is given is one entry, MAX_ENTRY_CHARS: the quadratic rule took 55 s for such a run of
     * dots, this one about 0.1 s. A longer input would only measure the machine (400,000 characters took 1.2 s on a
     * desktop and more on a CI runner).
     */
    @Test(timeout = 5_000)
    public void redactsLongRunsOfDotsAndDashesInLinearTime() {
        String dots = "a.".repeat(LogLines.MAX_ENTRY_CHARS / 2);
        String dashes = "x-".repeat(LogLines.MAX_ENTRY_CHARS / 2) + "token=abc";
        long t = System.nanoTime();
        assertEquals(dots, LogLines.redact(dots));
        assertTrue(LogLines.redact(dashes).endsWith("token=(hidden)"));
        assertTrue("took " + (System.nanoTime() - t) / 1_000_000 + " ms", System.nanoTime() - t < 2_000_000_000L);
    }

    /**
     * An XML start tag's attributes were read up to the next {@code >} wherever it was: a run of unclosed tags with
     * secret names made each of them read to the end of the text, 1.3 s for one entry where this takes 10 ms.
     */
    @Test(timeout = 5_000)
    public void redactsARunOfUnclosedXmlTagsInLinearTime() {
        String tags = "<token ".repeat(LogLines.MAX_ENTRY_CHARS / 7);
        LogLines.redact(tags.substring(0, 4_000));   // the patterns are compiled and warm
        long t = System.nanoTime();
        assertEquals(tags, LogLines.redact(tags));
        long ms = (System.nanoTime() - t) / 1_000_000;
        assertTrue("took " + ms + " ms", ms < 400);
        assertEquals("<token <token>(hidden)</token>", LogLines.redact("<token <token>abc</token>"));
    }

    @Test
    public void leavesOutEveryLineAfterTheFirstOneThatDidNotFit() {
        String head = "2026-12-10 14:33:44,123 ERROR [main] failed";
        String first = "\tat first.Frame(A.java:1) " + "x".repeat(LogLines.MAX_ENTRY_CHARS - 200);
        List<String> lines = List.of(head, first, "\tat second.Frame(B.java:2) " + "y".repeat(400),
                "\tat third.Frame(C.java:3)", "Caused by: java.lang.IllegalStateException: the real cause");
        List<LogLines.Entry> entries = LogLines.group(lines, starts(5), ZoneOffset.UTC);
        assertEquals(1, entries.size());
        assertEquals(head + "\n" + first + "\n… (3 more lines not shown)", entries.get(0).text());
    }

    @Test
    public void capsAnEntrysFirstLineAndSaysWhatItLeftOut() {
        String head = "2026-12-10 14:33:44,123 INFO [main] " + "x".repeat(LogLines.MAX_ENTRY_CHARS);
        List<String> lines = List.of(head, "\tat a.b(C.java:1)", "\tat a.b(C.java:2)");
        List<LogLines.Entry> entries = LogLines.group(lines, new long[] {0, 1, 2}, ZoneOffset.UTC);
        assertEquals(1, entries.size());
        String text = entries.get(0).text();
        assertTrue(text, text.length() < LogLines.MAX_ENTRY_CHARS + 200);
        assertTrue(text, text.contains("more characters not shown"));
        assertTrue(text, text.endsWith("… (2 more lines not shown)"));
    }

    @Test
    public void matchesConfluenceLinesByTheIdInTheThreadsNameAndSkipsOtherUrlsOnTheSameThread() {
        long start = at("2026-12-10T14:33:44.000+01:00");
        long end = at("2026-12-10T14:33:45.000+01:00");
        String thread = "http-nio-8090-exec-7 url: /confluence/rest/api/space; user: admin";
        LogLines.Criteria c = new LogLines.Criteria(thread, null, "rab:0123456789abcdef", "/confluence/rest/api/space", start, end);
        // Confluence's pattern: date level [thread] [category] method message
        LogLines.Entry tagged = new LogLines.Entry("ERROR", start + 400,
                "2026-12-10 14:33:44,400 ERROR [" + thread + " rab:0123456789abcdef] [c.a.c.Foo] bar boom", 0);
        LogLines.Entry otherTag = new LogLines.Entry("ERROR", start + 400,
                "2026-12-10 14:33:44,400 ERROR [http-nio-8090-exec-7 rab:fedcba9876543210] [c.a.c.Foo] bar boom", 0);
        LogLines.Entry otherUrl = new LogLines.Entry("ERROR", start + 400,
                "2026-12-10 14:33:44,400 ERROR [http-nio-8090-exec-7 url: /confluence/rest/api/content; user: bob] [c.a.c.Foo] x", 0);
        LogLines.Entry sameUrl = new LogLines.Entry("WARN", start + 400,
                "2026-12-10 14:33:44,400 WARN [http-nio-8090-exec-7 url: /confluence/rest/api/space?limit=5; user: admin] [c.a.c.Foo] x", 0);
        assertTrue(LogLines.matches(tagged, c, end));
        // the same tag long after the request (a thread whose name was left so) is not the request's
        LogLines.Entry lateTag = new LogLines.Entry("ERROR", end + 60_000,
                "2026-12-10 14:34:45,000 ERROR [" + thread + " rab:0123456789abcdef] [c.a.c.Foo] later", 0);
        assertFalse(LogLines.matches(lateTag, c, end));
        assertFalse(LogLines.matches(otherTag, c, end));
        assertFalse(LogLines.matches(otherUrl, c, end));
        assertTrue(LogLines.matches(sameUrl, c, end));
        // a URL in the message is not the thread's: only a path counts
        LogLines.Entry urlInMessage = new LogLines.Entry("WARN", start + 400,
                "2026-12-10 14:33:44,400 WARN [http-nio-8090-exec-7] [c.a.c.Foo] fetching url: https://example.com/x failed", 0);
        assertTrue(LogLines.matches(urlInMessage, c, end));
    }

    @Test
    public void leavesOutLinesThatAnotherTaggedRequestOnTheSameThreadWrote() {
        long start = at("2026-12-10T14:33:44.000+01:00");
        long end = at("2026-12-10T14:33:45.000+01:00");
        // Jira named the thread for the URL; the same URL sent again runs on the same pooled thread just after
        String thread = "http-nio-8080-exec-5 url: /rest/x; user: admin";
        LogLines.Criteria first = new LogLines.Criteria(thread, null, "rab:aaaaaaaa11", "/rest/x", start, end);
        LogLines.Entry second = new LogLines.Entry("WARN", end + 500,
                "2026-12-10 14:33:45,500+0100 " + thread + " rab:bbbbbbbb22 WARN admin [c.a.j.Foo] the second request", 0);
        LogLines.Entry own = new LogLines.Entry("WARN", end - 100,
                "2026-12-10 14:33:44,900+0100 " + thread + " rab:aaaaaaaa11 WARN admin [c.a.j.Foo] the first request", 0);
        assertFalse(LogLines.matches(second, first, end));
        assertTrue(LogLines.matches(own, first, end));
        // a tag the thread kept from an earlier request, followed by the later request's own tag: the later one wrote it
        LogLines.Entry kept = new LogLines.Entry("WARN", end - 100,
                "2026-12-10 14:33:44,900+0100 http-nio-8080-exec-5 rab:aaaaaaaa11 rab:bbbbbbbb22 WARN admin [c.a.j.Foo] x", 0);
        assertFalse(LogLines.matches(kept, first, end));
        assertTrue(LogLines.matches(kept, new LogLines.Criteria("http-nio-8080-exec-5", null, "rab:bbbbbbbb22", "/rest/x",
                start, end), end));
    }

    @Test
    public void readsTagsAndUrlsOnlyFromTheThreadsNameNotFromTheMessage() {
        long start = at("2026-12-10T14:33:44.000+01:00");
        long end = at("2026-12-10T14:33:45.000+01:00");
        // the thread could not be renamed: only its base name, while the request ran
        LogLines.Criteria c = new LogLines.Criteria("http-nio-8090-exec-3", null, null, "/rest/api/content", start, end);
        LogLines.Entry urlInMessage = new LogLines.Entry("WARN", start + 300,
                "2026-12-10 14:33:44,300 WARN [http-nio-8090-exec-3] [c.a.c.Foo] fetching url: /plugins/servlet/x failed", 0);
        LogLines.Entry tagInMessage = new LogLines.Entry("WARN", start + 300,
                "2026-12-10 14:33:44,300 WARN [http-nio-8090-exec-3] [c.a.c.Foo] value rab:cccccccc33 seen", 0);
        LogLines.Entry otherUrl = new LogLines.Entry("WARN", start + 300,
                "2026-12-10 14:33:44,300 WARN [http-nio-8090-exec-3 url: /plugins/servlet/x; user: bob] [c.a.c.Foo] x", 0);
        assertTrue(LogLines.matches(urlInMessage, c, end));
        assertTrue(LogLines.matches(tagInMessage, c, end));
        assertFalse(LogLines.matches(otherUrl, c, end));
        // Jira's layout: the thread's name runs up to the level
        assertEquals("http-nio-8080-exec-5 url: /rest/x; user: admin ", LogLines.threadField(
                "2026-12-10 14:33:44,300+0100 http-nio-8080-exec-5 url: /rest/x; user: admin WARN admin [c.a.j.Foo] url: /y",
                "http-nio-8080-exec-5"));
        assertEquals("http-nio-8090-exec-3 url: /a; user: b", LogLines.threadField(
                "2026-12-10 14:33:44,300 WARN [http-nio-8090-exec-3 url: /a; user: b] [c.a.c.Foo] x", "http-nio-8090-exec-3"));
        assertNull(LogLines.threadField("2026-12-10 14:33:44,300 WARN [main] x", "http-nio-8090-exec-3"));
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
