package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.event.api.EventListener;
import com.atlassian.event.api.EventPublisher;
import com.atlassian.labs.restbrowser.catalog.Model.ModuleEntry;
import com.atlassian.labs.restbrowser.catalog.Model.ModuleSpec;
import com.atlassian.labs.restbrowser.catalog.Model.Operation;
import com.atlassian.labs.restbrowser.catalog.Model.State;
import com.atlassian.labs.restbrowser.catalog.ModuleDiscovery.RestModule;
import com.atlassian.labs.restbrowser.catalog.SpecSource.SpecException;
import com.atlassian.labs.restbrowser.spring.ServletContextHolder;
import com.atlassian.plugin.event.events.PluginDisabledEvent;
import com.atlassian.plugin.event.events.PluginEnabledEvent;
import com.atlassian.plugin.event.events.PluginModuleDisabledEvent;
import com.atlassian.plugin.event.events.PluginModuleEnabledEvent;
import jakarta.servlet.ServletContext;
import org.slf4j.Logger;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.beans.factory.InitializingBean;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.Semaphore;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;

import static java.util.Objects.requireNonNull;
import static org.slf4j.LoggerFactory.getLogger;

/**
 * Builds and holds the catalog of this node's REST API.
 * <p>
 * Built on first use, never holding {@link RestModule} / {@code Plugin} / {@code ModuleDescriptor} references beyond a
 * single build or single-module read so uninstalled/reloaded plugin classloaders can be garbage-collected freely.
 */
public class CatalogService implements InitializingBean, DisposableBean {

    private static final Logger LOGGER = getLogger(CatalogService.class);

    static final long PUBLISH_EVERY_MS = 3_000;
    static final long PAUSE_BETWEEN_MODULES_MS = 10;
    static final long MODULE_TIMEOUT_MS = 30_000;
    static final long DEBOUNCE_MS = 3_000;
    static final long NOT_STARTABLE_TTL_MS = 30 * 60_000L;
    /** How often, at most, a read of the catalog looks for waiting modules that have started since (see sweep). */
    static final long SWEEP_EVERY_MS = 30_000;
    private static final long NEVER = Long.MIN_VALUE;
    /** How long the answer about a module that was waiting to start stands: it is not checked again before. */
    static final long START_AGAIN_MS = 5_000;
    static final long[] BUILD_RETRY_DELAYS_MS = { 2_000L, 5_000L, 15_000L };
    /** How long after the last retry failed the work it left is built once more: well beyond the retries. */
    static final long LATE_BUILD_MS = 5 * 60_000L;
    private static final int MAX_DESCRIBE_THREADS = 8;
    private static final int TASK_PENDING = 0;
    private static final int TASK_RUNNING = 1;
    private static final int TASK_DONE = 2;
    private static final int TASK_CANCELLED = 3;

    private final ModuleDiscovery discovery;
    private final List<SpecSource> sources;
    private final ProductAdapter product;
    private final EventPublisher eventPublisher;
    private final Supplier<String> ownVersion;
    private final ServletContextHolder contextHolder;

    private final AtomicReference<CatalogSnapshot> current = new AtomicReference<>();
    /**
     * Guards the first snapshot only. Never this object's monitor: discovery asks the plugin framework, which may be
     * disabling a plugin at that moment and calling into this service ({@link #destroy()}, an event that schedules
     * a build) with its own locks held.
     */
    private final Object firstSnapshotLock = new Object();
    private volatile boolean started;
    /** Results per module id; only touched by the build thread. Pre-serialized ops prevent O(N^2) rebuild churn. */
    private final Map<String, Built> built = new LinkedHashMap<>();
    /** Flagged calls that timed out while running; pruned alongside {@link #built}. */
    private final Map<String, AtomicInteger> stuck = new HashMap<>();
    /** Modules on this node that stayed unstarted even after a browser probe request, mapped to nanoTime() marked. */
    private final Map<String, Long> notStartable = new ConcurrentHashMap<>();
    private final Set<String> stalePlugins = new HashSet<>();
    private boolean rebuildAll;
    /**
     * A round changed what the catalog holds (a module gone, a module read) and has not published its last snapshot
     * yet; only touched by the build thread. It outlives a round that fails, so that the retry publishes even when it
     * finds nothing to read.
     */
    private boolean publishOwed;
    private final AtomicInteger consecutiveBuildFailures = new AtomicInteger();

    private volatile ScheduledExecutorService buildThread;
    private volatile ExecutorService describeThreads;
    private ScheduledFuture<?> pending;
    private boolean pendingImmediate;
    /** The pending build is the one late build after the retries were used up: if it fails, nothing follows it. */
    private boolean pendingLate;
    private volatile long debounceMs = DEBOUNCE_MS;
    private volatile long pauseBetweenModulesMs = PAUSE_BETWEEN_MODULES_MS;
    private volatile long[] buildRetryDelaysMs = BUILD_RETRY_DELAYS_MS;
    private volatile long lateBuildMs = LATE_BUILD_MS;
    private volatile long notStartableTtlMs = NOT_STARTABLE_TTL_MS;
    private volatile long sweepEveryMs = SWEEP_EVERY_MS;
    private volatile long startAgainMs = START_AGAIN_MS;
    /** System.nanoTime() from which a read of the catalog may queue the next sweep; {@link #NEVER} before the first. */
    private final AtomicLong nextSweepAt = new AtomicLong(NEVER);

    void setSweepEveryForTests(long sweepEveryMs) {
        this.sweepEveryMs = Math.max(0L, sweepEveryMs);
    }

    void setStartAgainForTests(long startAgainMs) {
        this.startAgainMs = Math.max(0L, startAgainMs);
    }

    void setLateBuildForTests(long lateBuildMs) {
        this.lateBuildMs = Math.max(0L, lateBuildMs);
    }

    void setTimingForTests(long debounceMs, long pauseBetweenModulesMs) {
        this.debounceMs = Math.max(0L, debounceMs);
        this.pauseBetweenModulesMs = Math.max(0L, pauseBetweenModulesMs);
    }

    void setTimingForTests(long debounceMs, long pauseBetweenModulesMs, long[] buildRetryDelaysMs, long notStartableTtlMs) {
        setTimingForTests(debounceMs, pauseBetweenModulesMs);
        this.buildRetryDelaysMs = buildRetryDelaysMs == null ? new long[0] : buildRetryDelaysMs.clone();
        this.notStartableTtlMs = Math.max(0L, notStartableTtlMs);
    }

    private record BuiltOp(Operation op, String json) {
    }

    private record Built(ModuleEntry entry, List<BuiltOp> operations) {
    }

    public enum StartOutcome {
        READ,
        STILL_NOT_STARTED,
        QUEUED,
        UNKNOWN,
        FAILED
    }

    public record Started(StartOutcome outcome, ModuleEntry entry) {
    }

    private final Map<String, Future<Started>> startedReads = new ConcurrentHashMap<>();

    /** The last answer about a module that was waiting to start, what the module was then, and when (nanoTime). */
    private record RecentStart(Built built, Started answer, long at) {
    }

    /** Per module id; only touched by the build thread, pruned alongside {@link #built}. */
    private final Map<String, RecentStart> recentStarts = new HashMap<>();
    private final Semaphore startWaiters = new Semaphore(4);

    public CatalogService(ModuleDiscovery discovery, List<SpecSource> sources, ProductAdapter product,
                          EventPublisher eventPublisher, Supplier<String> ownVersion) {
        this(discovery, sources, product, eventPublisher, ownVersion, new ServletContextHolder());
    }

    public CatalogService(ModuleDiscovery discovery, List<SpecSource> sources, ProductAdapter product,
                          EventPublisher eventPublisher, Supplier<String> ownVersion,
                          ServletContextHolder contextHolder) {
        this.discovery = requireNonNull(discovery);
        this.sources = List.copyOf(sources);
        this.product = requireNonNull(product);
        this.eventPublisher = eventPublisher;
        this.ownVersion = requireNonNull(ownVersion);
        this.contextHolder = requireNonNull(contextHolder);
    }

    @Override
    public void afterPropertiesSet() {
        buildThread = Executors.newSingleThreadScheduledExecutor(daemon("rest-api-browser-catalog"));
        describeThreads = new ThreadPoolExecutor(
                0, MAX_DESCRIBE_THREADS, 30L, TimeUnit.SECONDS,
                new SynchronousQueue<>(), numberedDaemon("rest-api-browser-describe"));
        if (eventPublisher != null) {
            eventPublisher.register(this);
        }
    }

    /**
     * Not synchronized: the plugin framework calls it while it disables this plugin, with its own locks held, and a
     * thread of this service may be waiting for those locks (discovery) while holding a lock of ours.
     */
    @Override
    public void destroy() {
        if (eventPublisher != null) {
            eventPublisher.unregister(this);
        }
        ScheduledExecutorService bt = buildThread;
        if (bt != null) {
            bt.shutdownNow();
        }
        startedReads.values().forEach(read -> read.cancel(false));
        ExecutorService dt = describeThreads;
        if (dt != null) {
            dt.shutdownNow();
        }
    }

    public JerseyModelSource jersey() {
        for (SpecSource source : sources) {
            if (source instanceof JerseyModelSource j) {
                return j;
            }
        }
        return null;
    }

    public ServletContext servletContext() {
        return contextHolder.get();
    }

    /** Returns the latest snapshot if a build has already started, or {@code null} without triggering one. */
    public CatalogSnapshot peek() {
        return current.get();
    }

    public CatalogSnapshot current(ServletContext context) {
        contextHolder.setIfAbsent(context);
        CatalogSnapshot snapshot = current.get();
        if (snapshot != null) {
            snapshot = expireNotStartable(snapshot);
            maybeSweep(snapshot);
            return snapshot;
        }
        synchronized (firstSnapshotLock) {
            snapshot = current.get();
            if (snapshot == null) {
                List<RestModule> modules = discovery.discover();
                List<ModuleEntry> entries = new ArrayList<>(modules.size());
                for (RestModule m : modules) {
                    entries.add(entry(m, null, State.pending, null, null, 0));
                }
                snapshot = CatalogSnapshot.of(entries, List.of(), false, 0, modules.size(), ownVersion.get());
                current.set(snapshot);
                started = true;
                schedule(0);
            }
            return snapshot;
        }
    }

    public void refresh(String moduleId) {
        consecutiveBuildFailures.set(0);
        synchronized (stalePlugins) {
            if (moduleId == null) {
                rebuildAll = true;
                notStartable.clear();
            } else {
                notStartable.remove(moduleId);
                stalePlugins.add("module:" + moduleId);
            }
            if (started) {
                current.updateAndGet(s -> s == null ? null : s.incomplete(ownVersion.get()));
            }
        }
        if (started) {
            schedule(0);
        }
    }

    /**
     * Reads one module that was waiting to start, on the build thread (discovery and the started check included, so a
     * request that repeats it costs nothing but a wait): {@link StartOutcome#STILL_NOT_STARTED} when it has not. Any
     * licensed user may ask, so asking is cheap: an answer stands for {@link #START_AGAIN_MS} unless a build reads
     * the module meanwhile, and a read that is only queued does not make the catalog incomplete.
     */
    public Started readStarted(String moduleId, long waitMs) {
        if (moduleId == null || moduleId.isBlank()) {
            return new Started(StartOutcome.UNKNOWN, null);
        }
        ScheduledExecutorService thread = buildThread;
        if (thread == null || thread.isShutdown()) {
            return new Started(StartOutcome.FAILED, null);
        }
        Future<Started> read;
        try {
            read = startedReads.computeIfAbsent(moduleId, id -> thread.submit(() -> readOne(id)));
        } catch (RejectedExecutionException e) {
            return new Started(StartOutcome.FAILED, null);
        }
        if (!startWaiters.tryAcquire()) {
            return new Started(StartOutcome.QUEUED, null);
        }
        try {
            return read.get(waitMs, TimeUnit.MILLISECONDS);
        } catch (CancellationException e) {
            return new Started(StartOutcome.FAILED, null);
        } catch (TimeoutException e) {
            return new Started(StartOutcome.QUEUED, null);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return new Started(StartOutcome.QUEUED, null);
        } catch (ExecutionException e) {
            LOGGER.warn("Reading the started module {} failed", moduleId, e.getCause());
            return new Started(StartOutcome.FAILED, null);
        } finally {
            startWaiters.release();
        }
    }

    /**
     * Runs on the build thread only. Always removes {@code moduleId} from {@link #startedReads} inside
     * {@code finally} — even if discovery or describe throws — so a later request is never handed a read that has ended.
     */
    private Started readOne(String moduleId) {
        List<RestModule> modules = null;
        boolean needRediscover = false;
        boolean answeredBefore = false;
        try {
            RecentStart recent = recentStarts.get(moduleId);
            if (recent != null && recent.built() == built.get(moduleId)
                    && System.nanoTime() - recent.at() < TimeUnit.MILLISECONDS.toNanos(startAgainMs)) {
                // asked a moment ago and not read by a build since: the same answer, with no discovery and no publish
                answeredBefore = true;
                return recent.answer();
            }
            modules = discovery.discover();
            RestModule fresh = findModule(modules, moduleId);
            if (fresh == null) {
                notStartable.remove(moduleId);
                return new Started(StartOutcome.UNKNOWN, null);
            }
            Built previous = built.get(moduleId);
            if (previous != null && !waitingToStart(previous.entry())) {
                return answered(moduleId, new Started(StartOutcome.READ, previous.entry()));
            }
            JerseyModelSource jersey = jersey();
            if (jersey != null && !jersey.started(fresh)) {
                markNotStartable(moduleId);
                return answered(moduleId, new Started(StartOutcome.STILL_NOT_STARTED, null));
            }
            notStartable.remove(moduleId);
            Built b = describe(fresh);
            if (Thread.currentThread().isInterrupted()) {
                return previous == null ? new Started(StartOutcome.UNKNOWN, null)
                        : new Started(StartOutcome.READ, previous.entry());
            }
            needRediscover = true;
            built.put(moduleId, b);
            if (!JerseyModelSource.NOT_STARTED.equals(b.entry().reason())) {
                notStartable.remove(moduleId);
            }
            return answered(moduleId, new Started(StartOutcome.READ, b.entry()));
        } finally {
            startedReads.remove(moduleId);
            if (!answeredBefore && !Thread.currentThread().isInterrupted()) {
                try {
                    CatalogSnapshot snap = current.get();
                    if (needRediscover || snap == null || !snap.complete()) {
                        List<RestModule> publishModules = needRediscover || modules == null ? discovery.discover() : modules;
                        publishDone(publishModules);
                    }
                } catch (RuntimeException | LinkageError e) {
                    LOGGER.warn("Publishing snapshot after reading started module {} failed", moduleId, e);
                }
            }
        }
    }

    /** Runs on the build thread only: keeps the answer for the callers of the next {@link #START_AGAIN_MS}. */
    private Started answered(String moduleId, Started answer) {
        recentStarts.put(moduleId, new RecentStart(built.get(moduleId), answer, System.nanoTime()));
        return answer;
    }

    /**
     * Queues a {@link #sweep()} when this snapshot is complete, has a module waiting to start, and the last sweep was
     * queued {@link #SWEEP_EVERY_MS} ago or more. Runs in the reader's thread, so it only looks at the snapshot.
     */
    private void maybeSweep(CatalogSnapshot snapshot) {
        if (!snapshot.complete()) {
            return;
        }
        long now = System.nanoTime();
        long due = nextSweepAt.get();
        if ((due != NEVER && now - due < 0) || !hasWaiting(snapshot) || jersey() == null) {
            return;
        }
        if (!nextSweepAt.compareAndSet(due, now + TimeUnit.MILLISECONDS.toNanos(sweepEveryMs))) {
            return; // another reader queued it
        }
        ScheduledExecutorService thread = buildThread;
        if (thread == null || thread.isShutdown()) {
            return;
        }
        try {
            thread.execute(this::sweep);
        } catch (RejectedExecutionException ignored) {
            // shut down meanwhile
        }
    }

    private static boolean hasWaiting(CatalogSnapshot snapshot) {
        for (ModuleEntry m : snapshot.modules()) {
            if (waitingToStart(m)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Runs on the build thread only. Reads the modules that were waiting to start and run now: on a node that has just
     * started, the product starts a module's REST application on the first request to it, and that request did not
     * come through this plugin. Skipped while a build or a refresh is queued: those read what they need.
     */
    private void sweep() {
        JerseyModelSource jersey = jersey();
        CatalogSnapshot snap = current.get();
        if (jersey == null || snap == null || !snap.complete() || moreQueued()) {
            return;
        }
        long t0 = System.nanoTime();
        List<RestModule> modules = discovery.discover();
        List<RestModule> running = new ArrayList<>();
        int waiting = 0;
        for (RestModule m : modules) {
            Built b = built.get(m.id());
            if (b != null && waitingToStart(b.entry())) {
                waiting++;
                if (jersey.started(m)) {
                    running.add(m);
                }
            }
        }
        long checkedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
        if (running.isEmpty()) {
            LOGGER.debug("None of the {} REST modules waiting to start runs yet (checked in {} ms)", waiting, checkedMs);
            return;
        }
        int read = 0;
        int stillWaiting = waiting;
        boolean changed = false;
        long lastPublish = System.currentTimeMillis();
        for (RestModule m : running) {
            if (Thread.currentThread().isInterrupted()) {
                return;
            }
            Built previous = built.get(m.id());
            Built b = describe(m);
            if (Thread.currentThread().isInterrupted()) {
                return;
            }
            built.put(m.id(), b);
            if (!JerseyModelSource.NOT_STARTED.equals(b.entry().reason())) {
                notStartable.remove(m.id());
            }
            if (b.entry().state() == State.ok) {
                read++;
            }
            if (!waitingToStart(b.entry())) {
                stillWaiting--;
            }
            changed |= previous == null || !previous.entry().equals(b.entry());
            if (changed && System.currentTimeMillis() - lastPublish >= PUBLISH_EVERY_MS) {
                publishDone(discovery.discover());
                lastPublish = System.currentTimeMillis();
            }
            pause();
        }
        if (changed) {
            publishDone(discovery.discover());
        }
        LOGGER.info("Read {} of the {} REST modules that were waiting to start and run now; {} still wait (checked in {} ms,"
                        + " {} ms in all)", read, running.size(), stillWaiting, checkedMs,
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0));
    }

    private static RestModule findModule(List<RestModule> modules, String id) {
        for (RestModule m : modules) {
            if (m.id().equals(id)) {
                return m;
            }
        }
        return null;
    }

    private static boolean waitingToStart(ModuleEntry e) {
        return e.state() == State.failed
                && (JerseyModelSource.NOT_STARTED.equals(e.reason())
                || JerseyModelSource.NOT_STARTABLE.equals(e.reason()));
    }

    private void markNotStartable(String moduleId) {
        // a repeat inside the mark's lifetime keeps the first time: asking again does not extend it
        if (!isNotStartable(moduleId)) {
            notStartable.put(moduleId, System.nanoTime());
        }
        String ver = ownVersion.get();
        current.updateAndGet(s -> s == null ? null
                : s.withModuleReason(moduleId, JerseyModelSource.NOT_STARTED, JerseyModelSource.NOT_STARTABLE, ver));
    }

    private boolean isNotStartable(String moduleId) {
        Long markedAt = notStartable.get(moduleId);
        if (markedAt == null) {
            return false;
        }
        long ttlMs = notStartableTtlMs;
        if (ttlMs <= 0 || TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - markedAt) >= ttlMs) {
            notStartable.remove(moduleId, markedAt);
            return false;
        }
        return true;
    }

    private CatalogSnapshot expireNotStartable(CatalogSnapshot snapshot) {
        if (notStartable.isEmpty()) {
            return snapshot;
        }
        List<String> expired = null;
        for (ModuleEntry m : snapshot.modules()) {
            if (m.state() == State.failed && JerseyModelSource.NOT_STARTABLE.equals(m.reason())
                    && !isNotStartable(m.id())) {
                if (expired == null) {
                    expired = new ArrayList<>();
                }
                expired.add(m.id());
            }
        }
        if (expired == null) {
            return snapshot;
        }
        final List<String> toRevert = expired;
        final String ver = ownVersion.get();
        return current.updateAndGet(cur -> {
            if (cur == null) {
                return null;
            }
            CatalogSnapshot updated = cur;
            for (String id : toRevert) {
                if (!isNotStartable(id)) {
                    updated = updated.withModuleReason(id, JerseyModelSource.NOT_STARTABLE,
                            JerseyModelSource.NOT_STARTED, ver);
                }
            }
            return updated;
        });
    }

    private void publishDone(List<RestModule> modules) {
        int done = 0;
        for (RestModule m : modules) {
            if (built.containsKey(m.id())) {
                done++;
            }
        }
        boolean all = done == modules.size();
        CatalogSnapshot snapshot = snapshotOf(modules, done, all);
        synchronized (stalePlugins) {
            if (!all || !moreQueued()) {
                current.set(snapshot);
                return;
            }
        }
        publish(modules, done, false);
    }

    /**
     * Whether a build has work queued. A queued read of a started module is not such work: any licensed user can queue
     * one, and it publishes by itself what it reads.
     */
    private boolean moreQueued() {
        synchronized (stalePlugins) {
            return rebuildAll || !stalePlugins.isEmpty();
        }
    }

    @EventListener
    public void onPluginEnabled(PluginEnabledEvent event) {
        stale(event.getPlugin().getKey());
    }

    @EventListener
    public void onPluginDisabled(PluginDisabledEvent event) {
        stale(event.getPlugin().getKey());
    }

    @EventListener
    public void onModuleEnabled(PluginModuleEnabledEvent event) {
        stale(event.getModule().getPluginKey());
    }

    @EventListener
    public void onModuleDisabled(PluginModuleDisabledEvent event) {
        stale(event.getModule().getPluginKey());
    }

    private void stale(String pluginKey) {
        if (!started || pluginKey == null) {
            return;
        }
        synchronized (stalePlugins) {
            stalePlugins.add(pluginKey);
        }
        schedule(debounceMs);
    }

    private synchronized void schedule(long delayMs) {
        ScheduledExecutorService bt = buildThread;
        if (bt == null || bt.isShutdown()) {
            return;
        }
        if (pending != null && !pending.isDone()) {
            if (delayMs > 0 && pendingImmediate) {
                return;
            }
            pending.cancel(false);
        }
        try {
            pendingImmediate = delayMs <= 0;
            pendingLate = false;
            pending = bt.schedule(this::build, delayMs, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException ignored) {
            pendingImmediate = false;
            // concurrent shutdown between check and schedule
        }
    }

    /**
     * Runs on the build thread only, after the retries were used up. The last failed round put its work back, and
     * queued work makes every publish incomplete: so it gets one more build, late, unless an event has scheduled one
     * already. That build is the last: when it fails too it puts nothing back and nothing follows it, so a failure that
     * stays does not build for ever.
     */
    private synchronized void scheduleLateBuild() {
        ScheduledExecutorService bt = buildThread;
        if (bt == null || bt.isShutdown() || (pending != null && !pending.isDone())) {
            return;
        }
        synchronized (stalePlugins) {
            if (!rebuildAll && stalePlugins.isEmpty() && !publishOwed) {
                return;
            }
        }
        try {
            pending = bt.schedule(this::build, lateBuildMs, TimeUnit.MILLISECONDS);
            pendingImmediate = false;
            pendingLate = true;
        } catch (RejectedExecutionException ignored) {
            // concurrent shutdown between check and schedule
        }
    }

    /** Runs on the build thread only. */
    void build() {
        boolean last;
        synchronized (this) {
            last = pendingLate;
            pending = null;
            pendingImmediate = false;
            pendingLate = false;
        }
        try {
            buildOnce(!last);
            consecutiveBuildFailures.set(0);
        } catch (Throwable e) {
            // Throwable: an Error escaping here (OutOfMemoryError while serializing a big catalog, StackOverflowError)
            // would be swallowed by the executor and leave the catalog "building" for good
            long[] delays = buildRetryDelaysMs;
            int attempt = last ? delays.length + 1 : consecutiveBuildFailures.incrementAndGet();
            if (attempt <= delays.length) {
                long delay = Math.max(0L, delays[attempt - 1]);
                LOGGER.warn("Building the REST API catalog failed (attempt {}/{}); retrying in {} ms",
                        attempt, delays.length, delay, e);
                schedule(delay);
            } else {
                if (last) {
                    LOGGER.warn("Building the REST API catalog failed again in its late build; nothing is built until a"
                            + " plugin event or a refresh", e);
                } else {
                    LOGGER.warn("Building the REST API catalog failed after {} retries; marking unread modules failed",
                            delays.length, e);
                }
                consecutiveBuildFailures.set(0);
                try {
                    publishBuildFailure(e);
                } catch (Throwable again) {
                    LOGGER.error("Publishing the failed REST API catalog failed too", again);
                }
                if (!last) {
                    scheduleLateBuild();
                }
            }
        }
    }

    /**
     * Takes the work queued so far, then builds it. The work is taken before the modules are discovered, so a plugin
     * event that comes in meanwhile is built by the next round from a fresh discovery. A build that fails puts the work
     * it took back for the retry: otherwise the retry would find nothing to do and publish stale modules as complete.
     * What a failed round had already done and not published (a removed module dropped) is kept by {@link #publishOwed}.
     * Without {@code putBack} (the late build, which nothing follows) a failed round's work is dropped: work left queued
     * with no build scheduled would make every later publish incomplete.
     */
    private void buildOnce(boolean putBack) {
        Set<String> stale;
        boolean all;
        synchronized (stalePlugins) {
            stale = new HashSet<>(stalePlugins);
            stalePlugins.clear();
            all = rebuildAll;
            rebuildAll = false;
        }
        List<String> left = new ArrayList<>();
        boolean[] planned = {false};
        try {
            buildOnce(stale, all, left, planned);
        } catch (Throwable e) {
            if (!putBack) {
                throw e;
            }
            synchronized (stalePlugins) {
                if (planned[0]) {
                    // the modules this round had still to read, each by itself
                    for (String id : left) {
                        stalePlugins.add("module:" + id);
                    }
                } else {
                    stalePlugins.addAll(stale);
                    rebuildAll |= all;
                }
            }
            throw e;
        }
    }

    /**
     * {@code left} receives the ids of the modules still to read, emptied as they are read; {@code planned[0]} says
     * that it holds this round's whole plan.
     */
    private void buildOnce(Set<String> stale, boolean all, List<String> left, boolean[] planned) {
        List<RestModule> modules = discovery.discover();
        CatalogSnapshot curSnap = current.get();
        boolean changed = all || curSnap == null || !curSnap.complete() || publishOwed;
        Set<String> present = new HashSet<>(modules.size() * 2);
        for (RestModule m : modules) {
            present.add(m.id());
        }
        changed |= built.keySet().removeIf(id -> !present.contains(id));
        stuck.keySet().removeIf(id -> !present.contains(id));
        notStartable.keySet().removeIf(id -> !present.contains(id));
        recentStarts.keySet().removeIf(id -> !present.contains(id));

        List<RestModule> todo = new ArrayList<>();
        for (RestModule m : modules) {
            Built b = built.get(m.id());
            if (all || b == null || stale.contains(m.pluginKey()) || stale.contains("module:" + m.id())) {
                notStartable.remove(m.id());
                todo.add(m);
            }
        }
        for (RestModule m : todo) {
            left.add(m.id());
        }
        planned[0] = true;
        if (todo.isEmpty() && !changed) {
            return;
        }
        publishOwed = true;
        long lastPublish = System.currentTimeMillis();
        int done = modules.size() - todo.size();
        if (!todo.isEmpty()) {
            publish(modules, done, false);
        }
        for (RestModule m : todo) {
            if (Thread.currentThread().isInterrupted()) {
                return;
            }
            Built b = describe(m);
            if (Thread.currentThread().isInterrupted()) {
                return;
            }
            built.put(m.id(), b);
            left.remove(m.id());
            done++;
            if (System.currentTimeMillis() - lastPublish >= PUBLISH_EVERY_MS) {
                publish(modules, done, false);
                lastPublish = System.currentTimeMillis();
            }
            pause();
        }
        if (Thread.currentThread().isInterrupted()) {
            return;
        }
        publishDone(modules);
        publishOwed = false;
    }

    private void publishBuildFailure(Throwable failure) {
        String errText = "Catalog build failed: " + failure;
        List<RestModule> modules = null;
        try {
            modules = discovery.discover();
        } catch (RuntimeException | LinkageError ignored) {
            // Fall back to the modules already in the current snapshot
        }
        if (modules != null) {
            for (RestModule m : modules) {
                if (!built.containsKey(m.id())) {
                    built.put(m.id(), failed(m, null, "error", errText));
                }
            }
            publish(modules, modules.size(), true);
            return;
        }
        CatalogSnapshot prev = current.get();
        if (prev == null) {
            current.set(CatalogSnapshot.of(List.of(), List.of(), true, 0, 0, ownVersion.get()));
            return;
        }
        List<ModuleEntry> entries = new ArrayList<>(prev.modules().size());
        List<BuiltOp> allOps = new ArrayList<>();
        for (ModuleEntry m : prev.modules()) {
            Built b = built.get(m.id());
            if (b != null) {
                ModuleEntry entry = b.entry();
                if (waitingToStart(entry) && isNotStartable(m.id())) {
                    entry = entry.withReason(JerseyModelSource.NOT_STARTABLE);
                }
                entries.add(entry);
                allOps.addAll(b.operations());
            } else if (m.state() == State.pending) {
                entries.add(new ModuleEntry(m.id(), m.path(), m.origin(), m.stability(), m.source(),
                        State.failed, "error", errText, 0, m.pluginKey(), m.pluginName(), m.pluginVersion()));
            } else {
                entries.add(m);
            }
        }
        allOps.sort(Comparator.comparing(bo -> bo.op().key()));
        List<Operation> opsList = new ArrayList<>(allOps.size());
        List<String> jsonList = new ArrayList<>(allOps.size());
        for (BuiltOp bo : allOps) {
            opsList.add(bo.op());
            jsonList.add(bo.json());
        }
        current.set(CatalogSnapshot.ofPreserialized(
                entries, opsList, jsonList, true, entries.size(), entries.size(), ownVersion.get()));
    }

    private Built describe(RestModule module) {
        String origin = product.origin(module.plugin());
        if (product.excluded(module)) {
            return failed(module, origin, "excluded",
                    "Not described: an API for applications with Crowd application credentials, not for users");
        }
        AtomicInteger previous = stuck.get(module.id());
        if (previous != null) {
            if (previous.get() == TASK_RUNNING) {
                return failed(module, origin, "busy", "An earlier attempt is still running");
            }
            stuck.remove(module.id());
        }
        ExecutorService executor = describeThreads;
        if (executor == null || executor.isShutdown()) {
            return failed(module, origin, "interrupted", "The build was stopped");
        }
        String reason = module.restV2() ? "no-source" : "rest-v1";
        String error = "No source describes this module";
        for (SpecSource source : sources) {
            AtomicInteger state = new AtomicInteger(TASK_PENDING);
            Future<Optional<ModuleSpec>> future;
            try {
                future = executor.submit(() -> {
                    if (!state.compareAndSet(TASK_PENDING, TASK_RUNNING)) {
                        return Optional.empty();
                    }
                    try {
                        return source.describe(module);
                    } finally {
                        state.set(TASK_DONE);
                    }
                });
            } catch (RejectedExecutionException e) {
                if (executor.isShutdown()) {
                    return failed(module, origin, "interrupted", "The build was stopped");
                }
                return failed(module, origin, "busy", "Too many modules are currently timing out");
            }
            try {
                Optional<ModuleSpec> spec = future.get(MODULE_TIMEOUT_MS, TimeUnit.MILLISECONDS);
                if (spec.isPresent()) {
                    List<Operation> ops = OperationKeys.assign(module.id(), spec.get().operations());
                    List<BuiltOp> serialized = new ArrayList<>(ops.size());
                    for (Operation op : ops) {
                        serialized.add(new BuiltOp(op, CatalogSnapshot.serializeOperation(op)));
                    }
                    return new Built(entry(module, origin, State.ok, null, null, ops.size())
                            .withSource(source.id()), serialized);
                }
            } catch (TimeoutException e) {
                future.cancel(true);
                if (!state.compareAndSet(TASK_PENDING, TASK_CANCELLED) && state.get() == TASK_RUNNING) {
                    stuck.put(module.id(), state);
                }
                return failed(module, origin, "timeout", source.id() + ": no answer within " + MODULE_TIMEOUT_MS + " ms");
            } catch (ExecutionException e) {
                Throwable cause = e.getCause();
                if (cause instanceof SpecException se) {
                    LOGGER.debug("{} couldn't describe {}", source.id(), module.id(), se);
                    reason = se.reason();
                    error = source.id() + ": " + se.getMessage();
                } else {
                    LOGGER.debug("{} failed on {}", source.id(), module.id(), cause);
                    reason = "error";
                    error = source.id() + ": " + cause;
                }
            } catch (InterruptedException e) {
                future.cancel(true);
                state.compareAndSet(TASK_PENDING, TASK_CANCELLED);
                Thread.currentThread().interrupt();
                return failed(module, origin, "interrupted", "The build was stopped");
            }
        }
        return failed(module, origin, reason, error);
    }

    private Built failed(RestModule module, String origin, String reason, String error) {
        return new Built(entry(module, origin, State.failed, reason, error, 0), List.of());
    }

    private ModuleEntry entry(RestModule m, String origin, State state, String reason, String error, int opCount) {
        String o = origin != null ? origin : product.origin(m.plugin());
        return new ModuleEntry(m.id(), m.path(), o, product.stability(m, o), null, state, reason, error, opCount,
                m.pluginKey(), m.pluginName(), m.pluginVersion());
    }

    private void publish(List<RestModule> modules, int done, boolean complete) {
        current.set(snapshotOf(modules, done, complete));
    }

    private CatalogSnapshot snapshotOf(List<RestModule> modules, int done, boolean complete) {
        List<ModuleEntry> entries = new ArrayList<>(modules.size());
        List<BuiltOp> allOps = new ArrayList<>();
        for (RestModule m : modules) {
            Built b = built.get(m.id());
            if (b == null) {
                entries.add(entry(m, null, State.pending, null, null, 0));
            } else {
                ModuleEntry entry = b.entry();
                if (waitingToStart(entry) && isNotStartable(m.id())) {
                    entry = entry.withReason(JerseyModelSource.NOT_STARTABLE);
                }
                entries.add(entry);
                allOps.addAll(b.operations());
            }
        }
        allOps.sort(Comparator.comparing(bo -> bo.op().key()));
        List<Operation> opsList = new ArrayList<>(allOps.size());
        List<String> jsonList = new ArrayList<>(allOps.size());
        for (BuiltOp bo : allOps) {
            opsList.add(bo.op());
            jsonList.add(bo.json());
        }
        return CatalogSnapshot.ofPreserialized(entries, opsList, jsonList, complete, done, modules.size(), ownVersion.get());
    }

    private void pause() {
        long ms = pauseBetweenModulesMs;
        if (ms <= 0) {
            return;
        }
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static ThreadFactory daemon(String name) {
        return r -> {
            Thread t = new Thread(r, name);
            t.setDaemon(true);
            return t;
        };
    }

    private static ThreadFactory numberedDaemon(String prefix) {
        AtomicInteger seq = new AtomicInteger(1);
        return r -> {
            Thread t = new Thread(r, prefix + "-" + seq.getAndIncrement());
            t.setDaemon(true);
            return t;
        };
    }
}
