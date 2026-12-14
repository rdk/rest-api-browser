package com.atlassian.labs.restbrowser.decompile;

import com.atlassian.labs.restbrowser.decompile.DecompilerEngine.BytecodeInput;
import com.atlassian.labs.restbrowser.decompile.DecompilerEngine.DecompileOptions;
import com.atlassian.labs.restbrowser.decompile.DecompilerEngine.DecompileOutput;
import org.junit.Test;

import java.io.InputStream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

public class CfrEngineTest {

    @SuppressWarnings("unused")
    public static class Overloads {
        private final String prefix = "p";

        public Overloads() {
        }

        public Overloads(String seed) {
            System.out.print("ctor-body" + seed.length());
        }

        public String tag(int a) {
            return prefix + "one:" + a;
        }

        public String tag(int a, int b) {
            return prefix + "two:" + (a * b);
        }

        public static final class Nested {
            public String inside() {
                return "nested-body";
            }
        }
    }

    private static BytecodeInput input(Class<?> cls) throws Exception {
        try (InputStream in = cls.getClassLoader().getResourceAsStream(cls.getName().replace('.', '/') + ".class")) {
            assertNotNull(in);
            return new BytecodeInput(cls.getName(), cls.getClassLoader(), in.readAllBytes());
        }
    }

    private static DecompileOutput decompile(DecompilerEngine engine, String method, int params) throws Exception {
        return engine.decompileWithDiagnostics(input(Overloads.class), new DecompileOptions(method, params));
    }

    @Test
    public void decompilesAWholeClassWithoutTheCfrBanner() throws Exception {
        DecompileOutput out = decompile(new CfrEngine(), null, -1);
        assertNotNull(out.source());
        assertFalse(out.source(), out.source().contains("Decompiled with CFR"));
        assertTrue(out.source(), out.source().contains("Overloads {"));
        assertTrue(out.source(), out.source().contains("one:") && out.source().contains("two:"));
        assertTrue(out.warnings().isEmpty());
        assertEquals("cfr", new CfrEngine().id());
    }

    @Test
    public void methodScopePicksTheOverloadLikeVineflower() throws Exception {
        for (DecompilerEngine engine : new DecompilerEngine[]{new CfrEngine(), new VineflowerEngine()}) {
            String two = decompile(engine, "tag", 2).source();
            assertTrue(engine.id() + ":\n" + two, two.contains("two:"));
            assertFalse(engine.id() + ":\n" + two, two.contains("one:"));
            assertFalse(engine.id() + " keeps no class shell:\n" + two, two.contains("class "));

            String one = decompile(engine, "tag", 1).source();
            assertTrue(engine.id() + ":\n" + one, one.contains("one:") && !one.contains("two:"));

            // Without a parameter count, both engines give every overload.
            String all = decompile(engine, "tag", -1).source();
            assertTrue(engine.id() + ":\n" + all, all.contains("one:") && all.contains("two:"));
        }
    }

    @Test
    public void methodScopeFindsNestedClassMethods() throws Exception {
        for (DecompilerEngine engine : new DecompilerEngine[]{new CfrEngine(), new VineflowerEngine()}) {
            String inside = decompile(engine, "inside", 0).source();
            assertTrue(engine.id() + ":\n" + inside, inside.contains("nested-body") && !inside.contains("one:"));
        }
        // A nested class decompiled on its own is named Outer$Inner (Vineflower) or Outer.Inner (CFR), so its
        // constructors are not read as headers by their simple name: both engines answer the whole class then.
        for (DecompilerEngine engine : new DecompilerEngine[]{new CfrEngine(), new VineflowerEngine()}) {
            String ctor = decompile(engine, "Overloads", 1).source();
            assertTrue(engine.id() + ":\n" + ctor, ctor.contains("ctor-body") && ctor.contains("one:"));
        }
    }

    @Test
    public void aMethodThatDoesNotExistGivesTheWholeClassInBothEngines() throws Exception {
        for (DecompilerEngine engine : new DecompilerEngine[]{new CfrEngine(), new VineflowerEngine()}) {
            String src = decompile(engine, "noSuchMethod", -1).source();
            assertTrue(engine.id() + ":\n" + src, src.contains("one:") && src.contains("two:"));
            assertEquals(0, SourceMethodExtractor.findMethodLine(src, "noSuchMethod"));
        }
    }
}
