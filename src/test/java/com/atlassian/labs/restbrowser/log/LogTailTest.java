package com.atlassian.labs.restbrowser.log;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.List;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class LogTailTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private Path write(String name, String text) throws Exception {
        Path p = tmp.getRoot().toPath().resolve(name);
        Files.writeString(p, text, StandardCharsets.UTF_8);
        return p;
    }

    @Test
    public void readsWholeLinesFromAnOffsetAndLeavesAPartialLineForLater() throws Exception {
        Path log = write("app.log", "old line\r\nfirst\nsecond ž\nhalf");
        long from = "old line\r\n".length();
        LogTail.Chunk c = LogTail.read(log, from, 1024);
        assertEquals(List.of("first", "second ž"), c.lines());
        assertArrayEquals(new long[]{from, from + 6}, c.starts());
        assertEquals(Files.size(log) - 4, c.next());
        assertFalse(c.caughtUp());
        Files.writeString(log, " done\n", StandardOpenOption.APPEND);
        LogTail.Chunk d = LogTail.read(log, c.next(), 1024);
        assertEquals(List.of("half done"), d.lines());
        assertTrue(d.caughtUp());
    }

    @Test
    public void readsABoundedPieceAndGoesOnFromItsEnd() throws Exception {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 100; i++) {
            sb.append("line ").append(i).append('\n');
        }
        Path log = write("app.log", sb.toString());
        LogTail.Chunk c = LogTail.read(log, 0, 64);
        assertTrue(c.lines().size() < 100);
        assertFalse(c.caughtUp());
        int total = c.lines().size();
        long next = c.next();
        while (true) {
            LogTail.Chunk more = LogTail.read(log, next, 64);
            total += more.lines().size();
            next = more.next();
            if (more.caughtUp()) {
                break;
            }
        }
        assertEquals(100, total);
    }

    @Test
    public void takesALineLongerThanThePieceWhole() throws Exception {
        Path log = write("app.log", "x".repeat(200) + "\nshort\n");
        LogTail.Chunk c = LogTail.read(log, 0, 64);
        assertEquals(1, c.lines().size());
        assertEquals(64, c.lines().get(0).length());
        assertEquals(64, c.next());
    }

    @Test
    public void followsARolloverIntoTheOldFileThenTheNewOne() throws Exception {
        Path old = write("app.log.1", "a\nb\nc\nd\n");
        Path log = write("app.log", "e\n");
        LogTail.Chunk c = LogTail.read(log, 4, 1024);   // the request started at offset 4 of the file that rolled over
        assertTrue(c.rotated());
        assertEquals(List.of("c", "d"), c.lines());
        assertEquals(-1, c.next());   // offset 0 of the new file
        LogTail.Chunk d = LogTail.read(log, c.next(), 1024);
        assertEquals(List.of("e"), d.lines());
        assertTrue(d.caughtUp());
        assertEquals(-3, d.next());
        assertTrue(Files.exists(old));
    }

    @Test
    public void knowsTheOriginalFileByItsIdentityEvenWhenTheNewOneIsLongerAlready() throws Exception {
        Path log = write("app.log", "2026-12-11 10:00:00 one\n");
        LogTail.Identity original = LogTail.Identity.of(log);
        long start = Files.size(log);
        Files.writeString(log, "2026-12-11 10:00:01 mine\n", StandardOpenOption.APPEND);
        // rolled over, and the new file has already grown past the request's offset
        Files.move(log, log.resolveSibling("app.log.1"));
        write("app.log", "2026-12-11 10:05:00 later, much longer than the old start offset\n");
        assertTrue(Files.size(log) > start);
        LogTail.Chunk c = LogTail.read(log, original, start, 1024);
        assertTrue(c.rotated());
        assertEquals(List.of("2026-12-11 10:00:01 mine"), c.lines());
        assertEquals(-1, c.next());
        LogTail.Chunk d = LogTail.read(log, original, c.next(), 1024);
        assertEquals(List.of("2026-12-11 10:05:00 later, much longer than the old start offset"), d.lines());
        // without a rollover the identity matches and the file is read on as before
        Path other = write("other.log", "x\ny\n");
        assertEquals(List.of("y"), LogTail.read(other, LogTail.Identity.of(other), 2, 1024).lines());
    }

    @Test
    public void readsTheLastLineOfARolledOverFileWithoutALineBreak() throws Exception {
        write("app.log.1", "a\nb\nlast without break");
        Path log = write("app.log", "n");   // shorter than the offset: rolled over
        LogTail.Chunk c = LogTail.read(log, 2, 1024);
        assertEquals(List.of("b", "last without break"), c.lines());
        assertEquals(-1, c.next());
    }

    @Test
    public void saysWhichFileItsLinesStartInSoThatAHeldLineIsReadAgainFromTheRightFile() throws Exception {
        write("app.log.1", "aaaa\nbbbb\n");
        Path log = write("app.log", "c\nd\n");   // shorter than the offset: rolled over
        LogTail.Chunk old = LogTail.read(log, 5, 1024);
        assertEquals(List.of("bbbb"), old.lines());
        assertFalse(old.startsInNew());
        assertEquals(5, LogTail.resumeAt(old, old.starts()[0]));
        LogTail.Chunk now = LogTail.read(log, old.next(), 1024);
        assertTrue(now.startsInNew());
        assertEquals(List.of("c", "d"), now.lines());
        // holding "d" back: read it again at offset 2 of the new file, which is -3, not 2 of the original
        long again = LogTail.resumeAt(now, now.starts()[1]);
        assertEquals(-3, again);
        assertEquals(List.of("d"), LogTail.read(log, again, 1024).lines());
    }

    @Test
    public void finishesTheNewFileWhereItMovedWhenTheLogRollsOverASecondTime() throws Exception {
        Path log = write("app.log", "2026-12-11 10:00:00 first file\n");
        LogTail.Identity original = LogTail.Identity.of(log);
        Files.move(log, log.resolveSibling("app.log.1"));
        write("app.log", "2026-12-11 10:01:00 second file, one\n");
        LogTail.Identity replacement = LogTail.Identity.of(log);
        LogTail.Chunk c = LogTail.read(log, original, replacement, -1, 1024);
        assertEquals(List.of("2026-12-11 10:01:00 second file, one"), c.lines());
        Files.writeString(log, "2026-12-11 10:01:01 second file, two\n", StandardOpenOption.APPEND);
        // rolled over again: the second file is .1 now, and the newest has already grown past the offset
        Files.move(log.resolveSibling("app.log.1"), log.resolveSibling("app.log.2"));
        Files.move(log, log.resolveSibling("app.log.1"));
        write("app.log", "2026-12-11 10:02:00 third file, longer than where the second one was read to\n");
        LogTail.Chunk d = LogTail.read(log, original, replacement, c.next(), 1024);
        assertTrue(d.rolledAgain());
        assertTrue(d.caughtUp());
        assertTrue(d.startsInNew());
        assertEquals(List.of("2026-12-11 10:01:01 second file, two"), d.lines());
        // and nothing more after it
        LogTail.Chunk e = LogTail.read(log, original, replacement, d.next(), 1024);
        assertTrue(e.rolledAgain());
        assertTrue(e.lines().isEmpty());
        // without the second file's identity, the newest file would be read from the old offset, mid-line
        assertFalse(LogTail.read(log, original, c.next(), 1024).rolledAgain());
    }

    @Test
    public void startsTheNewestFileWhenItRolledOverAgain() throws Exception {
        Path log = write("app.log", "z\n");
        LogTail.Chunk c = LogTail.read(log, -50, 1024);   // offset 49 of a file that is now shorter
        assertEquals(List.of("z"), c.lines());
        assertTrue(c.caughtUp());
    }
}
