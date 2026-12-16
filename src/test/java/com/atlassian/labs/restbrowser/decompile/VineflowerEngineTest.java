package com.atlassian.labs.restbrowser.decompile;

import com.atlassian.labs.restbrowser.decompile.DecompilerEngine.BytecodeInput;
import com.atlassian.labs.restbrowser.decompile.DecompilerEngine.DecompileOptions;
import com.atlassian.labs.restbrowser.decompile.DecompilerEngine.DecompileOutput;
import org.junit.Test;

import java.io.InputStream;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class VineflowerEngineTest {

    public static class SampleTarget {
        public int compute(int a, int b) {
            int sum = a + b;
            if (sum > 10) {
                return sum * 2;
            }
            return sum + 1;
        }
    }

    @Test
    public void decompilesClassWithOriginalLineMapAndCleanSource() throws Exception {
        byte[] bytes;
        String res = SampleTarget.class.getName().replace('.', '/') + ".class";
        try (InputStream in = SampleTarget.class.getClassLoader().getResourceAsStream(res)) {
            assertNotNull(in);
            bytes = in.readAllBytes();
        }

        VineflowerEngine engine = new VineflowerEngine();
        DecompileOutput out = engine.decompileWithDiagnostics(
                new BytecodeInput(SampleTarget.class.getName(), SampleTarget.class.getClassLoader(), bytes),
                new DecompileOptions(null, -1));

        assertNotNull(out.source());
        assertFalse("Must not emit Lines mapping comments into Java source", out.source().contains("Lines mapping:"));
        int[] map = out.lineMap();
        assertNotNull("Expected bytecode-to-decompiled lineMap", map);
        assertTrue("Expected at least one line pair", map.length >= 2);
        assertEquals("lineMap must have even length", 0, map.length % 2);

        String[] lines = out.source().split("\n", -1);
        for (int i = 0; i < map.length; i += 2) {
            int orig = map[i];
            int decomp = map[i + 1];
            assertTrue("Original bytecode line must be positive: " + orig, orig > 0);
            assertTrue("Decompiled line must be in bounds 1.." + lines.length + ": " + decomp,
                    decomp >= 1 && decomp <= lines.length);
            if (i >= 2) {
                assertTrue("lineMap must be sorted by strictly increasing original line", map[i - 2] < orig);
            }
        }
    }

    @Test
    public void normalizeLineMapAccountsForLeadingBlankLinesAndKeepsMinDecompLine() {
        assertEquals(2, DecompilerEngine.countLeadingNewlinesBeforeStrip("\n \n  package a;\nclass X {}"));
        assertEquals(0, DecompilerEngine.countLeadingNewlinesBeforeStrip("package a;\n"));

        int[] raw = new int[]{30, 12, 10, 8, 30, 10, 40, 15, 0, 5, 50, 999};
        int[] normalized = VineflowerEngine.normalizeLineMap(raw, "\n\npackage a;\nclass X {}\n", 14);
        assertArrayEquals(new int[]{10, 6, 30, 8, 40, 13}, normalized);

        assertNull(VineflowerEngine.normalizeLineMap(null, "a", 10));
        assertNull(VineflowerEngine.normalizeLineMap(new int[]{0, 2}, "a", 10));
    }

    @Test
    public void methodScopeOmitsFullClassLineMap() throws Exception {
        byte[] bytes;
        String res = SampleTarget.class.getName().replace('.', '/') + ".class";
        try (InputStream in = SampleTarget.class.getClassLoader().getResourceAsStream(res)) {
            bytes = in.readAllBytes();
        }
        VineflowerEngine engine = new VineflowerEngine();
        DecompileOutput out = engine.decompileWithDiagnostics(
                new BytecodeInput(SampleTarget.class.getName(), SampleTarget.class.getClassLoader(), bytes),
                new DecompileOptions("compute", 2));
        assertNotNull(out.source());
        assertNull("Single-method extraction should omit full-class lineMap", out.lineMap());
    }

    @Test
    public void warnsWhenNestedClassesWereLeftOut() throws Exception {
        Class<?> many = com.atlassian.labs.restbrowser.inspect.ManyNestedClasses.class;
        byte[] bytes;
        try (InputStream in = many.getClassLoader().getResourceAsStream(many.getName().replace('.', '/') + ".class")) {
            bytes = in.readAllBytes();
        }
        DecompileOutput out = new VineflowerEngine().decompileWithDiagnostics(
                new BytecodeInput(many.getName(), many.getClassLoader(), bytes), new DecompileOptions(null, -1));
        assertNotNull(out.source());
        assertTrue(out.warnings().toString(), out.warnings().stream().anyMatch(w -> w.contains("nested classes")));
    }

    @Test
    public void aCancelledDecompileStopsAtVineflowersCancellationChecks() throws Exception {
        byte[] bytes;
        try (InputStream in = SampleTarget.class.getClassLoader()
                .getResourceAsStream(SampleTarget.class.getName().replace('.', '/') + ".class")) {
            bytes = in.readAllBytes();
        }
        BytecodeInput input = new BytecodeInput(SampleTarget.class.getName(), SampleTarget.class.getClassLoader(), bytes);
        Thread caller = Thread.currentThread();
        java.util.concurrent.atomic.AtomicInteger poolChecks = new java.util.concurrent.atomic.AtomicInteger();
        org.junit.Assert.assertThrows(DecompileRunner.DecompileTimeoutException.class,
                () -> DecompileRunner.withCancellation(() -> {
                            if (Thread.currentThread() != caller) {
                                poolChecks.incrementAndGet();
                            }
                            return true;
                        },
                        () -> new VineflowerEngine().decompileWithDiagnostics(input, new DecompileOptions(null, -1))));
        // Vineflower's own pool thread consulted this decompile's flag, so it stopped there, not just this thread.
        assertTrue("pool checks: " + poolChecks.get(), poolChecks.get() >= 1);

        // Not cancelled: the same class decompiles as usual.
        assertNotNull(DecompileRunner.withCancellation(() -> false,
                () -> new VineflowerEngine().decompileWithDiagnostics(input, new DecompileOptions(null, -1))).source());

        // Cancelled after Vineflower's last check (it has none inside a method): it was never told to stop, so what
        // it wrote is the whole class, and that is returned, not thrown away.
        java.util.function.BooleanSupplier setAfterTheLastCheck = () -> StackWalker.getInstance().walk(frames ->
                frames.noneMatch(f -> f.getClassName().startsWith("org.jetbrains.java.decompiler.")));
        DecompileOutput late = DecompileRunner.withCancellation(setAfterTheLastCheck,
                () -> new VineflowerEngine().decompileWithDiagnostics(input, new DecompileOptions(null, -1)));
        assertTrue(late.source(), late.source() != null && late.source().contains("compute(int a, int b)"));
    }
}
