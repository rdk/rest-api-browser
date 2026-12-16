package com.atlassian.labs.restbrowser.catalog;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

/**
 * Reads a JAX-RS path template such as {@code issue/{key: [^/]+}/comment/{id}}: the one place that knows where a
 * template variable starts and ends. A variable's regular expression may hold braces ({@code {id: [0-9]{3}}}) and
 * slashes ({@code [^/]+}), so a template is never split on {@code /} or scanned for {@code }} without counting braces.
 * Braces are counted the way Jersey counts them: a backslash before one changes nothing.
 */
public final class PathTemplate {

    /** Literal text, or a variable with its name and (possibly empty) regular expression. */
    public record Part(String literal, String name, String regex) {
        public boolean isVariable() {
            return name != null;
        }
    }

    private PathTemplate() {
    }

    /** The template's literal runs and variables, in order. An unclosed brace is read as literal text. */
    public static List<Part> parse(String template) {
        List<Part> parts = new ArrayList<>();
        if (template == null || template.isEmpty()) {
            return parts;
        }
        StringBuilder literal = new StringBuilder();
        int i = 0;
        while (i < template.length()) {
            char c = template.charAt(i);
            int close = c == '{' ? matchingBrace(template, i) : -1;
            if (close < 0) {
                literal.append(c);
                i++;
                continue;
            }
            if (literal.length() > 0) {
                parts.add(new Part(literal.toString(), null, null));
                literal.setLength(0);
            }
            String inner = template.substring(i + 1, close);
            int colon = inner.indexOf(':');
            String name = (colon < 0 ? inner : inner.substring(0, colon)).trim();
            String regex = colon < 0 ? "" : inner.substring(colon + 1).trim();
            parts.add(new Part(null, name, regex));
            i = close + 1;
        }
        if (literal.length() > 0) {
            parts.add(new Part(literal.toString(), null, null));
        }
        return parts;
    }

    /** The names of the template's variables, in order (empty names left out). */
    public static List<String> names(String template) {
        List<String> names = new ArrayList<>();
        for (Part p : parse(template)) {
            if (p.isVariable() && !p.name().isEmpty()) {
                names.add(p.name());
            }
        }
        return names;
    }

    /**
     * The template with every variable written as {@code {}}: the same for {@code {id}} and {@code {key: .+}}. It is
     * the path of an operation's key, so it gives every template what it always gave it, a broken one too: a closing
     * brace with none open is dropped, and an opening brace that nothing closes takes the rest ({@link #parse} reads
     * both as literal text).
     */
    public static String normalize(String template) {
        if (template == null) {
            return "";
        }
        StringBuilder out = new StringBuilder(template.length());
        int depth = 0;
        for (int i = 0; i < template.length(); i++) {
            char c = template.charAt(i);
            if (c == '{') {
                if (depth++ == 0) {
                    out.append("{}");
                }
            } else if (c == '}') {
                depth = Math.max(0, depth - 1);
            } else if (depth == 0) {
                out.append(c);
            }
        }
        return out.toString();
    }

    /** The template with every variable written as {@code {name}}, its regular expression dropped (OpenAPI paths). */
    public static String withoutRegex(String template) {
        return render(template, p -> "{" + p.name() + "}");
    }

    /** The template's segments: split on {@code /} outside variables, empty segments left out. */
    public static List<String> segments(String template) {
        List<String> out = new ArrayList<>();
        if (template == null) {
            return out;
        }
        StringBuilder seg = new StringBuilder();
        int depth = 0;
        for (int i = 0; i < template.length(); i++) {
            char c = template.charAt(i);
            if (c == '{' && (depth > 0 || matchingBrace(template, i) >= 0)) {
                depth++;
            } else if (c == '}' && depth > 0) {
                depth--;
            } else if (c == '/' && depth == 0) {
                if (seg.length() > 0) {
                    out.add(seg.toString());
                    seg.setLength(0);
                }
                continue;
            }
            seg.append(c);
        }
        if (seg.length() > 0) {
            out.add(seg.toString());
        }
        return out;
    }

    /** Whether a variable's regular expression matches any text, slashes included ({@code .*}, {@code .+}). */
    public static boolean matchesAnything(String regex) {
        String r = regex == null ? "" : regex.trim();
        return r.equals(".*") || r.equals(".+") || r.equals("(.*)") || r.equals("(.+)");
    }

    private static String render(String template, Function<Part, String> variable) {
        StringBuilder out = new StringBuilder();
        for (Part p : parse(template)) {
            out.append(p.isVariable() ? variable.apply(p) : p.literal());
        }
        return out.toString();
    }

    /** The index of the brace that closes the one at {@code open}, or -1. */
    static int matchingBrace(String s, int open) {
        int depth = 0;
        for (int i = open; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '{') {
                depth++;
            } else if (c == '}' && --depth == 0) {
                return i;
            }
        }
        return -1;
    }
}
