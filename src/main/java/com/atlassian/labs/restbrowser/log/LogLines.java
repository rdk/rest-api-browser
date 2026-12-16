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

    /**
     * What identifies a request's lines: the product's request id, the tag its thread's name carried ({@code rab:<id>}),
     * the thread's name, the request's path and its time. {@code end} is 0 while it runs.
     */
    public record Criteria(String thread, String productRequestId, String threadTag, String path, long start, long end) {

        public Criteria(String thread, String productRequestId, long start, long end) {
            this(thread, productRequestId, null, null, start, end);
        }
    }

    /** A tagged request's {@code rab:<id>} in a thread's name. */
    private static final Pattern THREAD_TAG = Pattern.compile("(?<![\\w:-])rab:([A-Za-z0-9-]{8,64})(?![\\w-])");
    /** The product's " url: /path; user: name" in a thread's name (Jira and Confluence rename request threads so). */
    private static final Pattern THREAD_URL = Pattern.compile("\\burl:\\s*(/[^\\s;\\]]*)");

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

    /** The words that mark a value as secret, at the end of a key: {@code password}, {@code apiToken}, {@code db.secret}. */
    private static final String SECRET_WORD = "(?:password|passwd|passphrase|pwd|secret|token"
            + "|api[_-]?key|access[_-]?key|private[_-]?key|credential|jsessionid|sessionid)";
    /** An XML element's name that ends with such a word. The prefix is bounded, to keep the rule linear. */
    private static final String SECRET_NAME = "[a-z0-9_.-]{0,48}?" + SECRET_WORD;
    /** What may stand between a key and its {@code :} or {@code =}: a quote, also as escaped JSON has it. */
    private static final String KEY_END = "\\\\?[\"']?\\s*";
    /** A value: in double quotes or single quotes (spaces and all; escaped JSON's too), or up to the next separator. */
    private static final String VALUE = "(?:\\\\?\"[^\"\\r\\n]*\"|\\\\?'[^'\\r\\n]*'|[^\\s,;&\"'}<]+)";
    /**
     * An Authorization value: quoted, in brackets (a Java map's {@code Authorization=[Basic x]}), a known scheme with
     * its value on the next line, a scheme and one token before a Java map's next entry ({@code , Accept=}), a scheme
     * of any name and what follows it up to the end of the line or a {@code ;}, {@code ]} or <code>}</code> (NTLM,
     * Digest with its parameters, {@code token x}), or one word.
     */
    private static final String AUTH_VALUE = "(?:\\\\?\"[^\"\\r\\n]*\"|\\\\?'[^'\\r\\n]*'|\\[[^\\]\\r\\n]*\\]"
            + "|(?:bearer|basic|digest|negotiate|ntlm)[ \\t]*\\r?\\n[ \\t]*[^\\r\\n;\\]}]*"
            + "|[A-Za-z][\\w.+-]*[ \\t]+[A-Za-z0-9._~+/-]+=*(?=,[ \\t]*[\\w-]+=)"
            + "|[A-Za-z][\\w.+-]*[ \\t]+[^\\r\\n;\\]}]*|[^\\s,;\"'\\]}]+)";

    private static final Pattern[] SECRETS = {
            // a PEM private key or a PGP private key block, to its END line or the end of the text
            Pattern.compile("(?s)(-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----)"
                    + ".*?(?=-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)"),
            // Authorization: Bearer abc / NTLM abc / [Basic abc], as a header, a key=value or a key -> value
            Pattern.compile("(?i)\\b((?:proxy-)?authorization" + KEY_END + "(?:[:=]>?|->)\\s*)" + AUTH_VALUE),
            Pattern.compile("(?i)\\b(bearer\\s+)[A-Za-z0-9._~+/=-]{8,}"),
            // Cookie: a=b; c=d and JSON's "cookie":"a=b; c=d", to the end of the line
            Pattern.compile("(?i)\\b(cookie" + KEY_END + "[:=]\\s*)[^\\r\\n]+"),
            // the password in a URL's user info: https://user:secret@host, redis://:secret@host. The user info ends at
            // the last @ before the first / ? # or white space, so the password may hold an @ itself
            Pattern.compile("(?i)\\b([a-z][a-z0-9+.-]{0,15}://[^/?#\\s:@]{0,256}:)[^/?#\\s]{1,256}(?=@)"),
            // password=..., password='...', "token": "two words", apiKey: ..., jsessionid=...: the word anywhere, then
            // : or =. No prefix and no word boundary: a name of any length is covered (LONG_ENV_NAME_PASSWORD=), and
            // a long run of dots or dashes (a token, a minified line) costs nothing, where a prefix made it quadratic
            Pattern.compile("(?i)(" + SECRET_WORD + KEY_END + "[:=]\\s*)" + VALUE),
            // pass=..., and only that: "Tests pass: 12" is no password
            Pattern.compile("(?i)\\b(pass=)" + VALUE),
            // <password>...</password>, <apiToken attr="x">...</apiToken>. The attributes stop at the next < as well
            // as at >: reading on to a far > from every unclosed tag was quadratic
            Pattern.compile("(?i)(<(" + SECRET_NAME + ")\\b[^<>]*>)[^<]*(</\\2\\s*>)"),
    };

    private LogLines() {
    }

    /**
     * The entries of a run of lines; lines before the first timestamp make an entry of their own, without a time. An
     * entry keeps at most {@link #MAX_ENTRY_CHARS} characters (its first line included): it ends before the first line
     * that does not fit, and says how many lines it left out.
     */
    public static List<Entry> group(List<String> lines, long[] starts, ZoneId zone) {
        List<Entry> out = new ArrayList<>();
        StringBuilder text = null;
        String level = "";
        long time = -1;
        long offset = 0;
        int cutLines = 0;
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            Matcher m = START.matcher(line);
            if (m.find()) {
                if (text != null) {
                    out.add(new Entry(level, time, finish(text, cutLines), offset));
                }
                text = new StringBuilder(capped(line));
                cutLines = 0;
                time = timeOf(m, zone);
                Matcher lv = LEVEL.matcher(line);
                level = lv.find() ? normalLevel(lv.group(1)) : "";
                offset = starts[i];
            } else if (text == null) {
                text = new StringBuilder(capped(line));
                cutLines = 0;
                level = "";
                time = -1;
                offset = starts[i];
            } else if (cutLines == 0 && text.length() + 1 + line.length() <= MAX_ENTRY_CHARS) {
                text.append('\n').append(line);
            } else {
                cutLines++;   // and every line after the first one left out: the note says the entry ends here
            }
        }
        if (text != null) {
            out.add(new Entry(level, time, finish(text, cutLines), offset));
        }
        return out;
    }

    private static String capped(String line) {
        return line.length() <= MAX_ENTRY_CHARS ? line
                : line.substring(0, MAX_ENTRY_CHARS) + "… (" + (line.length() - MAX_ENTRY_CHARS) + " more characters not shown)";
    }

    private static String finish(StringBuilder text, int cutLines) {
        if (cutLines > 0) {
            text.append("\n… (").append(cutLines).append(cutLines == 1 ? " more line" : " more lines").append(" not shown)");
        }
        return text.toString();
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
        long end = c.end() == 0 ? now : c.end();
        boolean inWindow = e.time() >= c.start() - SLACK_MS && e.time() <= end + SLACK_MS;
        String thread = c.thread() == null ? "" : c.thread().trim();
        int space = thread.indexOf(' ');
        String base = space > 0 ? thread.substring(0, space) : thread;
        // only the thread's name counts for the tags and URLs below, never the message
        String field = threadField(head, base);
        if (c.threadTag() != null && containsToken(head, c.threadTag()) && (e.time() < 0 || inWindow)
                && !laterTag(field, c.threadTag())) {
            return true;   // written by the request's thread while it carried the request's id in its name
        }
        if (e.time() < 0 || thread.isEmpty() || !inWindow) {
            return false;
        }
        if (space > 0 && containsToken(head, thread) && !otherTag(field, c.threadTag())) {
            return true;   // the full name, with what the product added for this request (" url: ...; user: ...")
        }
        // the pooled thread's own name: only while the request ran, as that thread serves others just before and after
        return e.time() >= c.start() && e.time() <= end && field != null && !otherUrl(field, c.path())
                && !otherTag(field, c.threadTag());
    }

    /**
     * The part of a line that names the thread: from the thread's base name to the {@code ]} that closes it
     * (Confluence's {@code [thread]}), or to the level that follows it (Jira's {@code thread LEVEL}), else to the end.
     * Null when the base name is not in the line.
     */
    static String threadField(String head, String base) {
        int at = base == null ? -1 : tokenIndex(head, base);
        if (at < 0) {
            return null;
        }
        int stop;
        if (at > 0 && head.charAt(at - 1) == '[') {
            stop = head.indexOf(']', at);
        } else {
            Matcher lv = LEVEL.matcher(head);
            stop = lv.find(at + base.length()) ? lv.start() : -1;
        }
        return head.substring(at, stop < 0 ? head.length() : stop);
    }

    /** Whether the thread's name carries another tagged request's id. */
    static boolean otherTag(String field, String own) {
        if (field == null) {
            return false;
        }
        Matcher m = THREAD_TAG.matcher(field);
        while (m.find()) {
            if (!m.group().equals(own)) {
                return true;
            }
        }
        return false;
    }

    /** Whether another request's tag follows the request's own in the thread's name: that later request wrote it. */
    static boolean laterTag(String field, String own) {
        if (field == null) {
            return false;
        }
        Matcher m = THREAD_TAG.matcher(field);
        boolean seen = false;
        while (m.find()) {
            if (m.group().equals(own)) {
                seen = true;
            } else if (seen) {
                return true;
            }
        }
        return false;
    }

    /** Whether the thread's name says it served another URL than the request's (" url: /other; user: x"). */
    static boolean otherUrl(String field, String path) {
        if (field == null || path == null || path.isEmpty()) {
            return false;
        }
        Matcher m = THREAD_URL.matcher(field);
        if (!m.find()) {
            return false;
        }
        String url = stripQuery(m.group(1));
        String own = stripQuery(path);
        return !url.equals(own) && !url.endsWith(own) && !own.endsWith(url);
    }

    private static String stripQuery(String s) {
        int q = s.indexOf('?');
        return q < 0 ? s : s.substring(0, q);
    }

    static String firstLine(String text) {
        int nl = text.indexOf('\n');
        return nl < 0 ? text : text.substring(0, nl);
    }

    /** Whether {@code token} is in {@code s} as a whole: between line ends, spaces, brackets or a colon. */
    static boolean containsToken(String s, String token) {
        return tokenIndex(s, token) >= 0;
    }

    /** Where {@code token} first is in {@code s} as a whole (see {@link #containsToken}), or -1. */
    static int tokenIndex(String s, String token) {
        if (token.isEmpty()) {
            return -1;
        }
        for (int at = s.indexOf(token); at >= 0; at = s.indexOf(token, at + 1)) {
            boolean before = at == 0 || isBoundary(s.charAt(at - 1));
            int after = at + token.length();
            if (before && (after == s.length() || isBoundary(s.charAt(after)))) {
                return at;
            }
        }
        return -1;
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
