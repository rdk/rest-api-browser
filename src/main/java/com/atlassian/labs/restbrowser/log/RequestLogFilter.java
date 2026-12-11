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
 * where the application log ended when it started, for the Log tab. It changes nothing about any request: without the
 * header, or for anyone but a system administrator, it only passes the request on; with it, it records and passes it
 * on unchanged. Nothing it does can fail the request.
 */
public class RequestLogFilter implements Filter {

    /** Jira's id of a request, which its log pattern writes on every line of the request. */
    static final String JIRA_REQUEST_ID = "X-AREQUESTID";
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
        try {
            chain.doFilter(request, response);
            productId = productRequestId(response);
        } finally {
            try {
                registry.end(tagged, productId);
            } catch (RuntimeException ignored) {
                // never fail the request for the Log tab's sake
            }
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
