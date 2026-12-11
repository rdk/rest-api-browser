package com.atlassian.labs.restbrowser.inspect.osgi;

import com.atlassian.event.api.EventListener;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector.ListenerScan;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiBytecodeScanner.ListenerMethodHit;
import org.junit.Assume;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import javax.tools.JavaCompiler;
import javax.tools.ToolProvider;
import java.io.IOException;
import java.io.InputStream;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class EventListenerScanTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    public interface Marker {
    }

    public static class BaseEvent implements Marker {
    }

    public static class SampleEvent extends BaseEvent {
    }

    public static class OtherEvent {
    }

    @Retention(RetentionPolicy.RUNTIME)
    @interface Nested {
        ElementType kind();

        String[] tags() default {"a", "b"};
    }

    /** An annotation with every kind of element value, before the listener annotation: the parser must skip it. */
    @Retention(RetentionPolicy.RUNTIME)
    @interface Noise {
        String value();

        int[] nums() default {};

        Nested nested() default @Nested(kind = ElementType.FIELD);

        Class<?> type() default Object.class;

        long big() default 1L;
    }

    @SuppressWarnings("unused")
    public static class Listeners {
        @EventListener
        public void onSample(SampleEvent e) {
        }

        @Noise(value = "x", nums = {1, 2}, nested = @Nested(kind = ElementType.TYPE, tags = {"c"}), type = String.class, big = 7L)
        @EventListener
        public void onBase(BaseEvent e) {
        }

        @org.springframework.context.event.EventListener(condition = "#e != null", classes = SampleEvent.class)
        public void onMarker(Marker e) {
        }

        @EventListener
        public void onOther(OtherEvent e) {
        }

        @EventListener
        public void onAnything(Object e) {
        }

        public void notAnnotated(SampleEvent e) {
        }

        @EventListener
        public void twoParameters(SampleEvent e, String s) {
        }

        @EventListener
        public void primitive(int i) {
        }
    }

    static byte[] bytesOf(Class<?> c) throws IOException {
        String path = "/" + c.getName().replace('.', '/') + ".class";
        try (InputStream in = c.getResourceAsStream(path)) {
            return in.readAllBytes();
        }
    }

    private static Set<String> described(List<ListenerMethodHit> hits) {
        return hits.stream().map(h -> h.method().substring(0, h.method().indexOf('(')) + " " + h.via() + " "
                + h.eventType().substring(h.eventType().lastIndexOf('$') + 1)).collect(Collectors.toSet());
    }

    @Test
    public void readsAnnotatedListenerMethodsWithOneObjectParameter() throws Exception {
        ListenerScan scan = ClassFileInspector.readEventListeners(bytesOf(Listeners.class));
        assertFalse(scan.legacy());
        Set<String> found = scan.methods().stream().map(m -> m.name() + " " + m.via() + " "
                + m.eventType().substring(m.eventType().lastIndexOf('.') + 1)).collect(Collectors.toSet());
        assertEquals(Set.of(
                "onSample atlassian-event EventListenerScanTest$SampleEvent",
                "onBase atlassian-event EventListenerScanTest$BaseEvent",
                "onMarker spring EventListenerScanTest$Marker",
                "onOther atlassian-event EventListenerScanTest$OtherEvent",
                "onAnything atlassian-event Object"), found);
    }

    @Test
    public void matchesListenersForTheEventAndItsSupertypes() throws Exception {
        String name = SampleEvent.class.getName();
        assertEquals(List.of(name, BaseEvent.class.getName(), "java.lang.Object", Marker.class.getName()),
                List.copyOf(OsgiBytecodeScanner.eventTypes(SampleEvent.class, name, true).keySet()));

        byte[] bytes = bytesOf(Listeners.class);
        List<ListenerMethodHit> all = OsgiBytecodeScanner.matchListeners(bytes,
                OsgiBytecodeScanner.eventTypes(SampleEvent.class, name, true).keySet());
        assertEquals(Set.of("onSample atlassian-event SampleEvent", "onBase atlassian-event BaseEvent",
                "onMarker spring Marker",
                "onAnything atlassian-event java.lang.Object"), described(all));

        List<ListenerMethodHit> exact = OsgiBytecodeScanner.matchListeners(bytes,
                OsgiBytecodeScanner.eventTypes(SampleEvent.class, name, false).keySet());
        assertEquals(Set.of("onSample atlassian-event SampleEvent"), described(exact));
        assertEquals("onSample(L" + name.replace('.', '/') + ";)V", exact.get(0).method());

        // a class that mentions no listener is skipped before it is parsed
        assertTrue(OsgiBytecodeScanner.matchListeners(bytesOf(SampleEvent.class), Set.of(name)).isEmpty());
        // unknown event class (loaded nowhere): its name alone
        assertEquals(List.of("com.example.Gone"), List.copyOf(OsgiBytecodeScanner.eventTypes(null, "com.example.Gone", true).keySet()));
    }

    @Test
    public void findsALegacyListenerThatNamesTheEventClass() throws Exception {
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        Assume.assumeNotNull(javac);
        Path src = tmp.newFolder("src").toPath();
        Path out = tmp.newFolder("out").toPath();
        Path api = Files.createDirectories(src.resolve("com/atlassian/event"));
        Files.writeString(api.resolve("EventListener.java"), "package com.atlassian.event;\n"
                + "public interface EventListener { void handleEvent(Object event); Class[] getHandledEventClasses(); }\n");
        Path pkg = Files.createDirectories(src.resolve("com/example/legacy"));
        String base = BaseEvent.class.getCanonicalName();
        // switches before the class literal: the instruction walk has to step over their padding and tables
        Files.writeString(pkg.resolve("OldListener.java"), "package com.example.legacy;\n"
                + "public class OldListener implements com.atlassian.event.EventListener {\n"
                + "  public void handleEvent(Object event) { }\n"
                + "  public Class[] getHandledEventClasses() { int k = hashCode();\n"
                + "    switch (k) { case 1: k = 7; break; case 2: k = 8; break; case 3: k = 9; break; default: k = 0; }\n"
                + "    switch (k) { case 1: k = 7; break; case 1000: k = 8; break; case 1000000: k = 9; break; default: k = 0; }\n"
                + "    return new Class[] { "
                + SampleEvent.class.getCanonicalName() + ".class }; }\n}\n");
        // the event's supertype only in a descriptor and a cast, and another event as the literal: not a listener of it
        Files.writeString(pkg.resolve("OtherListener.java"), "package com.example.legacy;\n"
                + "public class OtherListener implements com.atlassian.event.EventListener {\n"
                + "  public void handleEvent(Object event) { note((" + base + ") event); }\n"
                + "  void note(" + base + " e) { }\n"
                + "  public Class[] getHandledEventClasses() { return new Class[] { "
                + OtherEvent.class.getCanonicalName() + ".class }; }\n}\n");
        int rc = javac.run(null, null, null, "-d", out.toString(), "-cp", System.getProperty("java.class.path"),
                api.resolve("EventListener.java").toString(), pkg.resolve("OldListener.java").toString(),
                pkg.resolve("OtherListener.java").toString());
        assertEquals(0, rc);
        byte[] bytes = Files.readAllBytes(out.resolve("com/example/legacy/OldListener.class"));
        byte[] other = Files.readAllBytes(out.resolve("com/example/legacy/OtherListener.class"));
        Set<String> sampleTypes = OsgiBytecodeScanner.eventTypes(SampleEvent.class, SampleEvent.class.getName(), true).keySet();
        assertTrue(sampleTypes.contains(BaseEvent.class.getName()));
        assertTrue(OsgiBytecodeScanner.matchListeners(other, sampleTypes).isEmpty());
        assertEquals(Set.of(OtherEvent.class.getName()), ClassFileInspector.readEventListeners(other).classLiterals());
        assertEquals(1, OsgiBytecodeScanner.matchListeners(other, Set.of(OtherEvent.class.getName())).size());
        assertEquals(Set.of(SampleEvent.class.getName()), ClassFileInspector.readEventListeners(bytes).classLiterals());

        assertTrue(ClassFileInspector.readEventListeners(bytes).legacy());
        List<ListenerMethodHit> hits = OsgiBytecodeScanner.matchListeners(bytes,
                OsgiBytecodeScanner.eventTypes(SampleEvent.class, SampleEvent.class.getName(), true).keySet());
        assertEquals(1, hits.size());
        assertEquals("legacy", hits.get(0).via());
        assertEquals(SampleEvent.class.getName(), hits.get(0).eventType());
        assertTrue(OsgiBytecodeScanner.matchListeners(bytes, Set.of(OtherEvent.class.getName())).isEmpty());
    }
}
