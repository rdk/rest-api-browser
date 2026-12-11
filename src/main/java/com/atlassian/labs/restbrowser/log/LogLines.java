package com.atlassian.labs.restbrowser.log;

import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Turns log lines into entries and picks a request's own: an entry starts at a line that starts with a timestamp, and
 * the lines after it (a stack trace) belong to it. An entry belongs to a request when it carries the product's id of
 * the request (Jira's X-AREQUESTID, from its log pattern), or when it was written by the request's thread while the
 * request ran (both products' default patterns name the thread).
 */
public final class LogLines {

    /** One log entry: its level (empty when the line names none), its time (epoch ms, -1 when unknown), its text. */
    public record Entry(String level, long time, String text, long offset) {
    }

    /** What identifies a request's lines. {@code end} is 0 while it runs. */
    public record Criteria(String thread, String productRequestId, long start, long end) {
    }

    /**
     * Lines with the thread's full name (the product's " url: …; user: …" in it) may be stamped a little before or after
     * the request's start and end: written by the product's own filters around this plugin's. Lines with only the
     * pooled thread's base name must fall inside the request: that thread serves other requests just before and after.
     */
    public static final long SLACK_MS = 1_000;
    static final int MAX_ENTRY_CHARS = 64 * 1024;

    private static final Pattern START = Pattern.compile(
            "^(\\d{4}-\\d{2}-\\d{2})[ T](\\d{2}:\\d{2}:\\d{2})(?:[,.](\\d{1,9}))?(?:\\s*(Z|[+-]\\d{2}:?\\d{2}))?");
    private static final Pattern LEVEL = Pattern.compile("\\b(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|SEVERE)\\b");

    /** The names that mark a value as secret, at the end of a key: {@code password}, {@code apiToken}, {@code db.secret}. */
    private static final String SECRET_NAME =
            "[a-z0-9_.-]*?(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|jsessionid|sessionid)";
    /** A value: in double quotes or single quotes (spaces and all), or up to the next separator. */
    private static final String VALUE = "(?:\"[^\"\\r\\n]*\"|'[^'\\r\\n]*'|[^\\s,;&\"'}<]+)";

    private static final Pattern[] SECRETS = {
            // Authorization: Bearer abc / Basic abc, as a header or a key=value, quoted or not
            Pattern.compile("(?i)\\b((?:proxy-)?authorization[\"']?\\s*[:=]\\s*)(?:\"[^\"\\r\\n]*\"|'[^'\\r\\n]*'|(?:(?:bearer|basic|digest|negotiate)\\s+)?[^\\s,;\"']+)"),
            Pattern.compile("(?i)\\b(bearer\\s+)[A-Za-z0-9._~+/=-]{8,}"),
            Pattern.compile("(?i)\\b(cookie\\s*[:=]\\s*)[^\\r\\n]+"),
            // password=..., password='...', "token": "two words", apiKey: ..., jsessionid=...
            Pattern.compile("(?i)\\b(" + SECRET_NAME + "[\"']?\\s*[:=]\\s*)" + VALUE),
            // <password>...</password>, <apiToken attr="x">...</apiToken>
            Pattern.compile("(?i)(<(" + SECRET_NAME + ")\\b[^>]*>)[^<]*(</\\2\\s*>)"),
    };

    private LogLines() {
    }

    /** The entries of a run of lines; lines before the first timestamp make an entry of their own, without a time. */
    public static List<Entry> group(List<String> lines, long[] starts, ZoneId zone) {
        List<Entry> out = new ArrayList<>();
        StringBuilder text = null;
        String level = "";
        long time = -1;
        long offset = 0;
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            Matcher m = START.matcher(line);
            if (m.find()) {
                if (text != null) {
                    out.add(new Entry(level, time, text.toString(), offset));
                }
                text = new StringBuilder(line);
                time = timeOf(m, zone);
                Matcher lv = LEVEL.matcher(line);
                level = lv.find() ? normalLevel(lv.group(1)) : "";
                offset = starts[i];
            } else if (text == null) {
                text = new StringBuilder(line);
                level = "";
                time = -1;
                offset = starts[i];
            } else if (text.length() < MAX_ENTRY_CHARS) {
                text.append('\n').append(line);
            }
        }
        if (text != null) {
            out.add(new Entry(level, time, text.toString(), offset));
        }
        return out;
    }

    private static String normalLevel(String level) {
        return switch (level) {
            case "WARNING" -> "WARN";
            case "SEVERE", "FATAL" -> "ERROR";
            default -> level;
        };
    }

    private static long timeOf(Matcher m, ZoneId zone) {
        String fraction = m.group(3) == null ? "0" : (m.group(3) + "00").substring(0, 3);
        String iso = m.group(1) + "T" + m.group(2) + "." + fraction;
        try {
            if (m.group(4) != null) {
                String z = m.group(4);
                String offset = z.equals("Z") ? "Z" : z.length() == 5 ? z.substring(0, 3) + ":" + z.substring(3) : z;
                return OffsetDateTime.parse(iso + offset).toInstant().toEpochMilli();
            }
            return LocalDateTime.parse(iso).atZone(zone == null ? ZoneOffset.UTC : zone).toInstant().toEpochMilli();
        } catch (DateTimeParseException e) {
            return -1;
        }
    }

    /** Whether an entry belongs to the request: its product id anywhere in the first line, or its thread while it ran. */
    public static boolean matches(Entry e, Criteria c, long now) {
        String head = firstLine(e.text());
        if (c.productRequestId() != null && containsToken(head, c.productRequestId())) {
            return true;
        }
        if (e.time() < 0 || c.thread() == null || c.thread().isBlank()) {
            return false;
        }
        long end = c.end() == 0 ? now : c.end();
        if (e.time() < c.start() - SLACK_MS || e.time() > end + SLACK_MS) {
            return false;
        }
        int space = c.thread().indexOf(' ');
        if (space > 0 && containsToken(head, c.thread())) {
            return true;   // the full name, with what the product added for this request (" url: ...; user: ...")
        }
        // the pooled thread's own name: only while the request ran, as that thread serves others just before and after
        String base = space > 0 ? c.thread().substring(0, space) : c.thread();
        return e.time() >= c.start() && e.time() <= end && containsToken(head, base);
    }

    static String firstLine(String text) {
        int nl = text.indexOf('\n');
        return nl < 0 ? text : text.substring(0, nl);
    }

    /** Whether {@code token} is in {@code s} as a whole: between line ends, spaces, brackets or a colon. */
    static boolean containsToken(String s, String token) {
        if (token.isEmpty()) {
            return false;
        }
        for (int at = s.indexOf(token); at >= 0; at = s.indexOf(token, at + 1)) {
            boolean before = at == 0 || isBoundary(s.charAt(at - 1));
            int after = at + token.length();
            if (before && (after == s.length() || isBoundary(s.charAt(after)))) {
                return true;
            }
        }
        return false;
    }

    private static boolean isBoundary(char c) {
        return Character.isWhitespace(c) || c == '[' || c == ']' || c == '(' || c == ')' || c == ':' || c == ';' || c == ',';
    }

    /** The text with what looks like credentials hidden: Authorization values, bearer tokens, cookies, passwords, keys. */
    public static String redact(String text) {
        String out = text;
        for (int i = 0; i < SECRETS.length; i++) {
            out = SECRETS[i].matcher(out).replaceAll(i == SECRETS.length - 1 ? "$1(hidden)$3" : "$1(hidden)");
        }
        return out;
    }
}
