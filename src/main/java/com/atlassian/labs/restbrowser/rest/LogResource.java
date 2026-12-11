package com.atlassian.labs.restbrowser.rest;

import com.atlassian.annotations.security.SystemAdminOnly;
import com.atlassian.labs.restbrowser.json.Json;
import com.atlassian.labs.restbrowser.log.LogLines;
import com.atlassian.labs.restbrowser.log.LogTail;
import com.atlassian.labs.restbrowser.log.RequestLogRegistry;
import com.atlassian.labs.restbrowser.spring.LocalBeans;
import com.atlassian.sal.api.user.UserManager;
import jakarta.inject.Inject;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;

import java.io.IOException;
import java.nio.file.Files;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;

/**
 * The application log lines of one request the new UI tagged ({@link RequestLogRegistry#HEADER}), for its Log tab:
 * read from where the log ended when the request started, a bounded piece per call ({@code after} goes on from the
 * last call's {@code next}), and kept only when they belong to the request (see {@link LogLines}), with what looks
 * like credentials hidden. System administrators only; never cached. The log is this node's: the call has to reach
 * the node that served the request, which the answer's {@code node} lets the caller check.
 */
@Path("/log")
@SystemAdminOnly
public class LogResource {

    /** How much of the log one call reads at most. */
    static final int MAX_BYTES = 512 * 1024;
    /** Lines may still come this long after the request ended (work it left behind, a late flush). */
    static final long GRACE_MS = 5_000;
    static final int MAX_ENTRIES = 500;

    private final UserManager userManager;
    private final RequestLogRegistry registry;
    private final Supplier<String> nodeId;

    @Inject
    public LogResource(UserManager userManager, RequestLogRegistry registry) {
        this(userManager, registry, LocalBeans::clusterNodeId);
    }

    LogResource(UserManager userManager, RequestLogRegistry registry, Supplier<String> nodeId) {
        this.userManager = userManager;
        this.registry = registry;
        this.nodeId = nodeId;
    }

    @GET
    @Produces(MediaType.APPLICATION_JSON)
    public Response get(@QueryParam("request") String id, @QueryParam("after") Long after, @Context HttpServletRequest request) {
        Response denied = RestAuth.requireSysadmin(userManager, request);
        if (denied != null) {
            return denied;
        }
        if (!RequestLogRegistry.validId(id)) {
            return RestAuth.error(Response.Status.BAD_REQUEST, "bad-request-id", "request= takes the id sent in " + RequestLogRegistry.HEADER);
        }
        String node = nodeId.get();
        Json json = new Json().beginObject().field("request", id).optional("node", node);
        RequestLogRegistry.Tagged tagged = registry.get(id);
        if (tagged == null) {
            return ok(json.field("known", false).field("done", true)
                    .field("note", "This node did not see this request, or no longer remembers it: it may have been served by another node, "
                            + "or sent more than 10 minutes ago, or by a page without the Log tab.")
                    .endObject());
        }
        json.field("known", true).field("running", tagged.running()).field("matchedBy",
                tagged.productRequestId() != null ? "request-id" : tagged.threadTag() != null ? "thread-tag" : "thread");
        if (tagged.logFile() == null) {
            return ok(json.field("done", true).field("note", "No application log was found on this node.").endObject());
        }
        java.nio.file.Path file = java.nio.file.Path.of(tagged.logFile());
        json.field("file", String.valueOf(file.getFileName()));
        if (!Files.isReadable(file)) {
            return ok(json.field("done", true).field("note", "The application log cannot be read any more.").endObject());
        }
        long now = registry.now();
        // a negative offset is in the file that replaced the original after a rollover (LogTail says so)
        long from = after == null ? tagged.startOffset() : after;
        LogTail.Chunk chunk;
        try {
            chunk = LogTail.read(file, tagged.logIdentity(), tagged.replacement(), from, MAX_BYTES);
        } catch (IOException e) {
            return ok(json.field("done", true).field("note", "The application log could not be read: " + e.getMessage()).endObject());
        }
        if (chunk.rotated() && !chunk.rolledAgain()) {
            tagged.replacement(LogTail.Identity.of(file));   // the file that replaced the original, to tell the next
        }
        // the file that replaced the original rolled over too: it was read where it went, and reading ends with it
        boolean rolledAgain = chunk.rolledAgain() && chunk.caughtUp();
        boolean ended = !tagged.running() && now - tagged.endMillis() > GRACE_MS;
        List<LogLines.Entry> entries = LogLines.group(chunk.lines(), chunk.starts(), ZoneId.systemDefault());
        // done when the file was read to its end, or once the log is past the request's end (a Log tab opened late on
        // a busy node would otherwise read through everything written since)
        long pastEnd = tagged.endMillis() + GRACE_MS + LogLines.SLACK_MS;
        boolean past = ended && entries.stream().anyMatch(e -> e.time() > pastEnd);
        boolean last = rolledAgain || ended && (chunk.caughtUp() || past);
        long next = chunk.next();
        // the last entry may go on in the next piece (a stack trace being written, or cut by the piece's size): read it
        // again then. Not when it is the whole piece (it would never move on), nor once the request has ended and the
        // file was read to its end (the product writes a request's lines before it answers).
        boolean holdLast = !last && (tagged.running() || !chunk.caughtUp());
        if (holdLast && !entries.isEmpty() && !(entries.size() == 1 && !chunk.caughtUp())) {
            next = LogTail.resumeAt(chunk, entries.get(entries.size() - 1).offset());
            entries = entries.subList(0, entries.size() - 1);
        }
        LogLines.Criteria criteria = new LogLines.Criteria(tagged.thread(), tagged.productRequestId(), tagged.threadTag(),
                tagged.path(), tagged.startMillis(), tagged.endMillis());
        List<LogLines.Entry> kept = new ArrayList<>();
        for (LogLines.Entry e : entries) {
            if (!LogLines.matches(e, criteria, now)) {
                continue;
            }
            if (kept.size() == MAX_ENTRIES) {
                next = LogTail.resumeAt(chunk, e.offset());   // the rest on the next call, from this entry
                last = false;
                break;
            }
            kept.add(e);
        }
        json.field("next", next).field("done", last).name("entries").beginArray();
        for (LogLines.Entry e : kept) {
            json.beginObject().field("level", e.level()).field("time", e.time()).field("text", LogLines.redact(e.text())).endObject();
        }
        json.endArray();
        if (rolledAgain && last) {
            json.field("note", "The log rolled over twice while this request's lines were read: lines written after the second "
                    + "rollover are not read.");
        }
        return ok(json.endObject());
    }

    private static Response ok(Json json) {
        return Response.ok(json.toString(), RestAuth.JSON_MEDIA_TYPE).header("Cache-Control", "private, no-store").build();
    }
}
