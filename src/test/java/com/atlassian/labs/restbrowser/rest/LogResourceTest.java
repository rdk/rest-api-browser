package com.atlassian.labs.restbrowser.rest;

import com.atlassian.annotations.security.SystemAdminOnly;
import com.atlassian.labs.restbrowser.json.JsonParser;
import com.atlassian.labs.restbrowser.log.LogTail;
import com.atlassian.labs.restbrowser.log.RequestLogRegistry;
import com.atlassian.sal.api.user.UserKey;
import com.atlassian.sal.api.user.UserManager;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Response;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class LogResourceTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static final String ID = "0123456789abcdef0123456789abcdef";
    private static final String THREAD = "http-nio-8080-exec-5 url: /jira/rest/api/2/myself; user: admin";
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss,SSSZ").withZone(ZoneId.systemDefault());

    private final UserManager users = mock(UserManager.class);
    private final HttpServletRequest request = mock(HttpServletRequest.class);
    private long now = Instant.parse("2026-12-10T13:00:00Z").toEpochMilli();
    private final RequestLogRegistry registry = new RequestLogRegistry(() -> now);
    private LogResource resource;
    private java.nio.file.Path log;

    private static String line(long millis, String thread, String level, String text) {
        return STAMP.format(Instant.ofEpochMilli(millis)) + " " + thread + " " + level + " admin 1x2x3 - [c.a.Foo] " + text + "\n";
    }

    @Before
    public void setUp() throws Exception {
        UserKey admin = new UserKey("admin");
        when(users.getRemoteUserKey(request)).thenReturn(admin);
        when(users.isSystemAdmin(admin)).thenReturn(true);
        resource = new LogResource(users, registry, () -> "node-1");
        log = tmp.newFile("atlassian-jira.log").toPath();
        Files.writeString(log, line(now - 60_000, THREAD, "ERROR", "before the request"), StandardCharsets.UTF_8);
    }

    private Map<String, Object> get(Long after) {
        Response r = resource.get(ID, after, request);
        assertEquals(200, r.getStatus());
        assertEquals("private, no-store", r.getHeaderString("Cache-Control"));
        return JsonParser.parseObject((String) r.getEntity());
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> entries(Map<String, Object> body) {
        return (List<Map<String, Object>>) body.get("entries");
    }

    @Test
    public void isForSystemAdministratorsOnlyAndChecksTheId() {
        assertEquals("/log", LogResource.class.getAnnotation(Path.class).value());
        assertTrue(LogResource.class.isAnnotationPresent(SystemAdminOnly.class));
        HttpServletRequest other = mock(HttpServletRequest.class);
        assertEquals(401, resource.get(ID, null, other).getStatus());
        UserKey dev = new UserKey("dev");
        when(users.getRemoteUserKey(other)).thenReturn(dev);
        assertEquals(403, resource.get(ID, null, other).getStatus());
        assertEquals(400, resource.get("../../etc", null, request).getStatus());
    }

    @Test
    public void saysWhenThisNodeDidNotSeeTheRequest() {
        Map<String, Object> body = get(null);
        assertEquals(false, body.get("known"));
        assertEquals(true, body.get("done"));
        assertEquals("node-1", body.get("node"));
        assertTrue(((String) body.get("note")).contains("another node"));
    }

    @Test
    public void returnsTheRequestsOwnLinesFromWhereTheLogEndedWhenItStartedWithCredentialsHidden() throws Exception {
        long startOffset = Files.size(log);
        RequestLogRegistry.Tagged t = registry.start(ID, THREAD, "/jira/rest/api/2/myself", log.toString(), startOffset);
        long start = now;
        Files.writeString(log, line(start + 10, THREAD, "WARN", "token=abc123 slow")
                + "java.lang.RuntimeException: x\n\tat c.a.Foo(Foo.java:1)\n"
                + line(start + 20, "http-nio-8080-exec-9", "ERROR", "someone else")
                + line(start + 30, THREAD, "INFO", "still running"), StandardOpenOption.APPEND);

        // while it runs, the last entry is held back (it may still grow)
        Map<String, Object> first = get(null);
        assertEquals(true, first.get("known"));
        assertEquals(true, first.get("running"));
        assertEquals(false, first.get("done"));
        assertEquals("atlassian-jira.log", first.get("file"));
        List<Map<String, Object>> e1 = entries(first);
        assertEquals(1, e1.size());
        assertEquals("WARN", e1.get(0).get("level"));
        String text = (String) e1.get(0).get("text");
        assertTrue(text, text.contains("token=(hidden) slow"));
        assertTrue(text, text.contains("\tat c.a.Foo(Foo.java:1)"));
        assertFalse(text, text.contains("abc123"));

        now += 100;
        registry.end(t, null);
        long next = ((Number) first.get("next")).longValue();
        Map<String, Object> second = get(next);
        assertEquals(false, second.get("running"));
        assertEquals(false, second.get("done"));   // lines may still come for a few seconds
        assertEquals(List.of("INFO"), entries(second).stream().map(m -> m.get("level")).toList());

        now += LogResource.GRACE_MS + 1;
        Map<String, Object> third = get(((Number) second.get("next")).longValue());
        assertEquals(true, third.get("done"));
        assertTrue(entries(third).isEmpty());
    }

    @Test
    public void matchesByTheTagInTheThreadsNameWhereTheProductHasNoRequestId() throws Exception {
        long startOffset = Files.size(log);
        RequestLogRegistry.Tagged t = registry.start(ID, "http-nio-8090-exec-3", "/confluence/rest/api/space", log.toString(),
                startOffset);
        t.threadTag("rab:" + ID);
        long start = now;
        Files.writeString(log, line(start + 10, "http-nio-8090-exec-3 rab:" + ID, "ERROR", "ours")
                + line(start + 20, "http-nio-8090-exec-3 rab:fedcba9876543210fedcba9876543210", "ERROR", "another tagged request")
                + line(start + 30, "http-nio-8090-exec-4", "ERROR", "another thread"), StandardOpenOption.APPEND);
        now += 100;
        registry.end(t, null);
        now += LogResource.GRACE_MS + 1;
        Map<String, Object> body = get(null);
        assertEquals("thread-tag", body.get("matchedBy"));
        List<Map<String, Object>> e = entries(body);
        assertEquals(1, e.size());
        assertTrue((String) e.get(0).get("text"), ((String) e.get(0).get("text")).endsWith("ours"));
    }

    @Test
    public void stopsOnceTheLogIsPastTheRequestsEndInsteadOfReadingToTheEnd() throws Exception {
        long startOffset = Files.size(log);
        RequestLogRegistry.Tagged t = registry.start(ID, THREAD, "/p", log.toString(), startOffset);
        long start = now;
        StringBuilder later = new StringBuilder(line(start + 10, THREAD, "WARN", "ours"));
        // the Log tab opens late on a busy node: megabytes of other requests' lines follow
        String other = line(start + 60_000, "http-nio-8080-exec-9", "INFO", "x".repeat(200));
        while (later.length() < 3 * LogResource.MAX_BYTES) {
            later.append(other);
        }
        Files.writeString(log, later, StandardOpenOption.APPEND);
        now += 100;
        registry.end(t, null);
        now += 120_000;
        Map<String, Object> body = get(null);
        assertEquals(true, body.get("done"));
        assertEquals(List.of("WARN"), entries(body).stream().map(m -> m.get("level")).toList());
        assertTrue(((Number) body.get("next")).longValue() < Files.size(log));
    }

    @Test
    public void readsAHeldLineAgainFromTheNewFileAfterARollover() throws Exception {
        long startOffset = Files.size(log);
        RequestLogRegistry.Tagged t = registry.start(ID, THREAD, "/p", log.toString(), startOffset, LogTail.Identity.of(log));
        long start = now;
        Files.move(log, log.resolveSibling("atlassian-jira.log.1"));
        Files.writeString(log, line(start + 10, THREAD, "WARN", "one") + line(start + 20, THREAD, "INFO", "two"));
        Map<String, Object> rest = get(null);   // the rest of the original: nothing after the request's start
        assertTrue(entries(rest).isEmpty());
        Map<String, Object> first = get(((Number) rest.get("next")).longValue());
        assertEquals(List.of("WARN"), entries(first).stream().map(m -> m.get("level")).toList());
        long next = ((Number) first.get("next")).longValue();
        assertTrue("an offset in the new file is negative: " + next, next < 0);
        assertTrue(t.replacement() != null);
        now += 100;
        registry.end(t, null);
        now += LogResource.GRACE_MS + 1;
        Map<String, Object> second = get(next);
        assertEquals(List.of("INFO"), entries(second).stream().map(m -> m.get("level")).toList());
        assertEquals(true, second.get("done"));
    }

    @Test
    public void stopsWithANoteWhenTheLogRollsOverASecondTime() throws Exception {
        long startOffset = Files.size(log);
        RequestLogRegistry.Tagged t = registry.start(ID, THREAD, "/p", log.toString(), startOffset, LogTail.Identity.of(log));
        long start = now;
        java.nio.file.Path one = log.resolveSibling("atlassian-jira.log.1");
        Files.move(log, one);
        Files.writeString(log, line(start + 10, THREAD, "WARN", "in the second file"));
        long next = ((Number) get(null).get("next")).longValue();
        next = ((Number) get(next).get("next")).longValue();
        Files.writeString(log, line(start + 20, THREAD, "WARN", "later in the second file"), StandardOpenOption.APPEND);
        Files.move(one, log.resolveSibling("atlassian-jira.log.2"));
        Files.move(log, one);
        Files.writeString(log, line(start + 30, THREAD, "ERROR", "in the third file, which is longer than the offset in the second"));
        Map<String, Object> body = get(next);
        // the first line was held back while the request ran: both come now, from where the second file went
        assertEquals(List.of("in the second file", "later in the second file"), entries(body).stream()
                .map(m -> ((String) m.get("text")).replaceAll(".*\\] ", "")).toList());
        assertEquals(true, body.get("done"));
        assertTrue(String.valueOf(body.get("note")), String.valueOf(body.get("note")).contains("rolled over twice"));
        registry.end(t, null);
    }

    @Test
    public void pagesPastFiveHundredLinesInsteadOfDroppingThem() throws Exception {
        long startOffset = Files.size(log);
        RequestLogRegistry.Tagged t = registry.start(ID, THREAD, "/p", log.toString(), startOffset);
        long start = now;
        StringBuilder lines = new StringBuilder();
        int total = LogResource.MAX_ENTRIES + 100;
        for (int i = 0; i < total; i++) {
            lines.append(line(start + 10, THREAD, "INFO", "line " + i));
        }
        Files.writeString(log, lines, StandardOpenOption.APPEND);
        now += 100;
        registry.end(t, null);
        now += LogResource.GRACE_MS + 1;
        Map<String, Object> first = get(null);
        assertEquals(LogResource.MAX_ENTRIES, entries(first).size());
        assertEquals(false, first.get("done"));
        Map<String, Object> second = get(((Number) first.get("next")).longValue());
        assertEquals(100, entries(second).size());
        assertTrue(((String) entries(second).get(0).get("text")).endsWith("line " + LogResource.MAX_ENTRIES));
        assertEquals(true, second.get("done"));
    }

    @Test
    public void keepsTheFirstRequestThatCarriedAnId() {
        RequestLogRegistry.Tagged first = registry.start(ID, THREAD, "/p", null, 0);
        assertEquals(null, registry.start(ID, "http-nio-8080-exec-9", "/rest/restbrowser/1/echo", null, 0));
        assertEquals(first, registry.get(ID));
    }

    @Test
    public void saysSoWhenNoLogWasFound() {
        RequestLogRegistry.Tagged t = registry.start(ID, THREAD, "/p", null, 0);
        registry.end(t, null);
        Map<String, Object> body = get(null);
        assertEquals(true, body.get("done"));
        assertTrue(((String) body.get("note")).contains("No application log"));
    }
}
