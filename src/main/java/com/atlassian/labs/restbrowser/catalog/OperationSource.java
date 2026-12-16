package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.labs.restbrowser.catalog.OperationDetails.Result;
import com.atlassian.labs.restbrowser.catalog.OperationTargetResolver.ResolvedOp;
import com.atlassian.labs.restbrowser.catalog.OperationTargetResolver.TargetResolution;
import com.atlassian.labs.restbrowser.catalog.SpecSource.SpecException;
import com.atlassian.labs.restbrowser.decompile.CfrEngine;
import com.atlassian.labs.restbrowser.decompile.DecompileRunner;
import com.atlassian.labs.restbrowser.decompile.DecompileRunner.DecompileTimeoutException;
import com.atlassian.labs.restbrowser.decompile.DecompilerEngine;
import com.atlassian.labs.restbrowser.decompile.DecompilerEngine.BytecodeInput;
import com.atlassian.labs.restbrowser.decompile.DecompilerEngine.DecompileOptions;
import com.atlassian.labs.restbrowser.decompile.DecompilerEngine.DecompileOutput;
import com.atlassian.labs.restbrowser.decompile.LineSlicer;
import com.atlassian.labs.restbrowser.decompile.LineSlicer.Slice;
import com.atlassian.labs.restbrowser.decompile.SourceMethodExtractor;
import com.atlassian.labs.restbrowser.decompile.VineflowerEngine;
import com.atlassian.labs.restbrowser.inspect.ClassFileInspector;
import com.atlassian.labs.restbrowser.inspect.ClassGraphTraverser.ResolvedClassInfo;
import com.atlassian.labs.restbrowser.inspect.SingleFlightLruCache;
import com.atlassian.labs.restbrowser.inspect.TypeProxyUnwrapper;
import com.atlassian.labs.restbrowser.inspect.osgi.ClassOrigin;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiClassResolver;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiImplementationFinder;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiImplementationFinder.ImplementationResult;
import com.atlassian.labs.restbrowser.inspect.osgi.OsgiImplementationFinder.OsgiServiceHit;
import com.atlassian.labs.restbrowser.json.Json;
import com.atlassian.plugin.Plugin;
import com.atlassian.plugin.PluginAccessor;
import org.osgi.framework.Bundle;
import org.springframework.beans.factory.DisposableBean;

import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

import static com.atlassian.labs.restbrowser.catalog.OperationTargetResolver.cleanMethodFilter;
import static com.atlassian.labs.restbrowser.catalog.OperationTargetResolver.disabledError;
import static com.atlassian.labs.restbrowser.catalog.OperationTargetResolver.error;
import static com.atlassian.labs.restbrowser.catalog.OperationTargetResolver.invalidTargetError;
import static java.util.Objects.requireNonNull;

/**
 * Facade for on-demand Java bytecode decompilation, class/OSGi/plugin metadata inspection, and code graph traversal.
 * <p>
 * Collaborates with {@link OperationTargetResolver}, {@link ClassMetadataSerializer}, and
 * {@link CodeInvestigationService}, maintains single-flight concurrency-bounded LRU caches, and honors
 * {@code -Drest.api.browser.decompile=false}.
 */
public class OperationSource implements DisposableBean {

    public static final String ENABLED_PROPERTY = "rest.api.browser.decompile";
    public static final String DECOMPILER_CFR = CfrEngine.DISPLAY_NAME;
    public static final String DECOMPILER_VINEFLOWER = VineflowerEngine.DISPLAY_NAME;
    public static final String DECOMPILER = DECOMPILER_VINEFLOWER;

    static final int MAX_CACHE = 96;
    static final int MAX_INSPECT_CACHE = 128;
    static final int MAX_SOURCE = DecompilerEngine.DEFAULT_MAX_SOURCE;
    private static final int MAX_CONCURRENT_DECOMPILES = 4;
    private static final long DECOMPILE_PERMIT_TIMEOUT_MS = 25_000L;
    /**
     * A whole class, not one method: Vineflower's own 30 s per-method limit could not stop anything on Java 21.
     * The deadline bounds how long a request waits, not what the decompiler uses: a worker that runs away inside one
     * method keeps running after it, on one core and with no limit on the memory it takes from the product's heap.
     * Only a decompiler in a process of its own could be stopped and capped; this one is not.
     */
    static final long DECOMPILE_DEADLINE_MS = 45_000L;
    private static final int MAX_METHOD_SUGGESTIONS = 50;

    public record BatchItem(String cls, long fromBundle, String opKey, String scope, String method, String decompiler,
                            boolean includeSource, boolean includeMeta, boolean includeSchema,
                            Integer startLine, Integer maxLines, boolean lineNumbers) {
    }

    public enum Engine {
        VINEFLOWER(VineflowerEngine.ID, DECOMPILER_VINEFLOWER, new VineflowerEngine()),
        CFR(CfrEngine.ID, DECOMPILER_CFR, new CfrEngine());

        final String id;
        final String label;
        final DecompilerEngine impl;

        Engine(String id, String label, DecompilerEngine impl) {
            this.id = id;
            this.label = label;
            this.impl = impl;
        }

        public static Engine parse(String raw) {
            if (raw != null && CfrEngine.ID.equalsIgnoreCase(raw.trim())) {
                return CFR;
            }
            return VINEFLOWER;
        }
    }

    private record CacheKey(String className, long bundleId, long bundleModified,
                            String scope, String methodName, int overloadParamCount, Engine engine) {
    }

    /**
     * What a decompile reads, whatever part of the class was asked for: the runner keeps one worker for it, so a
     * class that makes a decompiler run away takes one slot, not one for every method requested.
     */
    private record RunKey(String className, long bundleId, long bundleModified, Engine engine) {
    }

    record CachedOutput(String source, List<String> refs, int totalLines, List<String> warnings, int[] lineMap) {
        CachedOutput(String source, List<String> refs, int totalLines, List<String> warnings) {
            this(source, refs, totalLines, warnings, null);
        }
    }

    private record InspectKey(String className, long bundleId, long bundleModified, boolean compact, boolean outline) {
    }

    public record OperationSchemas(String requestSchemaJson, String requestExampleJson,
                                   String responseSchemaJson, String responseExampleJson) {
    }

    private final BooleanSupplier enabled;
    private final PluginAccessor pluginAccessor;
    private final ProductAdapter product;
    private final OperationTargetResolver targets;
    private final CodeInvestigationService investigations;

    private final DecompileRunner runner;
    /** Single flight per class only: the runner bounds the concurrency, and a waiter waits as long as a worker may. */
    private final SingleFlightLruCache<CacheKey, CachedOutput> cache;
    private final SingleFlightLruCache<InspectKey, String> inspectCache =
            new SingleFlightLruCache<>(MAX_INSPECT_CACHE, 8, DECOMPILE_PERMIT_TIMEOUT_MS);

    public OperationSource(ModuleDiscovery discovery, Supplier<JerseyModelSource> jersey) {
        this(discovery, jersey, null, null, () -> !"false".equalsIgnoreCase(System.getProperty(ENABLED_PROPERTY, "true")));
    }

    public OperationSource(ModuleDiscovery discovery, Supplier<JerseyModelSource> jersey,
                           PluginAccessor pluginAccessor, ProductAdapter product) {
        this(discovery, jersey, pluginAccessor, product,
                () -> !"false".equalsIgnoreCase(System.getProperty(ENABLED_PROPERTY, "true")));
    }

    OperationSource(ModuleDiscovery discovery, Supplier<JerseyModelSource> jersey, BooleanSupplier enabled) {
        this(discovery, jersey, null, null, enabled);
    }

    OperationSource(ModuleDiscovery discovery, Supplier<JerseyModelSource> jersey,
                    PluginAccessor pluginAccessor, ProductAdapter product, BooleanSupplier enabled) {
        this(discovery, jersey, pluginAccessor, product, enabled,
                new DecompileRunner(MAX_CONCURRENT_DECOMPILES, DECOMPILE_PERMIT_TIMEOUT_MS, DECOMPILE_DEADLINE_MS));
    }

    OperationSource(ModuleDiscovery discovery, Supplier<JerseyModelSource> jersey,
                    PluginAccessor pluginAccessor, ProductAdapter product, BooleanSupplier enabled,
                    DecompileRunner runner) {
        this.runner = requireNonNull(runner);
        this.cache = new SingleFlightLruCache<>(MAX_CACHE, 0,
                DECOMPILE_PERMIT_TIMEOUT_MS + runner.deadlineMs() + 5_000L);
        ModuleDiscovery reqDiscovery = requireNonNull(discovery);
        Supplier<JerseyModelSource> reqJersey = requireNonNull(jersey);
        this.pluginAccessor = pluginAccessor;
        this.product = product;
        this.enabled = requireNonNull(enabled);
        this.targets = new OperationTargetResolver(reqDiscovery, reqJersey, pluginAccessor);
        this.investigations = new CodeInvestigationService(this, targets, reqDiscovery, reqJersey, pluginAccessor);
    }

    public boolean isEnabled() {
        return enabled.getAsBoolean();
    }

    /**
     * The plugin is disabled, upgraded or uninstalled: the decompile workers are cancelled and no more start. One
     * left running would keep this bundle's class loader, and each restart of the plugin could add another.
     */
    @Override
    public void destroy() {
        runner.close();
    }

    // ---- decompilation

    public Result decompile(String key) {
        return decompile(key, null, -1, "method", VineflowerEngine.ID);
    }

    public Result decompile(String opKey, String classCandidates, long fromBundleId, String scope, String decompiler) {
        return decompile(opKey, classCandidates, fromBundleId, scope, decompiler, null, null, null, false);
    }

    public Result decompile(String opKey, String classCandidates, long fromBundleId, String scope, String decompiler,
                            String methodFilter, Integer startLine, Integer maxLines, boolean includeMeta) {
        return decompile(opKey, classCandidates, fromBundleId, scope, decompiler, methodFilter, startLine, maxLines,
                includeMeta, false);
    }

    public Result decompile(String opKey, String classCandidates, long fromBundleId, String scope, String decompiler,
                            String methodFilter, Integer startLine, Integer maxLines, boolean includeMeta,
                            boolean lineNumbers) {
        if (!enabled.getAsBoolean()) {
            return disabledError();
        }
        Engine engine = Engine.parse(decompiler);
        if (classCandidates != null && !classCandidates.isBlank()) {
            List<String> candidates = OsgiClassResolver.parseCandidates(classCandidates);
            if (candidates.isEmpty()) {
                return error(400, "invalid-class", "Pass a valid binary Java class name without '..'.");
            }
            List<ClassLoader> loaders = targets.loadersFor(opKey, fromBundleId);
            ResolvedClassInfo resolved = OsgiClassResolver.resolveFromCandidates(candidates, loaders);
            if (resolved == null) {
                return targets.classNotFoundResult(candidates.get(0), fromBundleId, loaders);
            }
            String targetMethod = cleanMethodFilter(methodFilter);
            String resolvedScope = ("method".equalsIgnoreCase(scope) && targetMethod != null) ? "method" : "class";
            return runAndFormat(opKey, resolved, resolvedScope, targetMethod, -1, engine,
                    startLine, maxLines, includeMeta, lineNumbers, true);
        }
        return decompileOp(opKey, scope, engine, methodFilter, startLine, maxLines, includeMeta, lineNumbers, false);
    }

    public Result decompileText(String opKey, String classCandidates, long fromBundleId, String scope,
                                String decompiler, String methodFilter, Integer startLine, Integer maxLines) {
        return decompileText(opKey, classCandidates, fromBundleId, scope, decompiler, methodFilter,
                startLine, maxLines, false);
    }

    public Result decompileText(String opKey, String classCandidates, long fromBundleId, String scope,
                                String decompiler, String methodFilter, Integer startLine, Integer maxLines,
                                boolean lineNumbers) {
        if (!enabled.getAsBoolean()) {
            return disabledError();
        }
        Engine engine = Engine.parse(decompiler);
        if (classCandidates != null && !classCandidates.isBlank()) {
            List<String> candidates = OsgiClassResolver.parseCandidates(classCandidates);
            if (candidates.isEmpty()) {
                return error(400, "invalid-class", "Pass a valid binary Java class name without '..'.");
            }
            List<ClassLoader> loaders = targets.loadersFor(opKey, fromBundleId);
            ResolvedClassInfo resolved = OsgiClassResolver.resolveFromCandidates(candidates, loaders);
            if (resolved == null) {
                return targets.classNotFoundResult(candidates.get(0), fromBundleId, loaders);
            }
            String targetMethod = cleanMethodFilter(methodFilter);
            String resolvedScope = ("method".equalsIgnoreCase(scope) && targetMethod != null) ? "method" : "class";
            return runAndFormatText(resolved, resolvedScope, targetMethod, -1, engine, startLine, maxLines, lineNumbers);
        }
        return decompileOp(opKey, scope, engine, methodFilter, startLine, maxLines, false, lineNumbers, true);
    }

    private Result decompileOp(String opKey, String scope, Engine engine, String methodFilter,
                               Integer startLine, Integer maxLines, boolean includeMeta, boolean lineNumbers,
                               boolean plainText) {
        if (opKey == null || opKey.isBlank()) {
            return error(400, "missing-op", "Pass ?op={operationKey} from /catalog/operations.");
        }
        ResolvedOp op;
        try {
            op = targets.resolveOperation(opKey);
        } catch (SpecException e) {
            return targets.specExceptionResult(opKey, e);
        }
        if (op.error() != null) {
            return op.error();
        }
        Method handling = op.handler().handling();
        boolean wholeClass = "class".equalsIgnoreCase(scope);
        String explicitMethod = cleanMethodFilter(methodFilter);
        String targetMethod = explicitMethod != null ? explicitMethod : handling.getName();
        int paramCount = explicitMethod != null && !explicitMethod.equals(handling.getName()) ? -1 : handling.getParameterCount();
        ResolvedClassInfo resolved = OsgiClassResolver.resolveLoaded(TypeProxyUnwrapper.targetClass(handling.getDeclaringClass()));
        if (resolved == null) {
            return error(404, "class-not-found");
        }
        String resolvedScope = wholeClass ? "class" : "method";
        return plainText
                ? runAndFormatText(resolved, resolvedScope, targetMethod, paramCount, engine, startLine, maxLines, lineNumbers)
                : runAndFormat(opKey, resolved, resolvedScope, targetMethod, paramCount, engine,
                        startLine, maxLines, includeMeta, lineNumbers, true);
    }

    Result decompileMethod(String key, Method method) {
        return decompileMethod(key, method, Engine.VINEFLOWER);
    }

    Result decompileMethod(String key, Method method, Engine engine) {
        ResolvedClassInfo resolved = OsgiClassResolver.resolveLoaded(TypeProxyUnwrapper.targetClass(method.getDeclaringClass()));
        if (resolved == null) {
            return error(404, "class-not-found");
        }
        return runAndFormat(key, resolved, "method", method.getName(), method.getParameterCount(), engine,
                null, null, false, false, true);
    }

    Result decompileClass(String key, Class<?> cls, Engine engine) {
        ResolvedClassInfo resolved = OsgiClassResolver.resolveLoaded(TypeProxyUnwrapper.targetClass(cls));
        if (resolved == null) {
            return error(404, "class-not-found");
        }
        return runAndFormat(key, resolved, "class", null, -1, engine, null, null, false, false, true);
    }

    private Result runAndFormatText(ResolvedClassInfo resolved, String scope, String methodName, int overloadParams,
                                    Engine engine, Integer startLine, Integer maxLines, boolean lineNumbers) {
        CachedOutput cached;
        try {
            cached = decompileCached(resolved, scope, methodName, overloadParams, engine, new long[1], new boolean[1], null);
        } catch (RuntimeException | LinkageError e) {
            return decompileError(e, engine);
        }
        if (methodMissing(resolved, scope, methodName, cached, overloadParams)) {
            return methodNotFound(resolved, methodName);
        }
        Slice slice = LineSlicer.slice(cached.source(), cached.totalLines(), startLine, maxLines);
        String body = lineNumbers ? LineSlicer.formatWithLineNumbers(slice.text(), slice.startLine()) : slice.text();
        return new Result(200, body);
    }

    Result runAndFormat(String key, ResolvedClassInfo resolved, String scope, String methodName,
                        int overloadParams, Engine engine, Integer startLine, Integer maxLines,
                        boolean includeMeta, boolean lineNumbers, boolean includeRefs) {
        long[] elapsed = new long[1];
        boolean[] fromCache = new boolean[1];
        CachedOutput cached;
        try {
            cached = decompileCached(resolved, scope, methodName, overloadParams, engine, elapsed, fromCache, null);
        } catch (RuntimeException | LinkageError e) {
            return decompileError(e, engine);
        }
        Slice slice = LineSlicer.slice(cached.source(), cached.totalLines(), startLine, maxLines);
        String text = lineNumbers ? LineSlicer.formatWithLineNumbers(slice.text(), slice.startLine()) : slice.text();
        // Compute methodLine dynamically for the requested method (never cached across sibling operations on scope=class)
        int methodLine = methodName != null && !methodName.isBlank()
                ? methodLineOf(cached.source(), methodName, overloadParams)
                : 0;
        String note = null;
        if ("method".equals(scope) && methodName != null && methodLine == 0) {
            if (!declaresMethod(resolved, methodName)) {
                return methodNotFound(resolved, methodName);
            }
            // The class has it, but it was not found in the decompiled text: say so instead of passing the class off as it.
            scope = "class";
            note = "Method " + methodName + " is in the class but was not located in the decompiled source;"
                    + " the whole class is shown.";
        }
        Json j = new Json().beginObject()
                .field("format", 1)
                .optional("key", key)
                .field("class", resolved.name())
                .optional("method", methodName)
                .field("scope", scope)
                .field("decompilerId", engine.id)
                .field("decompiler", engine.label)
                .field("bundleId", resolved.bundleId());
        ClassOrigin.write(j, ClassOrigin.of(resolved));
        j.field("totalLines", cached.totalLines())
                .field("startLine", slice.startLine())
                .field("endLine", slice.endLine())
                .field("truncated", slice.truncated());
        if (methodLine > 0) {
            j.field("methodLine", methodLine);
        }
        if ("class".equals(scope) && cached.lineMap() != null && cached.lineMap().length >= 2) {
            writeLineMap(j, cached.lineMap(), slice.startLine(), slice.endLine());
        }
        if (lineNumbers) {
            j.field("lineNumbers", true);
        }
        j.field("decompileMs", elapsed[0])
                .field("cached", fromCache[0])
                .optional("note", note)
                .field("source", text);
        if (!cached.warnings().isEmpty()) {
            j.strings("warnings", cached.warnings());
            j.field("decompilerFallback", engine == Engine.VINEFLOWER ? Engine.CFR.id : Engine.VINEFLOWER.id);
        }
        if (includeRefs) {
            j.strings("refs", cached.refs());
        } else {
            j.field("refCount", cached.refs().size());
        }
        if (includeMeta) {
            String metaJson;
            try {
                metaJson = buildClassInfoJson(resolved, new long[1], new boolean[1], cached.refs(), false, false);
            } catch (SingleFlightLruCache.CacheBusyException e) {
                metaJson = error(503, "inspect-busy").json();
            } catch (RuntimeException | LinkageError e) {
                metaJson = error(500, "inspect-failed").json();
            }
            j.name("meta").raw(metaJson);
        }
        j.endObject();
        return new Result(200, j.toString());
    }

    CachedOutput decompileCached(ResolvedClassInfo resolved, String scope, String methodName,
                                 int overloadParams, Engine engine, long[] elapsedMs, boolean[] fromCache,
                                 List<String> precomputedRefs) {
        boolean methodScope = "method".equals(scope);
        CacheKey cacheKey = new CacheKey(
                resolved.name(),
                resolved.bundleId(),
                resolved.bundleModified(),
                scope,
                methodScope ? methodName : null,
                methodScope ? overloadParams : -1,
                engine);
        RunKey runKey = new RunKey(resolved.name(), resolved.bundleId(), resolved.bundleModified(), engine);
        long t0 = System.nanoTime();
        CachedOutput out = cache.getOrCompute(cacheKey, () -> runner.run(runKey, engine, () -> {
            DecompileOptions opts = new DecompileOptions(methodScope ? methodName : null, overloadParams);
            DecompileOutput diag = runEngine(engine,
                    new BytecodeInput(resolved.name(), resolved.loader(), resolved.bytes()), opts);
            String text = diag.source();
            if (text == null || text.isBlank()) {
                throw new EmptyDecompileException(diag.warnings());
            }
            List<String> refs = precomputedRefs != null
                    ? precomputedRefs
                    : ClassFileInspector.collectReferencedClasses(resolved.loader(), resolved.name(), resolved.bytes());
            return new CachedOutput(text, refs, LineSlicer.countLines(text), diag.warnings(), diag.lineMap());
        }, late -> cache.put(cacheKey, late)), fromCache);
        elapsedMs[0] = fromCache[0] ? 0L : Math.max(1L, (System.nanoTime() - t0) / 1_000_000L);
        return out;
    }

    /** The engine call; a test overrides it with an engine that answers nothing or never finishes. */
    DecompileOutput runEngine(Engine engine, BytecodeInput input, DecompileOptions options) {
        return engine.impl.decompileWithDiagnostics(input, options);
    }

    /** The decompiler ran but produced no source: a failure of that engine on this class, not a missing class. */
    static final class EmptyDecompileException extends RuntimeException {
        private final List<String> warnings;

        EmptyDecompileException(List<String> warnings) {
            super("decompile-empty: the decompiler produced no source");
            this.warnings = warnings == null ? List.of() : List.copyOf(warnings);
        }

        List<String> warnings() {
            return warnings;
        }
    }

    static Result decompileError(Throwable e, Engine engine) {
        String other = engine == Engine.VINEFLOWER ? Engine.CFR.id : Engine.VINEFLOWER.id;
        if (e instanceof SingleFlightLruCache.CacheBusyException) {
            return error(503, "decompile-busy", "Other decompiles hold every slot open to decompiler=" + engine.id
                    + "; try again shortly, or try decompiler=" + other + ".");
        }
        if (e instanceof DecompileTimeoutException) {
            // CFR reads only the methods named; Vineflower reads the whole class whatever the scope.
            String otherHow = engine == Engine.VINEFLOWER
                    ? " (with scope=method it reads that method alone, should the whole class be too much)"
                    : "";
            return new Result(503, new Json().beginObject()
                    .field("error", "decompile-timeout")
                    .field("hint", "The decompiler did not finish in " + DECOMPILE_DEADLINE_MS / 1000
                            + " s and may still be running; until it ends, every request for this class with decompiler="
                            + engine.id + " gets this answer at once, and if it finishes after all, the same request"
                            + " is then answered from the cache. Try decompiler=" + other + otherHow
                            + ", or /code/class for the outline.")
                    .field("decompilerFallback", other)
                    .endObject().toString());
        }
        if (e instanceof EmptyDecompileException empty) {
            Json j = new Json().beginObject()
                    .field("error", "decompile-empty")
                    .field("hint", "The class was read, but the decompiler produced no source. Try decompiler=" + other + ".");
            if (!empty.warnings().isEmpty()) {
                j.strings("warnings", empty.warnings());
            }
            return new Result(500, j.field("decompilerFallback", other).endObject().toString());
        }
        return error(500, "decompile-failed", "Try decompiler=" + other + ".");
    }

    /** Whether the class or one of its nested classes declares {@code methodName} (a constructor by its simple name). */
    private static boolean declaresMethod(ResolvedClassInfo resolved, String methodName) {
        return declaredMethodNames(resolved, true).contains(methodName);
    }

    private static List<String> declaredMethodNames(ResolvedClassInfo resolved, boolean withNested) {
        java.util.LinkedHashSet<String> names = new java.util.LinkedHashSet<>();
        addMethodNames(resolved.name(), resolved.bytes(), names);
        if (withNested) {
            ClassFileInspector.collectNestedClassBytes(resolved.loader(), resolved.name(), resolved.bytes())
                    .classes().forEach((internal, bytes) -> addMethodNames(internal.replace('/', '.'), bytes, names));
        }
        return List.copyOf(names);
    }

    private static void addMethodNames(String className, byte[] bytes, Set<String> out) {
        String simple = className.substring(Math.max(className.lastIndexOf('.'), className.lastIndexOf('$')) + 1);
        for (ClassFileInspector.MethodOutline m : ClassFileInspector.readMethodOutlines(bytes)) {
            if ("<clinit>".equals(m.name())) {
                continue;
            }
            out.add("<init>".equals(m.name()) ? simple : m.name());
        }
    }

    /**
     * The method's header line in the source, or 0. This runs on the request thread: a line the header pattern cannot
     * read without overflowing the stack counts as "not found" and never fails the request.
     */
    private static int methodLineOf(String source, String methodName, int overloadParams) {
        try {
            return SourceMethodExtractor.findMethodLine(source, methodName, overloadParams);
        } catch (StackOverflowError e) {
            return 0;
        }
    }

    /** scope=method for a method that neither the source nor the bytecode has. */
    private static boolean methodMissing(ResolvedClassInfo resolved, String scope, String methodName,
                                         CachedOutput cached, int overloadParams) {
        return "method".equals(scope) && methodName != null
                && methodLineOf(cached.source(), methodName, overloadParams) == 0
                && !declaresMethod(resolved, methodName);
    }

    private static Result methodNotFound(ResolvedClassInfo resolved, String methodName) {
        List<String> names = declaredMethodNames(resolved, false);
        List<String> shown = names.size() > MAX_METHOD_SUGGESTIONS ? names.subList(0, MAX_METHOD_SUGGESTIONS) : names;
        return error(404, "method-not-found", "Class " + resolved.name() + " declares no method " + methodName
                + "; suggestions lists the methods it declares (a constructor by the class's simple name).", shown);
    }

    private static void writeLineMap(Json j, int[] lineMap, int startLine, int endLine) {
        boolean started = false;
        for (int i = 0; i + 1 < lineMap.length; i += 2) {
            int orig = lineMap[i];
            int decomp = lineMap[i + 1];
            if (decomp >= startLine && decomp <= endLine) {
                if (!started) {
                    j.name("lineMap").beginArray();
                    started = true;
                }
                j.value(orig).value(decomp);
            }
        }
        if (started) {
            j.endArray();
        }
    }

    // ---- class & plugin inspection

    public Result inspectClass(String opKey, String classCandidates, long fromBundleId) {
        return inspectClass(opKey, classCandidates, fromBundleId, false, false, false);
    }

    public Result inspectClass(String opKey, String classCandidates, long fromBundleId, boolean compact) {
        return inspectClass(opKey, classCandidates, fromBundleId, compact, false, false);
    }

    public Result inspectClass(String opKey, String classCandidates, long fromBundleId,
                               boolean compact, boolean outline, boolean includeImplementations) {
        if (!enabled.getAsBoolean()) {
            return disabledError();
        }
        TargetResolution target;
        try {
            target = targets.resolveTargetAndLoaders(opKey, classCandidates, fromBundleId);
        } catch (IllegalArgumentException e) {
            return invalidTargetError(e.getMessage());
        } catch (SpecException e) {
            return targets.specExceptionResult(opKey, e);
        }
        ResolvedClassInfo resolved = target.resolved();
        if (resolved == null) {
            return targets.classNotFoundResult(classCandidates, fromBundleId, target.loaders());
        }
        long[] elapsed = new long[1];
        boolean[] fromCache = new boolean[1];
        String body;
        try {
            body = buildClassInfoJson(resolved, elapsed, fromCache, null, compact, outline);
        } catch (SingleFlightLruCache.CacheBusyException e) {
            return error(503, "inspect-busy");
        } catch (RuntimeException | LinkageError e) {
            return error(500, "inspect-failed");
        }
        StringBuilder extra = new StringBuilder();
        Class<?> loaded = resolved.loaded();
        boolean abstractOrInterface = loaded != null
                && (loaded.isInterface() || Modifier.isAbstract(loaded.getModifiers()));
        if (abstractOrInterface || includeImplementations) {
            List<OsgiServiceHit> services = OsgiImplementationFinder.findServicesOnly(
                    resolved.name(), targets::pluginKeyForBundle);
            if (!services.isEmpty()) {
                extra.append(",\"osgiServices\":").append(ClassMetadataSerializer.serializeServices(services));
            }
            if (includeImplementations) {
                ImplementationResult ir = OsgiImplementationFinder.find(resolved.name(), resolved.loaded(),
                        resolved.bundleId(), null, null, false, 10, targets::pluginKeyForBundle,
                        this::userInstalled);
                extra.append(",\"implementations\":").append(ClassMetadataSerializer.serializeImplHits(ir.implementations()));
            }
            if (abstractOrInterface) {
                extra.append(",\"hint\":").append(Json.quote(
                        "Abstract/interface type; inspect implementations via GET /rest/restbrowser/1/code/implementations?class="
                                + resolved.name()));
            }
        }
        String enriched = body.substring(0, body.length() - 1)
                + extra
                + ",\"inspectMs\":" + elapsed[0] + ",\"cached\":" + fromCache[0] + "}";
        return new Result(200, enriched);
    }

    public Result inspectPlugin(String pluginKey) {
        return inspectPlugin(pluginKey, false);
    }

    public Result inspectPlugin(String pluginKey, boolean compact) {
        if (!enabled.getAsBoolean()) {
            return disabledError();
        }
        if (pluginKey == null || pluginKey.isBlank()) {
            return error(400, "missing-plugin", "Pass ?key={pluginKey}.");
        }
        if (pluginAccessor == null) {
            return error(404, "plugin-not-found");
        }
        long t0 = System.nanoTime();
        try {
            Plugin p = pluginAccessor.getPlugin(pluginKey.trim());
            if (p == null) {
                return error(404, "plugin-not-found");
            }
            Json j = new Json();
            AtlassianPluginInspector.writeStandalonePluginInspection(j, p, product, t0, compact);
            return new Result(200, j.toString());
        } catch (RuntimeException | LinkageError e) {
            return error(500, "inspect-failed");
        }
    }

    public Result listPlugins(String q, String origin, Boolean enabledFilter, int limit) {
        if (!enabled.getAsBoolean()) {
            return disabledError();
        }
        return PluginAndFilterInspector.listPlugins(pluginAccessor, product, q, origin, enabledFilter, limit);
    }

    public Result findServletFilters(String url, String pluginKey, String q, boolean includeRest, int limit) {
        if (!enabled.getAsBoolean()) {
            return disabledError();
        }
        return PluginAndFilterInspector.findServletFilters(pluginAccessor, product, url, pluginKey, q, includeRest, limit);
    }

    /** Whether a bundle is a user-installed app's: the bytecode scans read those first. */
    boolean userInstalled(Bundle b) {
        Plugin p = AtlassianPluginInspector.pluginForBundle(pluginAccessor, b);
        return p != null && product != null && "user".equals(product.origin(p));
    }

    String buildClassInfoJson(ResolvedClassInfo resolved, long[] elapsedMs, boolean[] fromCache,
                              List<String> precomputedRefs, boolean compact, boolean outline) {
        InspectKey key = new InspectKey(resolved.name(), resolved.bundleId(), resolved.bundleModified(), compact, outline);
        long t0 = System.nanoTime();
        String json = inspectCache.getOrCompute(key,
                () -> ClassMetadataSerializer.buildClassInfoUncached(
                        resolved, precomputedRefs, compact, outline, pluginAccessor, product),
                fromCache);
        elapsedMs[0] = fromCache[0] ? 0L : Math.max(1L, (System.nanoTime() - t0) / 1_000_000L);
        // the answer is kept while its bundle stays; the other bundles that carry the class may not
        return fromCache[0] ? ClassOrigin.withOrigin(json, ClassOrigin.of(resolved)) : json;
    }

    // ---- agent & code intelligence delegations

    public Result traverseGraph(String opKey, String classCandidates, long fromBundleId,
                                int rawDepth, int rawMaxNodes, boolean includeJdk, String packagePrefix,
                                boolean includeSources, String decompiler) {
        return traverseGraph(opKey, classCandidates, fromBundleId, rawDepth, rawMaxNodes, includeJdk, false,
                packagePrefix, includeSources, decompiler, null);
    }

    public Result traverseGraph(String opKey, String classCandidates, long fromBundleId,
                                int rawDepth, int rawMaxNodes, boolean includeJdk, boolean excludeLibraries,
                                String packagePrefix, boolean includeSources, String decompiler) {
        return traverseGraph(opKey, classCandidates, fromBundleId, rawDepth, rawMaxNodes, includeJdk, excludeLibraries,
                packagePrefix, includeSources, decompiler, null);
    }

    public Result traverseGraph(String opKey, String classCandidates, long fromBundleId,
                                int rawDepth, int rawMaxNodes, boolean includeJdk, boolean excludeLibraries,
                                String packagePrefix, boolean includeSources, String decompiler,
                                String edgeKindsFilter) {
        return investigations.traverseGraph(opKey, classCandidates, fromBundleId, rawDepth, rawMaxNodes,
                includeJdk, excludeLibraries, packagePrefix, includeSources, decompiler, edgeKindsFilter);
    }

    public Result searchClasses(String rawQuery, int rawLimit, Long bundleIdFilter) {
        return investigations.searchClasses(rawQuery, rawLimit, bundleIdFilter);
    }

    public Result operationBundle(String opKey, String scope, String decompiler, OperationDetails details) {
        return operationBundle(opKey, scope, decompiler, details, false, null, null, false);
    }

    public Result operationBundle(String opKey, String scope, String decompiler, OperationDetails details,
                                  boolean compact, Integer startLine, Integer maxLines, boolean lineNumbers) {
        return investigations.operationBundle(opKey, scope, decompiler, details, compact, startLine, maxLines, lineNumbers);
    }

    public Result batch(List<String> classes, long fromBundleId, String opKey, String decompiler,
                        boolean includeSource, boolean includeMeta, Integer maxLines) {
        if (!enabled.getAsBoolean()) {
            return disabledError();
        }
        if (classes == null || classes.isEmpty()) {
            return error(400, "missing-classes", "Pass \"classes\":[...] or \"items\":[...] in the JSON request body.");
        }
        List<BatchItem> items = new ArrayList<>(classes.size());
        for (String cls : classes) {
            items.add(new BatchItem(cls, fromBundleId, opKey, "class", null, decompiler,
                    includeSource, includeMeta, false, null, maxLines, false));
        }
        return batchItems(items);
    }

    public Result batchItems(List<BatchItem> rawItems) {
        return investigations.batchItems(rawItems);
    }

    public Result inspectSchema(String opKey, String classCandidates, long fromBundleId, int depth, boolean includeExample) {
        return investigations.inspectSchema(opKey, classCandidates, fromBundleId, depth, includeExample);
    }

    public Result findImplementations(String opKey, String classCandidates, long fromBundleId,
                                      Long bundleIdFilter, String pluginKeyFilter,
                                      boolean includeAbstract, int limit) {
        return investigations.findImplementations(opKey, classCandidates, fromBundleId, bundleIdFilter,
                pluginKeyFilter, includeAbstract, limit);
    }

    public Result grepBytecode(String rawQuery, boolean caseSensitive, boolean includeUtf8,
                               Long bundleIdFilter, String pluginKeyFilter, String packagePrefix, int limit) {
        return investigations.grepBytecode(rawQuery, caseSensitive, includeUtf8, bundleIdFilter,
                pluginKeyFilter, packagePrefix, limit);
    }

    public Result findCallers(String opKey, String classCandidates, String methodFilter, long fromBundleId,
                              Long bundleIdFilter, String pluginKeyFilter, String packagePrefix, int limit) {
        return investigations.findCallers(opKey, classCandidates, methodFilter, fromBundleId, bundleIdFilter,
                pluginKeyFilter, packagePrefix, limit);
    }

    /** The classes that listen for an event (annotated listener methods for it or a supertype, legacy listeners). */
    public Result findEventListeners(String opKey, String classCandidates, long fromBundleId, boolean includeSupertypes,
                                     Long bundleIdFilter, String pluginKeyFilter, String packagePrefix, int limit) {
        return investigations.findEventListeners(opKey, classCandidates, fromBundleId, includeSupertypes,
                bundleIdFilter, pluginKeyFilter, packagePrefix, limit);
    }

    /** One package across the framework: exporters and versions, importers, private copies, one bundle's view, classes. */
    public Result inspectPackage(String name, Long fromBundle, int limit) {
        return investigations.inspectPackage(name, fromBundle, limit);
    }

    public Result inspectResource(Long bundleId, String pluginKey, String path, String prefix,
                                  Integer startLine, Integer maxLines, boolean lineNumbers, int limit) {
        return investigations.readOrListResource(bundleId, pluginKey, path, prefix, startLine, maxLines, lineNumbers, limit, false);
    }

    public Result inspectResourceText(Long bundleId, String pluginKey, String path, String prefix,
                                      Integer startLine, Integer maxLines, boolean lineNumbers, int limit) {
        return investigations.readOrListResource(bundleId, pluginKey, path, prefix, startLine, maxLines, lineNumbers, limit, true);
    }

    public Map<String, OperationSchemas> moduleOperationSchemas(String moduleId, int depth, int maxOps) {
        return investigations.moduleOperationSchemas(moduleId, depth, maxOps);
    }

    public Result investigationContext(CatalogSnapshot snapshot, String opKey, String url, String method,
                                        int maxLines, int schemaDepth, boolean includeSchemas,
                                        boolean includeImplementations, boolean includeSource,
                                        boolean lineNumbers, String decompiler, OperationDetails details) {
        return investigations.investigationContext(snapshot, opKey, url, method, maxLines, schemaDepth,
                includeSchemas, includeImplementations, includeSource, lineNumbers, decompiler, details);
    }

    // ---- delegating hooks for unit tests

    static List<String> rankSimilarKeys(String target, List<String> candidates, int limit) {
        return OperationTargetResolver.rankSimilarKeys(target, candidates, limit);
    }

    static Class<?> targetClass(Class<?> cls) {
        return TypeProxyUnwrapper.targetClass(cls);
    }

    static List<String> parseCandidates(String raw) {
        return OsgiClassResolver.parseCandidates(raw);
    }

    static List<String> nestedVariants(String name) {
        return OsgiClassResolver.nestedVariants(name);
    }

    static String cleanSource(String raw) {
        return DecompilerEngine.cleanSource(raw, MAX_SOURCE);
    }

    static String extractMethod(String classSource, String methodName) {
        return SourceMethodExtractor.extractMethod(classSource, methodName);
    }

    static int findMethodLine(String source, String methodName) {
        return SourceMethodExtractor.findMethodLine(source, methodName);
    }

    static Set<String> constantPoolClasses(byte[] classBytes) {
        return ClassFileInspector.constantPoolClasses(classBytes);
    }
}
