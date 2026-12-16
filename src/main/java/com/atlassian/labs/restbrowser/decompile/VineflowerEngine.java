package com.atlassian.labs.restbrowser.decompile;

import com.atlassian.labs.restbrowser.inspect.BytecodeReader;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector;
import org.jetbrains.java.decompiler.api.Decompiler;
import org.jetbrains.java.decompiler.main.DecompilerContext;
import org.jetbrains.java.decompiler.main.decompiler.CancelationManager;
import org.jetbrains.java.decompiler.main.extern.IContextSource;
import org.jetbrains.java.decompiler.main.extern.IFernflowerLogger;
import org.jetbrains.java.decompiler.main.extern.IFernflowerPreferences;
import org.jetbrains.java.decompiler.main.extern.IResultSaver;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.jar.Manifest;

/**
 * Thread-safe embedded Vineflower engine:
 * <ul>
 *     <li>Uses {@link IFernflowerPreferences#THREADS} ({@code "thread-count"}) instead of short {@code "thr"} to bypass
 *     Vineflower's unsynchronized {@code OptionParser.SHORT_TO_LONG_NAME_MAP} initialization race.</li>
 *     <li>Turns off Vineflower's own per-method time limit ({@link IFernflowerPreferences#MAX_PROCESSING_METHOD}): it
 *     runs each method on an extra thread and stops it with {@code Thread.stop()}, which throws on Java 21, so the
 *     method kept running. The whole class runs under {@link DecompileRunner}'s deadline instead, and a cancelled
 *     decompile stops at Vineflower's next cancellation check. Vineflower 1.12.0 has one, through
 *     {@link CancelationManager}, where it starts a method, and none inside a method: a method that makes it run
 *     away is not stopped, and its worker runs on after the deadline.</li>
 *     <li>Clears {@link DecompilerContext} in {@code finally} so OSGi classloaders are never pinned to Tomcat threads
 *     when builder initialization fails.</li>
 *     <li>Uses an {@link AtomicReference} sink and returns {@code null} on missing library entries.</li>
 * </ul>
 */
public final class VineflowerEngine implements DecompilerEngine {

    public static final String ID = "vineflower";
    public static final String DISPLAY_NAME = "Vineflower 1.12.0";
    /** 0 turns Vineflower's thread-per-method limit off; see the class comment. */
    private static final String MAX_METHOD_SECONDS = "0";

    static {
        try {
            org.jetbrains.java.decompiler.struct.attr.StructGeneralAttribute.init();
            org.jetbrains.java.decompiler.main.plugins.PluginSources.PLUGIN_SOURCES.clear();
            Field initField = org.jetbrains.java.decompiler.main.Init.class.getDeclaredField("initialized");
            initField.setAccessible(true);
            initField.setBoolean(null, true);
        } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) {
            // Fall back to default Vineflower initialization if internal fields change
        }
        try {
            // Vineflower's copy is embedded in this plugin, so this global checker is ours alone.
            CancelationManager.setCancelationChecker(VineflowerEngine::stopWhenCancelled);
        } catch (RuntimeException | LinkageError ignored) {
            // an older Vineflower without cancellation: the worker runs to its end, still holding its permit
        }
    }

    /**
     * Vineflower's cancellation check, called before each method on whichever thread decompiles (its own pool's):
     * the decompile it belongs to is found through the logger of the current Vineflower context.
     */
    static void stopWhenCancelled() {
        IFernflowerLogger logger;
        try {
            logger = DecompilerContext.getLogger();
        } catch (RuntimeException e) {
            return;
        }
        if (logger instanceof CancellableLogger own) {
            own.checkCancelled();
        }
    }

    /** Collects warnings, and stops the decompile it serves, where its next method starts, once that is cancelled. */
    static final class CancellableLogger extends IFernflowerLogger {
        private final List<String> warnings;
        private final BooleanSupplier cancelled;
        private volatile boolean stopped;

        CancellableLogger(List<String> warnings, BooleanSupplier cancelled) {
            this.warnings = warnings;
            this.cancelled = cancelled;
        }

        void checkCancelled() {
            if (cancelled.getAsBoolean()) {
                stopped = true;
                CancelationManager.cancel();
            }
        }

        /** Whether Vineflower was told to stop: if not, it ran to its end and wrote the whole class. */
        boolean stopped() {
            return stopped;
        }

        @Override
        public boolean accepts(Severity severity) {
            return severity == Severity.WARN || severity == Severity.ERROR;
        }

        @Override
        public void writeMessage(String message, Severity severity) {
            synchronized (warnings) {
                recordWarning(warnings, severity, message, null);
            }
        }

        @Override
        public void writeMessage(String message, Severity severity, Throwable t) {
            synchronized (warnings) {
                recordWarning(warnings, severity, message, t);
            }
        }

        @Override
        public void startMethod(String methodName) {
            checkCancelled();
        }
    }

    @Override
    public String id() {
        return ID;
    }

    @Override
    public String displayName() {
        return DISPLAY_NAME;
    }

    @Override
    public String decompile(BytecodeInput input, DecompileOptions options) {
        return decompileWithDiagnostics(input, options).source();
    }

    @Override
    public DecompileOutput decompileWithDiagnostics(BytecodeInput input, DecompileOptions options) {
        String className = input.className();
        ClassLoader loader = input.loader();
        byte[] classBytes = input.primaryBytes();
        String methodName = options == null ? null : options.methodName();
        int overloadParams = options == null ? -1 : options.overloadParamCount();
        List<String> capturedWarnings = new ArrayList<>();

        String internalBase = className.replace('.', '/');
        Map<String, byte[]> inputClasses = new LinkedHashMap<>();
        inputClasses.put(internalBase, classBytes);
        ClassFileInspector.NestedClasses nested = ClassFileInspector.collectNestedClassBytes(loader, className, classBytes);
        inputClasses.putAll(nested.classes());
        if (nested.truncated()) {
            capturedWarnings.add("The class has more than " + ClassFileInspector.MAX_NESTED_CLASSES
                    + " nested classes; only the first " + ClassFileInspector.MAX_NESTED_CLASSES
                    + " were decompiled with it, the others are missing from this source.");
        }

        AtomicReference<String> out = new AtomicReference<>();
        AtomicReference<int[]> outMapping = new AtomicReference<>();
        IContextSource sourceInput = new IContextSource() {
            @Override
            public String getName() {
                return "memory";
            }

            @Override
            public Entries getEntries() {
                List<Entry> list = new ArrayList<>(inputClasses.size());
                for (String base : inputClasses.keySet()) {
                    list.add(Entry.atBase(base));
                }
                return new Entries(list, List.of(), List.of());
            }

            @Override
            public byte[] getClassBytes(String path) {
                String base = path.endsWith(CLASS_SUFFIX)
                        ? path.substring(0, path.length() - CLASS_SUFFIX.length())
                        : path;
                byte[] b = inputClasses.get(base);
                if (b != null) {
                    return b;
                }
                String res = path.endsWith(CLASS_SUFFIX) ? path : path + CLASS_SUFFIX;
                return BytecodeReader.readWithFallback(loader, res);
            }

            @Override
            public InputStream getInputStream(String resource) {
                byte[] b = getClassBytes(resource);
                return b == null ? null : new ByteArrayInputStream(b);
            }

            @Override
            public IOutputSink createOutputSink(IResultSaver saver) {
                return new IOutputSink() {
                    @Override public void begin() {}
                    @Override public void acceptClass(String qualifiedName, String fileName, String content, int[] mapping) {
                        if (content != null) {
                            if (internalBase.equals(qualifiedName)) {
                                out.set(content);
                                outMapping.set(mapping);
                            } else if (out.compareAndSet(null, content)) {
                                outMapping.compareAndSet(null, mapping);
                            }
                        }
                    }
                    @Override public void acceptDirectory(String directory) {}
                    @Override public void acceptOther(String path) {}
                    @Override public void close() {}
                };
            }
        };

        IContextSource libs = new IContextSource() {
            @Override public String getName() { return "classpath"; }
            @Override public Entries getEntries() { return Entries.EMPTY; }
            @Override public boolean isLazy() { return true; }
            @Override public boolean hasClass(String path) {
                return BytecodeReader.exists(loader, path.endsWith(CLASS_SUFFIX) ? path : path + CLASS_SUFFIX);
            }
            @Override public byte[] getClassBytes(String path) {
                return BytecodeReader.readWithFallback(loader, path.endsWith(CLASS_SUFFIX) ? path : path + CLASS_SUFFIX);
            }
            @Override public InputStream getInputStream(String resource) {
                byte[] b = getClassBytes(resource);
                return b == null ? null : new ByteArrayInputStream(b);
            }
        };

        IResultSaver noOpSaver = new IResultSaver() {
            @Override public void saveFolder(String path) {}
            @Override public void copyFile(String source, String path, String entryName) {}
            @Override public void saveClassFile(String path, String qualifiedName, String entryName, String content, int[] mapping) {
                if (content != null) {
                    if (internalBase.equals(qualifiedName)) {
                        out.set(content);
                        outMapping.set(mapping);
                    } else if (out.compareAndSet(null, content)) {
                        outMapping.compareAndSet(null, mapping);
                    }
                }
            }
            @Override public void createArchive(String path, String archiveName, Manifest manifest) {}
            @Override public void saveDirEntry(String path, String archiveName, String entryName) {}
            @Override public void copyEntry(String source, String path, String archiveName, String entryName) {}
            @Override public void saveClassEntry(String path, String archiveName, String qualifiedName, String entryName, String content) {
                saveClassFile(path, qualifiedName, entryName, content, null);
            }
            @Override public void closeArchive(String path, String archiveName) {}
        };

        BooleanSupplier cancelled = DecompileRunner.cancellation();
        CancellableLogger warningLogger = new CancellableLogger(capturedWarnings, cancelled);

        try {
            Decompiler.builder()
                    .inputs(sourceInput)
                    .libraries(libs)
                    .output(noOpSaver)
                    .logger(warningLogger)
                    .option(IFernflowerPreferences.DECOMPILE_GENERIC_SIGNATURES, "1")
                    .option(IFernflowerPreferences.BYTECODE_SOURCE_MAPPING, "1")
                    .option(IFernflowerPreferences.INDENT_STRING, "    ")
                    .option(IFernflowerPreferences.INCLUDE_JAVA_RUNTIME, "0")
                    .option(IFernflowerPreferences.THREADS, "1")
                    .option(IFernflowerPreferences.MAX_PROCESSING_METHOD, MAX_METHOD_SECONDS)
                    .build()
                    .decompile();
        } catch (CancelationManager.CanceledException e) {
            throw new DecompileRunner.DecompileTimeoutException("decompile-timeout: Vineflower stopped at the deadline");
        } finally {
            DecompilerContext.setCurrentContext(null);
        }
        if (warningLogger.stopped()) {
            // Stopped part-way: Vineflower writes what it has, which is not this class's source. A cancel flag set
            // after its last check stopped nothing: that source is whole, and the runner keeps it though it is late.
            throw new DecompileRunner.DecompileTimeoutException("decompile-timeout: Vineflower stopped at the deadline");
        }

        String rawOut = out.get();
        String normalized = DecompilerEngine.cleanSource(rawOut, Integer.MAX_VALUE);
        if (normalized == null) {
            return new DecompileOutput(null, List.copyOf(capturedWarnings), null);
        }
        boolean extractedMethod = false;
        String result = normalized;
        if (methodName != null && !methodName.isBlank()) {
            String extracted = SourceMethodExtractor.extractMethod(normalized, methodName, overloadParams);
            if (extracted != null) {
                result = extracted;
                extractedMethod = true;
            }
        }
        String clean = DecompilerEngine.cleanSource(result, DEFAULT_MAX_SOURCE);
        for (String w : DecompilerEngine.detectSourceWarnings(clean)) {
            if (capturedWarnings.size() < 10 && !capturedWarnings.contains(w)) {
                capturedWarnings.add(w);
            }
        }
        int maxLines = LineSlicer.countLines(clean);
        int[] lineMap = extractedMethod ? null : normalizeLineMap(outMapping.get(), rawOut, maxLines);
        return new DecompileOutput(clean, List.copyOf(capturedWarnings), lineMap);
    }

    static int[] normalizeLineMap(int[] rawMapping, String rawSource, int maxDecompiledLine) {
        if (rawMapping == null || rawMapping.length < 2 || maxDecompiledLine <= 0) {
            return null;
        }
        int offset = DecompilerEngine.countLeadingNewlinesBeforeStrip(rawSource);
        TreeMap<Integer, Integer> byOriginal = new TreeMap<>();
        for (int i = 0; i + 1 < rawMapping.length; i += 2) {
            int orig = rawMapping[i];
            int decomp = rawMapping[i + 1] - offset;
            if (orig > 0 && decomp >= 1 && decomp <= maxDecompiledLine) {
                byOriginal.merge(orig, decomp, Math::min);
            }
        }
        if (byOriginal.isEmpty()) {
            return null;
        }
        int[] pairs = new int[byOriginal.size() * 2];
        int k = 0;
        for (Map.Entry<Integer, Integer> e : byOriginal.entrySet()) {
            pairs[k++] = e.getKey();
            pairs[k++] = e.getValue();
        }
        return pairs;
    }

    private static void recordWarning(List<String> out, IFernflowerLogger.Severity severity,
                                      String message, Throwable t) {
        if ((severity != IFernflowerLogger.Severity.WARN && severity != IFernflowerLogger.Severity.ERROR)
                || out.size() >= 10 || message == null || message.isBlank()) {
            return;
        }
        String line = message.trim();
        if (t != null && t.getClass() != null) {
            line = line + " (" + t.getClass().getSimpleName() + ")";
        }
        if (line.length() > 240) {
            line = line.substring(0, 240) + "…";
        }
        if (!out.contains(line)) {
            out.add(line);
        }
    }
}
