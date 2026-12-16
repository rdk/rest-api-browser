package com.atlassian.labs.restbrowser.decompile;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class SourceMethodExtractorAndSlicerTest {

    @Test
    public void bareCallDoesNotHijackAndInlineAnnotationAttributesAreExtracted() {
        String src = """
                package com.example;

                public class DemoResource {
                    public void caller(String id) {
                        get(id);
                    }

                    @Operation(
                        summary = "1) First sentence with ) paren",
                        description = "Second :) line"
                    )
                    @SuppressWarnings({"unchecked"})
                    public Response get(@Parameter(description = "id") String id, @Ann({"a", "b"}) AuditRecord record, @Schema(implementation = Foo.class) String ref) {
                        return Response.ok(id).build();
                    }

                    public int trailing() {
                        return 7;
                    }
                }
                """;

        int line = SourceMethodExtractor.findMethodLine(src, "get", 3);
        assertEquals(13, line);

        String extracted = SourceMethodExtractor.extractMethod(src, "get", 3);
        assertTrue("Extracted method must start at @Operation, got:\n" + extracted,
                extracted.contains("@Operation("));
        assertTrue("Must contain full method body:\n" + extracted,
                extracted.contains("return Response.ok(id).build();"));
        assertFalse("Must not prepend earlier caller() method:\n" + extracted,
                extracted.contains("caller("));
        assertFalse("Must not leak following method:\n" + extracted,
                extracted.contains("trailing()"));
    }

    @Test
    public void extractsConstructorsAndRespectsClassDeclarationsNamedLikeMethod() {
        String src = """
                package com.example;

                public record Thing(int x) {
                    public Thing(int x) {
                        this.x = x;
                    }
                }
                """;
        // Should locate constructor line 4, not record declaration line 3
        assertEquals(4, SourceMethodExtractor.findMethodLine(src, "Thing", 1));
        String ctor = SourceMethodExtractor.extractMethod(src, "Thing", 1);
        assertTrue(ctor.contains("this.x = x;"));
        assertFalse(ctor.contains("public record Thing"));
    }

    @Test
    public void multiLineCapitalizedHelperCallDoesNotFalseMatchPackagePrivateConstructor() {
        String src = """
                package com.example;

                public class Helper {
                    public void run() {
                        Helper(
                            "arg1",
                            "arg2"
                        );
                    }

                    Helper(String a, String b) {
                        System.out.println(a + b);
                    }

                    private static void Helper(String a, String b) {}
                }
                """;
        // Must skip the multi-line call Helper(\n "arg1",\n "arg2"\n); ending in ';' and match line 11
        assertEquals(11, SourceMethodExtractor.findMethodLine(src, "Helper", 2));
        String ctor = SourceMethodExtractor.extractMethod(src, "Helper", 2);
        assertTrue(ctor.contains("System.out.println(a + b);"));
        assertFalse(ctor.contains("\"arg1\""));
    }

    @Test
    public void ternariesAndWrappedCallArgumentsDoNotFalseMatchMethodDeclarations() {
        String src = """
                package com.example;

                public class ExprResource {
                    public String caller(boolean cond, String a, String x) {
                        String v =
                            cond ? get(x) : "fallback";
                        return combine(
                            a, get(x));
                    }

                    public Response get(String id) {
                        return Response.ok(id).build();
                    }
                }
                """;
        assertEquals(11, SourceMethodExtractor.findMethodLine(src, "get", 1));
        String extracted = SourceMethodExtractor.extractMethod(src, "get", 1);
        assertTrue(extracted.contains("return Response.ok(id).build();"));
        assertFalse(extracted.contains("cond ?"));
        assertFalse(extracted.contains("a, get(x)"));
    }

    @Test
    public void headerWithNestedAnnotationArgumentsOnTheSameLineIsFound() {
        String src = """
                public class Demo {
                    @Foo(a = @Bar("x")) public void m() {
                        return;
                    }

                    @Foo(a = @Bar(value = "y)", b = @Baz(1))) @Qux(')') public String n(int x) {
                        return "n";
                    }
                }
                """;
        assertEquals(2, SourceMethodExtractor.findMethodLine(src, "m"));
        String m = SourceMethodExtractor.extractMethod(src, "m");
        assertTrue(m, m != null && m.startsWith("@Foo(a = @Bar(\"x\")) public void m() {") && m.contains("return;"));
        assertEquals(6, SourceMethodExtractor.findMethodLine(src, "n", 1));
        String n = SourceMethodExtractor.extractMethod(src, "n", 1);
        assertTrue(n, n != null && n.contains("return \"n\";") && !n.contains("void m()"));
    }

    @Test
    public void anAnnotationLineOfThirtyThousandCharactersDoesNotOverflowTheStack() {
        // CFR prints an annotation on one line: Kotlin's @Metadata runs to thousands of characters.
        String longString = "x".repeat(30_000);
        String aboveTheClass = "@Metadata(mv={1, 9, 0}, d1={\"" + longString + "\"}, d2={\"a\", \"b\"})\n"
                + "public final class A {\n"
                + "    public void m() {\n"
                + "    }\n"
                + "}";
        assertEquals(3, SourceMethodExtractor.findMethodLine(aboveTheClass, "m"));
        assertEquals("public void m() {\n}", SourceMethodExtractor.extractMethod(aboveTheClass, "m"));
        assertEquals(0, SourceMethodExtractor.findMethodLine(aboveTheClass, "absent"));

        // The same on the header's own line, with nested annotations, parentheses in strings and escaped quotes.
        String nested = "@Foo(a = @Bar(value = \"y\\\")\", b = @Baz(" + "1, ".repeat(10_000) + "1)), c = \"" + longString
                + "\") @Qux('\\'') @Quux(')') ";
        String onTheHeader = "public class B {\n"
                + "    " + nested + "public String n(int x) {\n"
                + "        return \"n\";\n"
                + "    }\n"
                + "}";
        assertEquals(2, SourceMethodExtractor.findMethodLine(onTheHeader, "n", 1));
        String n = SourceMethodExtractor.extractMethod(onTheHeader, "n", 1);
        assertTrue(n != null && n.startsWith("@Foo(a = @Bar(") && n.endsWith("public String n(int x) {\n    return \"n\";\n}"));

        // A long list of type parameters is read the same way.
        String generic = "public class C {\n"
                + "    public <" + "T extends java.util.List<String>, ".repeat(3_000) + "U> U g() {\n"
                + "        return null;\n"
                + "    }\n"
                + "}";
        assertEquals(2, SourceMethodExtractor.findMethodLine(generic, "g", 0));
    }

    @Test
    public void lineSlicerClampsBoundsAndCountsTrailingLines() {
        LineSlicer.Slice s = LineSlicer.slice("a\nb\nc\nd", 4, 2, 2);
        assertEquals("b\nc", s.text());
        assertEquals(2, s.startLine());
        assertEquals(3, s.endLine());
        assertTrue(s.truncated());

        LineSlicer.Slice tail = LineSlicer.slice("a\nb", 2, 2, 5);
        assertEquals("b", tail.text());
        assertEquals(2, tail.startLine());
        assertEquals(2, tail.endLine());
        assertTrue(tail.truncated());
    }

    @Test
    public void lineSlicerStartPastTheEndIsEmptyNotTheLastLine() {
        LineSlicer.Slice past = LineSlicer.slice("a\nb", 2, 99, 5);
        assertEquals("", past.text());
        assertEquals(99, past.startLine());
        assertEquals(98, past.endLine());
        assertTrue(past.truncated());
        assertEquals("", LineSlicer.formatWithLineNumbers(past.text(), past.startLine()));

        LineSlicer.Slice justPast = LineSlicer.slice("a\nb", 2, 3, null);
        assertEquals("", justPast.text());
        assertEquals(3, justPast.startLine());
    }
}
