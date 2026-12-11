package com.atlassian.labs.restbrowser.log;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Reads whole lines of a growing log file from a byte offset, a bounded piece at a time, and follows a rollover.
 * <p>
 * The file a request started in is known by its {@link Identity}. When the file at the log's path is another one
 * (rolled over), the rest of the original is read from the sibling that still is it ({@code <name>.1} … {@code .9}),
 * then the new file from its start. An offset in the new file is passed back negative ({@code -(offset + 1)}), so the
 * next call knows which file it is in without any state kept here. When the caller also knows the new file's
 * identity, a second rollover is told too: the new file is then read to its end where it moved, and reading stops.
 */
public final class LogTail {

    /** How many rolled-over siblings ({@code .1} to {@code .N}) are searched for the original file. */
    static final int MAX_ROLLED = 9;
    /** How much of the file's start fingerprints it where the file system gives no file key (Windows). */
    static final int HEAD_BYTES = 256;

    /**
     * Lines read, each with the offset where it starts; {@code next} is where to read on (negative: in the file that
     * replaced the original); {@code caughtUp} when the current file was read to its end. {@code startsInNew}: the
     * starts are offsets in the file that replaced the original (pass them back with {@link #resumeAt}).
     * {@code rolledAgain}: that file was replaced too, and was read where it moved to.
     */
    public record Chunk(List<String> lines, long[] starts, long next, boolean caughtUp, boolean rotated,
                        boolean startsInNew, boolean rolledAgain) {

        Chunk(List<String> lines, long[] starts, long next, boolean caughtUp, boolean rotated) {
            this(lines, starts, next, caughtUp, rotated, false, false);
        }
    }

    /** The {@code after} that reads on from a line of this chunk that starts at {@code start}. */
    public static long resumeAt(Chunk chunk, long start) {
        return chunk.startsInNew() ? inNew(start) : start;
    }

    /**
     * Which file a log was: its file key where the file system has one (an inode on Linux), else a hash of its first
     * bytes (a rolled-over log starts with other lines). {@code headLength} 0 and no key: unknown.
     */
    public record Identity(Object fileKey, int headLength, int headHash) {

        /** The identity of the file at {@code file} now, or null when it cannot be read. */
        public static Identity of(Path file) {
            if (file == null) {
                return null;
            }
            try {
                Object key = Files.readAttributes(file, BasicFileAttributes.class).fileKey();
                byte[] head = head(file, HEAD_BYTES);
                return new Identity(key, head.length, Arrays.hashCode(head));
            } catch (IOException | RuntimeException e) {
                return null;
            }
        }

        /** Whether this can tell one file from another: a file key, or some of its first bytes. */
        public boolean known() {
            return fileKey != null || headLength > 0;
        }

        /** Whether {@code file} is this file; true when that cannot be told. */
        boolean sameAs(Path file) {
            try {
                if (fileKey != null) {
                    Object key = Files.readAttributes(file, BasicFileAttributes.class).fileKey();
                    if (key != null) {
                        return fileKey.equals(key);
                    }
                }
                if (headLength == 0) {
                    return true;
                }
                byte[] head = head(file, headLength);
                return head.length == headLength && Arrays.hashCode(head) == headHash;
            } catch (IOException | RuntimeException e) {
                return true;
            }
        }

        private static byte[] head(Path file, int max) throws IOException {
            try (FileChannel ch = FileChannel.open(file, StandardOpenOption.READ)) {
                ByteBuffer buf = ByteBuffer.allocate((int) Math.min(max, ch.size()));
                while (buf.hasRemaining() && ch.read(buf) > 0) {
                    // read on
                }
                return Arrays.copyOf(buf.array(), buf.position());
            }
        }
    }

    private LogTail() {
    }

    /** As {@link #read(Path, Identity, long, int)}, telling a rollover only by the file being shorter. */
    public static Chunk read(Path file, long after, int maxBytes) throws IOException {
        return read(file, null, null, after, maxBytes);
    }

    /** As {@link #read(Path, Identity, Identity, long, int)}, without the new file's identity. */
    public static Chunk read(Path file, Identity original, long after, int maxBytes) throws IOException {
        return read(file, original, null, after, maxBytes);
    }

    /**
     * The next piece of the log a request started in. {@code after} is an offset in the original file, or negative
     * ({@code -(offset + 1)}) in the file that replaced it, whose identity is {@code replacement} (null: unknown).
     */
    public static Chunk read(Path file, Identity original, Identity replacement, long after, int maxBytes)
            throws IOException {
        long size = Files.size(file);
        if (after < 0) {
            long from = -after - 1;
            if (replacement != null && replacement.known() && !replacement.sameAs(file)) {
                // rolled over again: the file that replaced the original is a sibling now; read it to its end there
                Path moved = sibling(file, replacement);
                long movedSize = moved == null ? -1 : Files.size(moved);
                if (from > movedSize) {
                    return new Chunk(List.of(), new long[0], after, true, true, true, true);
                }
                Chunk c = range(moved, from, movedSize, maxBytes, true);
                return new Chunk(c.lines(), c.starts(), inNew(c.next()), c.next() >= movedSize, true, true, true);
            }
            if (from > size) {
                from = 0;   // rolled over again (the new file's identity unknown): the newest file from its start
            }
            Chunk c = range(file, from, size, maxBytes, false);
            return new Chunk(c.lines(), c.starts(), inNew(c.next()), c.next() >= size, true, true, false);
        }
        boolean same = after <= size && (original == null || original.sameAs(file));
        if (same) {
            Chunk c = range(file, after, size, maxBytes, false);
            return new Chunk(c.lines(), c.starts(), c.next(), c.next() >= size, false);
        }
        Path old = rolledOver(file, original, after);
        if (old != null) {
            long oldSize = Files.size(old);
            // a rolled-over file is complete: its last line counts even without a line break
            Chunk c = range(old, after, oldSize, maxBytes, true);
            boolean oldDone = c.next() >= oldSize;
            return new Chunk(c.lines(), c.starts(), oldDone ? inNew(0) : c.next(), false, true);
        }
        // the original is gone: the current file from its start
        Chunk c = range(file, 0, size, maxBytes, false);
        return new Chunk(c.lines(), c.starts(), inNew(c.next()), c.next() >= size, true, true, false);
    }

    /** The rolled-over sibling ({@code .1} to {@code .N}) that is {@code identity}, or null. */
    private static Path sibling(Path file, Identity identity) {
        for (int i = 1; i <= MAX_ROLLED; i++) {
            Path sibling = file.resolveSibling(file.getFileName() + "." + i);
            if (Files.isRegularFile(sibling) && identity.sameAs(sibling)) {
                return sibling;
            }
        }
        return null;
    }

    private static long inNew(long offset) {
        return -offset - 1;
    }

    /** The sibling that is the original file, or (identity unknown) {@code <name>.1} when it is long enough. */
    static Path rolledOver(Path file, Identity original, long after) throws IOException {
        for (int i = 1; i <= MAX_ROLLED; i++) {
            Path sibling = file.resolveSibling(file.getFileName() + "." + i);
            if (!Files.isRegularFile(sibling)) {
                if (i == 1) {
                    return null;
                }
                break;
            }
            boolean known = original != null && (original.fileKey() != null || original.headLength() > 0);
            if (known ? original.sameAs(sibling) : i == 1) {
                return Files.size(sibling) >= after ? sibling : null;
            }
        }
        return null;
    }

    /**
     * The whole lines between {@code from} and {@code to} (at most {@code maxBytes} of them; one longer line in
     * pieces). In a {@code complete} file the last line counts without a line break.
     */
    static Chunk range(Path file, long from, long to, int maxBytes, boolean complete) throws IOException {
        long length = Math.min(to - from, maxBytes);
        if (length <= 0) {
            return new Chunk(List.of(), new long[0], from, true, false);
        }
        byte[] bytes = new byte[(int) length];
        try (FileChannel ch = FileChannel.open(file, StandardOpenOption.READ)) {
            ByteBuffer buf = ByteBuffer.wrap(bytes);
            long pos = from;
            while (buf.hasRemaining()) {
                int n = ch.read(buf, pos);
                if (n < 0) {
                    break;
                }
                pos += n;
            }
            length = pos - from;
        }
        int end = -1;
        for (int i = (int) length - 1; i >= 0; i--) {
            if (bytes[i] == '\n') {
                end = i + 1;
                break;
            }
        }
        boolean toTheEnd = from + length >= to;
        if (end < 0 || (complete && toTheEnd)) {
            // no line break: a line still being written (wait for it), one longer than maxBytes (taken in pieces), or
            // the end of a complete file
            if (end < 0 && !complete && to - from <= maxBytes) {
                return new Chunk(List.of(), new long[0], from, false, false);
            }
            end = (int) length;
        }
        List<String> lines = new ArrayList<>();
        List<Long> starts = new ArrayList<>();
        int lineStart = 0;
        for (int i = 0; i < end; i++) {
            if (bytes[i] == '\n' || i == end - 1) {
                int stop = bytes[i] == '\n' ? i : i + 1;
                int textEnd = stop > lineStart && bytes[stop - 1] == '\r' ? stop - 1 : stop;
                lines.add(new String(bytes, lineStart, textEnd - lineStart, StandardCharsets.UTF_8));
                starts.add(from + lineStart);
                lineStart = i + 1;
            }
        }
        long[] at = new long[starts.size()];
        for (int i = 0; i < at.length; i++) {
            at[i] = starts.get(i);
        }
        return new Chunk(lines, at, from + end, false, false);
    }
}
