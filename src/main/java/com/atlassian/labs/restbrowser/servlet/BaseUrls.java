package com.atlassian.labs.restbrowser.servlet;

import com.atlassian.sal.api.ApplicationProperties;
import com.atlassian.sal.api.UrlMode;

/** The product's base URL as the pages and resources use it: trimmed, without a trailing slash, never null. */
public final class BaseUrls {

    private BaseUrls() {
    }

    /** The relative base URL ({@code /jira}, or empty at the root): for anything the browser calls. */
    public static String relative(ApplicationProperties props) {
        return clean(props == null ? null : props.getBaseUrl(UrlMode.RELATIVE));
    }

    /** The canonical base URL, or empty when the product has none. */
    public static String canonical(ApplicationProperties props) {
        return clean(props == null ? null : props.getBaseUrl(UrlMode.CANONICAL));
    }

    /** The canonical base URL, else the relative one: for URLs handed to something outside the page (agents, specs). */
    public static String canonicalOrRelative(ApplicationProperties props) {
        String canonical = canonical(props);
        return canonical.isEmpty() ? relative(props) : canonical;
    }

    /** {@code s} trimmed, without trailing slashes; empty for null. */
    public static String stripTrailingSlashes(String s) {
        if (s == null) {
            return "";
        }
        String t = s.trim();
        int end = t.length();
        while (end > 0 && t.charAt(end - 1) == '/') {
            end--;
        }
        return t.substring(0, end);
    }

    private static String clean(String s) {
        return stripTrailingSlashes(s);
    }
}
