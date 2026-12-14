package com.atlassian.labs.restbrowser.inspect;

import org.junit.Test;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

public class ClassFileDescriptorParserTest {

    private static List<String> classesOf(String signature) {
        Set<String> out = new LinkedHashSet<>();
        ClassFileDescriptorParser.extractSignatureOrDescriptorClasses(signature, out);
        return List.copyOf(out);
    }

    @Test
    public void readsNestedTypeArguments() {
        assertEquals(List.of("java.util.Map", "java.lang.String", "java.util.List", "com.example.Foo"),
                classesOf("Ljava/util/Map<Ljava/lang/String;Ljava/util/List<Lcom/example/Foo;>;>;"));
    }

    @Test
    public void readsWildcardsArraysAndTypeVariables() {
        assertEquals(List.of("java.util.List", "com.example.A", "com.example.B"),
                classesOf("Ljava/util/List<+Lcom/example/A;>;[Lcom/example/B;TT;"));
        assertEquals(List.of("java.lang.Object", "com.example.Baz", "java.util.Optional"),
                classesOf("<T:Ljava/lang/Object;>(TT;[Lcom/example/Baz;)Ljava/util/Optional<TT;>;"));
    }

    @Test
    public void readsParameterizedMemberTypes() {
        assertEquals(List.of("com.example.Outer", "com.example.Outer$Inner", "com.example.Bar"),
                classesOf("Lcom/example/Outer<TT;>.Inner<Lcom/example/Bar;>;"));
    }

    @Test
    public void ignoresProseInput() {
        assertEquals(List.of(), classesOf("Look at this/that;"));
    }

    @Test
    public void deeplyNestedSignatureEndsWithoutStackOverflow() {
        int levels = 9000;
        String signature = "Ljava/util/List<".repeat(levels) + "Lcom/example/Deep;" + ">;".repeat(levels);
        long t0 = System.nanoTime();
        List<String> classes = classesOf(signature);
        long ms = (System.nanoTime() - t0) / 1_000_000L;
        assertEquals("java.util.List", classes.get(0));
        // Type arguments past the depth cap are skipped, not parsed.
        assertTrue(classes.toString(), !classes.contains("com.example.Deep"));
        assertTrue("took " + ms + " ms", ms < 5_000);
        // Within the cap, nested arguments are still read.
        int within = ClassFileDescriptorParser.MAX_TYPE_ARGUMENT_DEPTH;
        assertTrue(classesOf("Ljava/util/List<".repeat(within) + "Lcom/example/Deep;" + ">;".repeat(within))
                .contains("com.example.Deep"));
    }

    @Test
    public void formatsMethodSignatures() {
        assertEquals("find(String, int[], Map): List",
                ClassFileDescriptorParser.formatMethodSignature("find",
                        "(Ljava/lang/String;[ILjava/util/Map;)Ljava/util/List;", "com.example.Repo"));
        assertEquals("Repo(Outer.Inner)",
                ClassFileDescriptorParser.formatMethodSignature("<init>", "(Lcom/example/Outer$Inner;)V",
                        "com.example.Repo"));
    }
}
