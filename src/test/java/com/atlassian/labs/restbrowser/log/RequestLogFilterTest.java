package com.atlassian.labs.restbrowser.log;

import com.atlassian.sal.api.user.UserKey;
import com.atlassian.sal.api.user.UserManager;
import jakarta.servlet.FilterChain;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

public class RequestLogFilterTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static final String ID = "0123456789abcdef0123456789abcdef";

    private final AtomicLong clock = new AtomicLong(1_000_000);
    private final RequestLogRegistry registry = new RequestLogRegistry(clock::get);
    private final UserManager users = mock(UserManager.class);
    private final UserKey admin = new UserKey("admin");

    private RequestLogFilter filter(Path log) {
        return new RequestLogFilter(users, registry, new LogFiles(() -> "jira", () -> null) {
            @Override
            public Path applicationLog() {
                return log;
            }
        });
    }

    private HttpServletRequest request(String header, boolean sysadmin) {
        HttpServletRequest req = mock(HttpServletRequest.class);
        when(req.getHeader(RequestLogRegistry.HEADER)).thenReturn(header);
        when(req.getRequestURI()).thenReturn("/jira/rest/api/2/serverInfo");
        when(users.getRemoteUserKey(req)).thenReturn(admin);
        when(users.isSystemAdmin(admin)).thenReturn(sysadmin);
        return req;
    }

    @Test
    public void recordsATaggedRequestOfASystemAdministratorWithItsThreadLogOffsetAndJiraId() throws Exception {
        Path log = tmp.newFile("atlassian-jira.log").toPath();
        Files.writeString(log, "0123456789\n");
        HttpServletRequest req = request(ID, true);
        HttpServletResponse res = mock(HttpServletResponse.class);
        when(res.getHeader("X-AREQUESTID")).thenReturn("873x1x1");
        FilterChain chain = (rq, rs) -> {
            assertSame(req, rq);   // passed on unchanged
            assertSame(res, rs);
            RequestLogRegistry.Tagged running = registry.get(ID);
            assertNotNull(running);
            assertTrue(running.running());
            clock.addAndGet(250);
        };
        filter(log).doFilter(req, res, chain);
        RequestLogRegistry.Tagged t = registry.get(ID);
        assertEquals(Thread.currentThread().getName(), t.thread());
        assertEquals(11, t.startOffset());
        assertEquals(log.toString(), t.logFile());
        assertEquals("/jira/rest/api/2/serverInfo", t.path());
        assertEquals("873x1x1", t.productRequestId());
        assertFalse(t.running());
        assertEquals(t.startMillis() + 250, t.endMillis());
    }

    @Test
    public void namesTheRequestInItsThreadWhileItRunsAndPutsTheNameBack() throws Exception {
        String before = Thread.currentThread().getName();
        String[] during = new String[1];
        FilterChain chain = (rq, rs) -> during[0] = Thread.currentThread().getName();
        filter(null).doFilter(request(ID, true), mock(HttpServletResponse.class), chain);
        assertEquals(before + " rab:" + ID, during[0]);
        assertEquals(before, Thread.currentThread().getName());
        assertEquals("rab:" + ID, registry.get(ID).threadTag());
        assertEquals(before, registry.get(ID).thread());

        // something inside renamed the thread again: that name is left alone
        String other = "0123456789abcdef0123456789abcdee";
        try {
            FilterChain renames = (rq, rs) -> Thread.currentThread().setName("worker for something else");
            filter(null).doFilter(request(other, true), mock(HttpServletResponse.class), renames);
            assertEquals("worker for something else", Thread.currentThread().getName());

            // something inside appended to the name and left it so: only our tag comes out
            String third = "0123456789abcdef0123456789abcded";
            Thread.currentThread().setName(before);
            FilterChain appends = (rq, rs) -> Thread.currentThread().setName(Thread.currentThread().getName() + " url: /x");
            filter(null).doFilter(request(third, true), mock(HttpServletResponse.class), appends);
            assertEquals(before + " url: /x", Thread.currentThread().getName());
        } finally {
            Thread.currentThread().setName(before);
        }
    }

    @Test
    public void passesEveryOtherRequestOnWithoutRecordingIt() throws Exception {
        HttpServletResponse res = mock(HttpServletResponse.class);
        FilterChain chain = mock(FilterChain.class);
        HttpServletRequest untagged = request(null, true);
        filter(null).doFilter(untagged, res, chain);
        verify(chain).doFilter(untagged, res);

        HttpServletRequest notAdmin = request(ID, false);
        filter(null).doFilter(notAdmin, res, chain);
        verify(chain).doFilter(notAdmin, res);

        HttpServletRequest badId = request("x<script>", true);
        filter(null).doFilter(badId, res, chain);
        verify(chain).doFilter(badId, res);
        assertEquals(0, registry.size());
        verifyNoInteractions(res);
    }

    @Test
    public void endsTheRecordWhenTheRequestFailsAndLetsTheFailureThrough() throws Exception {
        HttpServletRequest req = request(ID, true);
        HttpServletResponse res = mock(HttpServletResponse.class);
        FilterChain chain = mock(FilterChain.class);
        doThrow(new IllegalStateException("boom")).when(chain).doFilter(any(), any());
        try {
            filter(null).doFilter(req, res, chain);
            fail();
        } catch (IllegalStateException expected) {
            assertEquals("boom", expected.getMessage());
        }
        RequestLogRegistry.Tagged t = registry.get(ID);
        assertFalse(t.running());
        assertNull(t.logFile());
    }

    @Test
    public void forgetsOldRequestsAndKeepsOnlyTheLastFiveHundred() {
        for (int i = 0; i < RequestLogRegistry.MAX_ENTRIES + 20; i++) {
            registry.start(String.format("%032d", i), "t", "/p", null, 0);
        }
        assertEquals(RequestLogRegistry.MAX_ENTRIES, registry.size());
        assertNull(registry.get(String.format("%032d", 0)));
        String last = String.format("%032d", RequestLogRegistry.MAX_ENTRIES + 19);
        assertNotNull(registry.get(last));
        clock.addAndGet(RequestLogRegistry.TTL_MS + 1);
        assertNull(registry.get(last));
    }
}
