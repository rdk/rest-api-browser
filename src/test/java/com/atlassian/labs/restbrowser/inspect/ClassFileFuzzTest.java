package com.atlassian.labs.restbrowser.inspect;

import org.junit.Test;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.function.Consumer;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * Truncated and mutated class files must never throw out of the class-file parser: every reader answers null or
 * an empty result for what it cannot read. Deterministic (fixed seed) and bounded in time.
 */
public class ClassFileFuzzTest {

    private static final long SEED = 20261214L;
    private static final int MUTATIONS_PER_CLASS = 400;
    private static final long TIME_BUDGET_MS = 20_000L;

    private static byte[] bytesOf(Class<?> cls) throws Exception {
        String path = cls.getName().replace('.', '/') + ".class";
        ClassLoader loader = cls.getClassLoader();
        try (InputStream in = loader == null ? ClassLoader.getSystemResourceAsStream(path) : loader.getResourceAsStream(path)) {
            assertNotNull(cls.getName(), in);
            return in.readAllBytes();
        }
    }

    private static final List<Consumer<byte[]>> READERS = List.of(
            ClassFileInspector::readBytecodeVersion,
            ClassFileInspector::constantPoolClasses,
            ClassFileInspector::readHierarchy,
            b -> ClassFileInspector.extractStringConstants(b, true),
            ClassFileInspector::extractMethodRefs,
            ClassFileInspector::readMethodOutlines,
            ClassFileInspector::readTypedReferences,
            ClassFileInspector::readEventListeners,
            b -> ClassFileInspector.collectReferencedClasses(ClassFileFuzzTest.class.getClassLoader(), "fuzz.Sample", b));

    private static void readAll(byte[] bytes, String what) {
        for (Consumer<byte[]> reader : READERS) {
            try {
                reader.accept(bytes);
            } catch (RuntimeException | StackOverflowError e) {
                AssertionError failure = new AssertionError(what + ": " + e);
                failure.initCause(e);
                throw failure;
            }
        }
    }

    @Test
    public void truncatedAndMutatedClassFilesNeverThrow() throws Exception {
        List<Class<?>> samples = List.of(ClassFileInspector.class, DtoSchemaInspector.class,
                SingleFlightLruCache.class, ManyNestedClasses.class, java.util.HashMap.class);
        Random random = new Random(SEED);
        long deadline = System.nanoTime() + TIME_BUDGET_MS * 1_000_000L;
        int checked = 0;
        for (Class<?> sample : samples) {
            byte[] original = bytesOf(sample);
            readAll(original, sample.getName());

            // Every prefix length near the start, then a spread of cut points across the file.
            List<Integer> cuts = new ArrayList<>();
            for (int n = 0; n < Math.min(64, original.length); n++) {
                cuts.add(n);
            }
            for (int i = 0; i < 64; i++) {
                cuts.add(random.nextInt(original.length));
            }
            for (int cut : cuts) {
                byte[] truncated = java.util.Arrays.copyOf(original, cut);
                readAll(truncated, sample.getName() + " cut at " + cut);
                checked++;
            }

            for (int i = 0; i < MUTATIONS_PER_CLASS; i++) {
                if (System.nanoTime() > deadline) {
                    fail("fuzzing exceeded " + TIME_BUDGET_MS + " ms after " + checked + " files");
                }
                byte[] mutated = original.clone();
                int changes = 1 + random.nextInt(8);
                StringBuilder where = new StringBuilder();
                for (int c = 0; c < changes; c++) {
                    int at = random.nextInt(mutated.length);
                    // Bias towards 0x00/0xFF, which turn counts and lengths into extremes.
                    int kind = random.nextInt(3);
                    mutated[at] = kind == 0 ? 0 : kind == 1 ? (byte) 0xFF : (byte) random.nextInt(256);
                    where.append(at).append(' ');
                }
                readAll(mutated, sample.getName() + " mutated at " + where);
                checked++;
            }
        }
        assertTrue("checked " + checked, checked > 2_000);
    }
}
