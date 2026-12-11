package com.atlassian.labs.restbrowser.log;

import com.atlassian.labs.restbrowser.rest.RestAuth;
import com.atlassian.sal.api.user.UserManager;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.MDC;

import java.io.IOException;
import java.nio.file.Path;

import static java.util.Objects.requireNonNull;

/**
 * Notes which thread serves a request the new UI tagged for its log lines ({@link RequestLogRegistry#HEADER}), and
 * where the application log ended when it started, for the Log tab. Without the header, or for anyone but a system
 * administrator, it only passes the request on. With it, it records the request, and while the request runs it adds
 * {@code rab:<id>} to the thread's name: the products' log patterns print the thread, so every line the request writes
 * names it (Confluence has no request id of its own in its lines). The name is put back afterwards. The request itself
 * is passed on unchanged, and nothing this filter does can fail it.
 */
public class RequestLogFilter implements Filter {

    /** Jira's id of a request, which its log pattern writes on every line of the request. */
    static final String JIRA_REQUEST_ID = "X-AREQUESTID";
    /** Added to the thread's name, with the request's id, while a tagged request runs. */
    public static final String THREAD_TAG_PREFIX = "rab:";
    private static final String[] MDC_REQUEST_IDS = {"jira.request.id"};

    private final UserManager userManager;
    private final RequestLogRegistry registry;
    private final LogFiles logFiles;

    public RequestLogFilter(UserManager userManager, RequestLogRegistry registry, LogFiles logFiles) {
        this.userManager = requireNonNull(userManager);
        this.registry = requireNonNull(registry);
        this.logFiles = requireNonNull(logFiles);
    }

    @Override
    public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain) throws IOException, ServletException {
        RequestLogRegistry.Tagged tagged = request instanceof HttpServletRequest http ? tag(http) : null;
        if (tagged == null) {
            chain.doFilter(request, response);
            return;
        }
        String productId = null;
        Thread thread = Thread.currentThread();
        String before = thread.getName();
        String tag = THREAD_TAG_PREFIX + tagged.id();
        String renamed = rename(thread, before + " " + tag);
        if (renamed != null) {
            tagged.threadTag(tag);
        }
        try {
            chain.doFilter(request, response);
            productId = productRequestId(response);
        } finally {
            // put the name back; if something inside renamed the thread and left it so, only take our tag out of it,
            // so the pooled thread's next requests never carry this request's id
            String now = renamed == null ? null : thread.getName();
            if (renamed != null && renamed.equals(now)) {
                rename(thread, before);
            } else if (now != null && now.contains(" " + tag)) {
                rename(thread, now.replace(" " + tag, ""));
            }
            try {
                registry.end(tagged, productId);
            } catch (RuntimeException ignored) {
                // never fail the request for the Log tab's sake
            }
        }
    }

    /** The new name, or null when the thread cannot be renamed here. */
    private static String rename(Thread thread, String name) {
        try {
            thread.setName(name);
            return name;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private RequestLogRegistry.Tagged tag(HttpServletRequest http) {
        try {
            String id = http.getHeader(RequestLogRegistry.HEADER);
            if (!RequestLogRegistry.validId(id)) {
                return null;
            }
            if (!RestAuth.isSystemAdmin(userManager, RestAuth.remoteUser(userManager, http))) {
                return null;
            }
            Path log = logFiles.applicationLog();
            long length = LogFiles.length(log);
            return registry.start(id, Thread.currentThread().getName(), http.getRequestURI(),
                    log == null ? null : log.toString(), Math.max(0, length), LogTail.Identity.of(log));
        } catch (RuntimeException | LinkageError e) {
            return null;
        }
    }

    private static String productRequestId(ServletResponse response) {
        try {
            if (response instanceof HttpServletResponse http) {
                String id = http.getHeader(JIRA_REQUEST_ID);
                if (id != null && !id.isBlank()) {
                    return id;
                }
            }
            for (String key : MDC_REQUEST_IDS) {
                String id = MDC.get(key);
                if (id != null && !id.isBlank()) {
                    return id;
                }
            }
        } catch (RuntimeException | LinkageError ignored) {
            // no id: the thread alone identifies the lines
        }
        return null;
    }
}
