package com.atlassian.labs.restbrowser.log;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.LongSupplier;
import java.util.regex.Pattern;

/**
 * The requests the new UI tagged for their log lines ({@value #HEADER}), as {@link RequestLogFilter} saw them on this
 * node: the thread that served each one, when it started and ended, and where the application log ended when it
 * started, so the Log tab reads from there and never scans the whole file. Bounded: the last {@value #MAX_ENTRIES}
 * requests, each for {@link #TTL_MS} ms at most.
 */
public final class RequestLogRegistry {

    public static final String HEADER = "X-RAB-Request-Id";
    static final int MAX_ENTRIES = 500;
    static final long TTL_MS = 10 * 60_000L;
    private static final Pattern VALID_ID = Pattern.compile("[A-Za-z0-9-]{8,64}");

    /** One tagged request. Its end and the product's own request id are set when it ends. */
    public static final class Tagged {
        private final String id;
        private final String thread;
        private final String path;
        private final String logFile;
        private final long startMillis;
        private final long startOffset;
        private final LogTail.Identity logIdentity;
        private volatile long endMillis;
        private volatile String productRequestId;
        private volatile String threadTag;
        private volatile LogTail.Identity replacement;

        Tagged(String id, String thread, String path, String logFile, long startMillis, long startOffset,
               LogTail.Identity logIdentity) {
            this.id = id;
            this.thread = thread;
            this.path = path;
            this.logFile = logFile;
            this.startMillis = startMillis;
            this.startOffset = startOffset;
            this.logIdentity = logIdentity;
        }

        public String id() {
            return id;
        }

        /** The thread's name while it served the request (Jira and Confluence put the URL and user in it). */
        public String thread() {
            return thread;
        }

        public String path() {
            return path;
        }

        /** The application log when the request started, or null when none was found. */
        public String logFile() {
            return logFile;
        }

        public long startMillis() {
            return startMillis;
        }

        /** The log file's length when the request started: its lines are after it. */
        public long startOffset() {
            return startOffset;
        }

        /** Which file the log was when the request started, to follow it when it rolls over; null when unknown. */
        public LogTail.Identity logIdentity() {
            return logIdentity;
        }

        /** 0 while the request runs. */
        public long endMillis() {
            return endMillis;
        }

        public boolean running() {
            return endMillis == 0;
        }

        /** Jira's id of the request (X-AREQUESTID), which its log lines carry; null elsewhere. */
        public String productRequestId() {
            return productRequestId;
        }

        /**
         * What the filter added to the thread's name while the request ran ({@code rab:<id>}), so every line the
         * request's thread wrote names it; null when the thread could not be renamed.
         */
        public String threadTag() {
            return threadTag;
        }

        /** Set by the filter once it renamed the request's thread. */
        public void threadTag(String tag) {
            this.threadTag = tag;
        }

        /** The file that replaced the log after it rolled over, to tell a second rollover; null until then. */
        public LogTail.Identity replacement() {
            return replacement;
        }

        /** Keeps the first known identity of the file that replaced the log; later calls change nothing. */
        public synchronized void replacement(LogTail.Identity identity) {
            if (replacement == null && identity != null && identity.known()) {
                replacement = identity;
            }
        }
    }

    private final LongSupplier clock;
    private final Map<String, Tagged> tagged = new LinkedHashMap<>(64, 0.75f, false) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Tagged> eldest) {
            return size() > MAX_ENTRIES;
        }
    };

    public RequestLogRegistry() {
        this(System::currentTimeMillis);
    }

    /** With the given clock (tests). */
    public RequestLogRegistry(LongSupplier clock) {
        this.clock = clock;
    }

    /** Whether a header value can be a tag: 8 to 64 letters, digits and hyphens. */
    public static boolean validId(String id) {
        return id != null && VALID_ID.matcher(id).matches();
    }

    public long now() {
        return clock.getAsLong();
    }

    public Tagged start(String id, String thread, String path, String logFile, long startOffset) {
        return start(id, thread, path, logFile, startOffset, null);
    }

    /**
     * Notes a tagged request, or returns null when this id already names one that is remembered: the first request
     * keeps it, so a later request with the same header (a copy of its headers) cannot replace what the Log tab reads.
     */
    public synchronized Tagged start(String id, String thread, String path, String logFile, long startOffset,
                                     LogTail.Identity logIdentity) {
        long now = clock.getAsLong();
        Tagged known = tagged.get(id);
        if (known != null && now - known.startMillis <= TTL_MS) {
            return null;
        }
        Tagged t = new Tagged(id, thread, path, logFile, now, startOffset, logIdentity);
        tagged.remove(id);
        tagged.put(id, t);
        return t;
    }

    public void end(Tagged t, String productRequestId) {
        if (productRequestId != null && !productRequestId.isBlank()) {
            t.productRequestId = productRequestId.trim();
        }
        t.endMillis = Math.max(t.startMillis, clock.getAsLong());
    }

    /** The tagged request, or null when this node never saw it or forgot it (too old, or pushed out). */
    public synchronized Tagged get(String id) {
        Tagged t = tagged.get(id);
        if (t != null && clock.getAsLong() - t.startMillis > TTL_MS) {
            tagged.remove(id);
            return null;
        }
        return t;
    }

    synchronized int size() {
        return tagged.size();
    }
}
