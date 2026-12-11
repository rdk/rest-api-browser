package com.atlassian.labs.restbrowser.log;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Supplier;

/**
 * Finds the product's application log on this node: the file named by the system property {@value #PROPERTY} when set,
 * else the product's usual place under its local home (Jira {@code log/atlassian-jira.log}, Confluence
 * {@code logs/atlassian-confluence.log}, and the other products' equivalents).
 */
public class LogFiles {

    public static final String PROPERTY = "rest.api.browser.log.file";

    private static final String[][] KNOWN = {
            {"jira", "log/atlassian-jira.log"},
            {"confluence", "logs/atlassian-confluence.log"},
            {"bitbucket", "log/atlassian-bitbucket.log"},
            {"bamboo", "logs/atlassian-bamboo.log"},
            {"crowd", "logs/atlassian-crowd.log"},
    };

    private final Supplier<String> productId;
    private final Supplier<String> localHome;

    public LogFiles(Supplier<String> productId, Supplier<String> localHome) {
        this.productId = productId;
        this.localHome = localHome;
    }

    /** The application log, or null when no readable one is found. */
    public Path applicationLog() {
        for (Path p : candidates()) {
            if (Files.isRegularFile(p) && Files.isReadable(p)) {
                return p;
            }
        }
        return null;
    }

    List<Path> candidates() {
        List<Path> out = new ArrayList<>();
        String override = System.getProperty(PROPERTY);
        if (override != null && !override.isBlank()) {
            out.add(Path.of(override.trim()));
        }
        String home = localHome.get();
        if (home == null || home.isBlank()) {
            return out;
        }
        Path root = Path.of(home);
        String product = productId.get() == null ? "" : productId.get().toLowerCase(Locale.ROOT);
        for (String[] known : KNOWN) {
            if (product.contains(known[0])) {
                out.add(root.resolve(known[1]));
            }
        }
        for (String[] known : KNOWN) {
            Path p = root.resolve(known[1]);
            if (!out.contains(p)) {
                out.add(p);
            }
        }
        return out;
    }

    /** The file's length, or -1 when it cannot be read. */
    public static long length(Path file) {
        if (file == null) {
            return -1;
        }
        try {
            return Files.size(file);
        } catch (IOException | RuntimeException e) {
            return -1;
        }
    }
}
