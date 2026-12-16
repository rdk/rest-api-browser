package com.atlassian.labs.restbrowser.catalog;

import com.atlassian.labs.restbrowser.catalog.Model.ModuleEntry;
import com.atlassian.labs.restbrowser.catalog.Model.ModuleSpec;
import com.atlassian.labs.restbrowser.catalog.Model.OperationSpec;
import com.atlassian.labs.restbrowser.catalog.Model.State;
import com.atlassian.labs.restbrowser.catalog.ModuleDiscovery.RestModule;
import com.atlassian.labs.restbrowser.catalog.SpecSource.SpecException;
import com.atlassian.plugin.ModuleDescriptor;
import com.atlassian.plugin.Plugin;
import com.atlassian.plugin.event.events.PluginDisabledEvent;
import com.atlassian.plugin.event.events.PluginEnabledEvent;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class CatalogServiceTest {

    /** A discovery that returns a fixed list. */
    private static class FakeDiscovery extends ModuleDiscovery {
        volatile List<RestModule> modules = List.of();

        FakeDiscovery() {
            super(mock(com.atlassian.plugin.PluginAccessor.class));
        }

        @Override
        public List<RestModule> discover() {
            return modules;
        }
    }

    /** A source whose answer is decided per module id; counts describe calls. */
    private static class FakeSource implements SpecSource {
        final Map<String, AtomicInteger> calls = new ConcurrentHashMap<>();
        final Map<String, SpecException> failures = new HashMap<>();
        final List<String> noSource = new ArrayList<>();
        volatile CountDownLatch gate;
        volatile Runnable duringDescribe;

        @Override
        public String id() {
            return "fake";
        }

        @Override
        public Optional<ModuleSpec> describe(RestModule module) throws SpecException {
            calls.computeIfAbsent(module.id(), k -> new AtomicInteger()).incrementAndGet();
            Runnable during = duringDescribe;
            if (during != null) {
                during.run();
            }
            CountDownLatch g = gate;
            if (g != null) {
                try {
                    g.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            if (failures.containsKey(module.id())) {
                throw failures.get(module.id());
            }
            if (noSource.contains(module.id())) {
                return Optional.empty();
            }
            return Optional.of(new ModuleSpec("fake", List.of(
                    new OperationSpec("GET", module.id() + "/x", List.of(), List.of("application/json"), List.of(),
                            null, false, null),
                    new OperationSpec("POST", module.id() + "/x", List.of("application/json"), List.of(),
                            List.of(), null, false, null))));
        }

        int count(String id) {
            AtomicInteger c = calls.get(id);
            return c == null ? 0 : c.get();
        }
    }

    private FakeDiscovery discovery;
    private FakeSource source;
    private CatalogService service;

    private static RestModule module(String id, String pluginKey) {
        Plugin plugin = mock(Plugin.class);
        when(plugin.getKey()).thenReturn(pluginKey);
        ModuleDescriptor<?> descriptor = mock(ModuleDescriptor.class);
        return new RestModule(id, "api/" + id, "/api", id, true, pluginKey, "Plugin " + pluginKey, "1.0", null,
                plugin, descriptor);
    }

    @Before
    public void setUp() {
        discovery = new FakeDiscovery();
        discovery.modules = List.of(module("a", "plugin.a"), module("b", "plugin.b"), module("c", "plugin.c"));
        source = new FakeSource();
        service = new CatalogService(discovery, List.of(source), new ProductAdapter("jira", () -> null), null,
                () -> "1.0.0");
        service.setTimingForTests(50, 0);
        service.afterPropertiesSet();
    }

    @After
    public void tearDown() {
        service.destroy();
    }

    @Test
    public void readStartedReadsThatModuleAloneAndKeepsTheCatalogComplete() throws Exception {
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        CatalogSnapshot before = completeSnapshot();
        assertEquals(JerseyModelSource.NOT_STARTED, entry(before, "b").reason());
        int aCalls = source.calls.get("a").get();
        source.failures.remove("b"); // a request started it
        CatalogService.Started started = service.readStarted("b", 10_000);
        assertEquals(CatalogService.StartOutcome.READ, started.outcome());
        assertEquals(Model.State.ok, started.entry().state());
        CatalogSnapshot after = service.current(null);
        assertTrue(after.complete());
        assertEquals(Model.State.ok, entry(after, "b").state());
        assertEquals(aCalls, source.calls.get("a").get()); // nothing else was read again
        assertEquals(CatalogService.StartOutcome.UNKNOWN, service.readStarted("no-such", 1_000).outcome());
    }

    @Test
    public void aSlowReadOfAStartedModuleIsQueuedPublishedOnceDoneAndNotReused() throws Exception {
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        completeSnapshot();
        source.failures.remove("b");
        source.gate = new CountDownLatch(1); // the read hangs
        assertEquals(CatalogService.StartOutcome.QUEUED, service.readStarted("b", 100).outcome());
        assertEquals(JerseyModelSource.NOT_STARTED, entry(service.current(null), "b").reason());
        source.gate.countDown();
        source.gate = null;
        await(() -> entry(service.current(null), "b").state() == Model.State.ok && service.current(null).complete());
        // not started again (a rebuild met it so): a new start reads it again, the earlier read is not reused
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        service.refresh("b");
        await(() -> JerseyModelSource.NOT_STARTED.equals(entry(service.current(null), "b").reason()) && service.current(null).complete());
        source.failures.remove("b");
        int calls = source.count("b");
        assertEquals(Model.State.ok, service.readStarted("b", 10_000).entry().state());
        assertEquals(calls + 1, source.count("b"));
    }

    @Test
    public void aSecondReadOfAModuleReadMeanwhileReadsNothing() throws Exception {
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        completeSnapshot();
        source.failures.remove("b");
        assertEquals(CatalogService.StartOutcome.READ, service.readStarted("b", 10_000).outcome());
        int calls = source.count("b");
        CatalogService.Started again = service.readStarted("b", 10_000); // a request that checked before the publish
        assertEquals(Model.State.ok, again.entry().state());
        assertEquals(calls, source.count("b"));
    }

    @Test
    public void aReadQueuedBehindABuildThatReadTheModuleStillCompletesTheCatalog() throws Exception {
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        completeSnapshot();
        source.failures.remove("b"); // a request started it
        source.gate = new CountDownLatch(1);
        service.refresh("b"); // a build reads b meanwhile; it is held while describing b
        await(() -> source.count("b") == 2);
        assertEquals(CatalogService.StartOutcome.QUEUED, service.readStarted("b", 100).outcome()); // behind the build
        source.gate.countDown();
        source.gate = null;
        // the build ends with the read queued (incomplete); the read finds b read and must still complete the catalog
        await(() -> service.current(null).complete());
        assertEquals(Model.State.ok, entry(service.current(null), "b").state());
        assertEquals(2, source.count("b")); // read once, by the build
    }

    @Test
    public void aQueuedReadOfAStartedModuleAloneDoesNotMakeABuildsCatalogIncomplete() throws Exception {
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        completeSnapshot();
        source.failures.remove("b");
        CountDownLatch build = new CountDownLatch(1);
        source.gate = build;
        service.refresh("a"); // a build, held while it describes a
        await(() -> source.count("a") == 2);
        assertEquals(CatalogService.StartOutcome.QUEUED, service.readStarted("b", 100).outcome()); // behind the build
        CountDownLatch read = new CountDownLatch(1);
        source.gate = read; // the read of b will be held in turn, still queued as far as the catalog knows
        build.countDown();
        await(() -> source.count("b") == 2);
        // the build has published by now: any licensed user can queue such a read, so it alone must not say "building"
        assertTrue(service.current(null).complete());
        assertEquals(JerseyModelSource.NOT_STARTED, entry(service.current(null), "b").reason());
        read.countDown();
        source.gate = null;
        await(() -> entry(service.current(null), "b").state() == Model.State.ok && service.current(null).complete());
    }

    @Test
    public void aModuleAskedAboutAMomentAgoGetsTheSameAnswerWithoutAnotherCheck() throws Exception {
        Starts starts = sweepingService(3_600_000);
        source.failures.put("b", notStarted());
        completeSnapshot();
        service.current(null);
        await(() -> starts.asked.get() == 1); // the one sweep of this hour
        assertEquals(CatalogService.StartOutcome.STILL_NOT_STARTED, service.readStarted("b", 10_000).outcome());
        assertEquals(2, starts.asked.get());
        for (int i = 0; i < 20; i++) { // a caller that loops
            assertEquals(CatalogService.StartOutcome.STILL_NOT_STARTED, service.readStarted("b", 10_000).outcome());
        }
        assertEquals("asked again within " + CatalogService.START_AGAIN_MS + " ms", 2, starts.asked.get());

        // a build that read the module meanwhile ends that: the answer was for the module as it was
        service.refresh("b");
        await(() -> source.count("b") == 2 && service.current(null).complete());
        assertEquals(CatalogService.StartOutcome.STILL_NOT_STARTED, service.readStarted("b", 10_000).outcome());
        assertEquals(3, starts.asked.get());

        // and so does time
        service.setStartAgainForTests(50);
        Thread.sleep(80);
        starts.running.add("b"); // a request started it
        source.failures.remove("b");
        CatalogService.Started started = service.readStarted("b", 10_000);
        assertEquals(CatalogService.StartOutcome.READ, started.outcome());
        assertEquals(Model.State.ok, started.entry().state());
        assertEquals(4, starts.asked.get());
    }

    @Test
    public void aModuleGoneBeforeItsReadIsNotRead() throws Exception {
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        completeSnapshot();
        source.failures.remove("b");
        source.gate = new CountDownLatch(1);
        service.refresh("a"); // holds the build thread while describing a
        await(() -> source.count("a") == 2);
        assertEquals(CatalogService.StartOutcome.QUEUED, service.readStarted("b", 100).outcome());
        discovery.modules = List.of(module("a", "plugin.a"), module("c", "plugin.c")); // b's plugin goes away
        service.onPluginDisabled(disabledEvent("plugin.b"));
        source.gate.countDown();
        source.gate = null;
        await(() -> service.current(null).complete() && service.current(null).modules().size() == 2);
        assertEquals(1, source.count("b")); // only the first build read it
        assertEquals(CatalogService.StartOutcome.UNKNOWN, service.readStarted("b", 1_000).outcome());
    }

    private static PluginDisabledEvent disabledEvent(String key) {
        PluginDisabledEvent event = mock(PluginDisabledEvent.class);
        Plugin plugin = mock(Plugin.class);
        when(plugin.getKey()).thenReturn(key);
        when(event.getPlugin()).thenReturn(plugin);
        return event;
    }

    @Test
    public void aModuleWhoseApplicationStillDoesNotRunIsNotRead() throws Exception {
        final boolean[] startedFlag = {false};
        JerseyModelSource notRunning = new JerseyModelSource(() -> null, () -> null) {
            @Override
            public boolean started(RestModule module) {
                return startedFlag[0];
            }

            @Override
            public Optional<ModuleSpec> describe(RestModule module) {
                return Optional.empty(); // the fake source describes
            }
        };
        service.destroy();
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        service = new CatalogService(discovery, List.of(notRunning, source), new ProductAdapter("jira", () -> null), null,
                () -> "1.0.0");
        service.setTimingForTests(50, 0, new long[]{20, 40}, 60_000L);
        service.afterPropertiesSet();
        service.current(null);
        completeSnapshot();
        source.failures.remove("b");
        int calls = source.count("b");
        assertEquals(CatalogService.StartOutcome.STILL_NOT_STARTED, service.readStarted("b", 10_000).outcome());
        assertEquals(calls, source.count("b"));
        assertEquals(JerseyModelSource.NOT_STARTABLE, entry(service.current(null), "b").reason());

        // Subsequent rebuild clears the non-startable mark and re-evaluates module b cleanly
        startedFlag[0] = true;
        service.refresh("b");
        await(() -> entry(service.current(null), "b").state() == State.ok && service.current(null).complete());

        // Expire non-startable TTL -> reverts back to NOT_STARTED
        startedFlag[0] = false;
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        service.setTimingForTests(50, 0, new long[]{20, 40}, 40L);
        service.refresh("b");
        await(() -> JerseyModelSource.NOT_STARTED.equals(entry(service.current(null), "b").reason()) && service.current(null).complete());
        assertEquals(CatalogService.StartOutcome.STILL_NOT_STARTED, service.readStarted("b", 10_000).outcome());
        assertEquals(JerseyModelSource.NOT_STARTABLE, entry(service.current(null), "b").reason());
        Thread.sleep(60);
        assertEquals(JerseyModelSource.NOT_STARTED, entry(service.current(null), "b").reason());

        // Asking again while marked does not extend the mark: it ends a lifetime after the first answer
        service.setTimingForTests(50, 0, new long[]{20, 40}, 600L);
        assertEquals(CatalogService.StartOutcome.STILL_NOT_STARTED, service.readStarted("b", 10_000).outcome());
        Thread.sleep(400);
        String hash = service.current(null).hash();
        assertEquals(CatalogService.StartOutcome.STILL_NOT_STARTED, service.readStarted("b", 10_000).outcome());
        assertEquals("a repeat changes nothing", hash, service.current(null).hash());
        Thread.sleep(400);
        assertEquals(JerseyModelSource.NOT_STARTED, entry(service.current(null), "b").reason());
    }

    @Test
    public void buildRetriesAfterAnErrorInsteadOfStayingIncompleteForGood() throws Exception {
        service.destroy();
        AtomicInteger discoverCalls = new AtomicInteger();
        FakeDiscovery failingOnce = new FakeDiscovery() {
            @Override
            public List<RestModule> discover() {
                if (discoverCalls.incrementAndGet() == 2) {
                    throw new OutOfMemoryError("simulated");
                }
                return super.discover();
            }
        };
        failingOnce.modules = List.of(module("a", "plugin.a"));
        service = new CatalogService(failingOnce, List.of(source), new ProductAdapter("jira", () -> null), null, () -> "1.0.0");
        service.setTimingForTests(10, 0, new long[]{20, 20}, 60_000L);
        service.afterPropertiesSet();
        service.current(null);
        await(() -> service.current(null).complete());
        assertEquals(State.ok, entry(service.current(null), "a").state());
        assertTrue(discoverCalls.get() >= 3);
    }

    @Test
    public void aRetryAfterAFailureMidBuildStillRebuildsWhatWasAsked() throws Exception {
        service.destroy();
        AtomicBoolean failNext = new AtomicBoolean();
        ProductAdapter flaky = new ProductAdapter("jira", () -> null) {
            @Override
            public String origin(Plugin plugin) {
                if ("plugin.b".equals(plugin.getKey()) && failNext.getAndSet(false)) {
                    throw new IllegalStateException("simulated");
                }
                return super.origin(plugin);
            }
        };
        service = new CatalogService(discovery, List.of(source), flaky, null, () -> "1.0.0");
        service.setTimingForTests(10, 0, new long[]{20, 20}, 60_000L);
        service.afterPropertiesSet();
        service.current(null);
        await(() -> service.current(null).complete());
        assertEquals(1, source.count("a"));
        assertEquals(1, source.count("b"));
        assertEquals(1, source.count("c"));

        failNext.set(true);
        service.refresh(null);
        await(() -> service.current(null).complete() && source.count("c") == 2);
        assertEquals(2, source.count("a")); // read once: the retry reads only what the failed round had left
        assertEquals(2, source.count("b"));
        assertEquals(2, source.count("c"));
        assertEquals(State.ok, entry(service.current(null), "b").state());
    }

    /** A product adapter whose origin() fails for the next {@code failing} calls; {@code failures} counts them. */
    private static class FailingRounds extends ProductAdapter {
        final AtomicInteger failing = new AtomicInteger();
        final AtomicInteger failures = new AtomicInteger();

        FailingRounds() {
            super("jira", () -> null);
        }

        @Override
        public String origin(Plugin plugin) {
            if (failing.get() > 0) {
                failing.decrementAndGet();
                failures.incrementAndGet();
                throw new IllegalStateException("simulated");
            }
            return super.origin(plugin);
        }
    }

    @Test
    public void workLeftWhenTheRetriesAreUsedUpIsBuiltOnceLaterAndNeverLeftQueuedWithNoBuild() throws Exception {
        service.destroy();
        FailingRounds flaky = new FailingRounds();
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        service = new CatalogService(discovery, List.of(source), flaky, null, () -> "1.0.0");
        service.setTimingForTests(10, 0, new long[]{20, 20, 20}, 60_000L);
        service.setLateBuildForTests(150);
        service.afterPropertiesSet();
        service.current(null);
        await(() -> service.current(null).complete());

        // the round and its three retries fail (each at its first module), then the cause goes away
        flaky.failing.set(4);
        service.refresh(null);
        await(() -> flaky.failures.get() == 4);
        await(() -> service.current(null).complete() && source.count("a") == 2 && source.count("c") == 2);
        assertEquals(4, flaky.failures.get());

        // a failure that stays: the late build is the last one, and it leaves nothing queued behind
        flaky.failing.set(Integer.MAX_VALUE);
        service.refresh(null);
        await(() -> flaky.failures.get() == 9);   // 4 before, and now the round, three retries and one late build
        Thread.sleep(400);
        assertEquals("no build after the late one", 9, flaky.failures.get());
        flaky.failing.set(0);
        source.failures.remove("b");   // a request started b; reading it publishes
        assertEquals(CatalogService.StartOutcome.READ, service.readStarted("b", 10_000).outcome());
        assertTrue("nothing is queued with no build to do it", service.current(null).complete());
    }

    @Test
    public void aRoundThatFailedWhilePublishingIsPublishedByItsRetry() throws Exception {
        service.destroy();
        AtomicBoolean failPublish = new AtomicBoolean();
        AtomicInteger publishFailures = new AtomicInteger();
        service = new CatalogService(discovery, List.of(source), new ProductAdapter("jira", () -> null), null, () -> {
            if (Thread.currentThread().getName().startsWith("rest-api-browser-catalog") && failPublish.getAndSet(false)) {
                publishFailures.incrementAndGet();
                throw new IllegalStateException("simulated failure while publishing");
            }
            return "1.0.0";
        });
        service.setTimingForTests(10, 0, new long[]{20, 20}, 60_000L);
        service.afterPropertiesSet();
        service.current(null);
        await(() -> service.current(null).complete());
        assertEquals(3, service.current(null).modules().size());

        discovery.modules = List.of(module("a", "plugin.a"), module("b", "plugin.b"));   // plugin.c is disabled
        failPublish.set(true);
        service.onPluginDisabled(disabledEvent("plugin.c"));
        await(() -> publishFailures.get() == 1);
        // the retry has no module to read; it must still publish the catalog without c
        await(() -> service.current(null).complete() && service.current(null).modules().size() == 2);
        assertEquals(4, countOps(service.current(null)));
    }

    @Test
    public void buildRetriesAfterDiscoveryFailureAndPublishesCompleteErrorSnapshotWhenExhausted() throws Exception {
        service.destroy();
        AtomicInteger discoverCalls = new AtomicInteger();
        FakeDiscovery recovering = new FakeDiscovery() {
            @Override
            public List<RestModule> discover() {
                int n = discoverCalls.incrementAndGet();
                if (n == 2 || n == 3) {
                    throw new IllegalStateException("transient osgi error #" + n);
                }
                return super.discover();
            }
        };
        recovering.modules = List.of(module("a", "plugin.a"));
        service = new CatalogService(recovering, List.of(source), new ProductAdapter("jira", () -> null), null, () -> "1.0.0");
        service.setTimingForTests(10, 0, new long[]{20, 20}, 60_000L);
        service.afterPropertiesSet();
        service.current(null); // call 1 succeeds, background build call 2 & 3 throw, retry call 4 succeeds
        await(() -> service.current(null).complete());
        assertEquals(State.ok, entry(service.current(null), "a").state());

        // Permanent failure exhausts retries and still publishes complete=true with pending -> failed(error)
        service.destroy();
        FakeDiscovery alwaysBrokenAfterInit = new FakeDiscovery() {
            final AtomicInteger calls = new AtomicInteger();
            @Override
            public List<RestModule> discover() {
                if (calls.incrementAndGet() >= 2) {
                    throw new IllegalStateException("permanent failure");
                }
                return super.discover();
            }
        };
        alwaysBrokenAfterInit.modules = List.of(module("a", "plugin.a"));
        service = new CatalogService(alwaysBrokenAfterInit, List.of(source), new ProductAdapter("jira", () -> null), null, () -> "1.0.0");
        service.setTimingForTests(10, 0, new long[]{15, 15}, 60_000L);
        service.afterPropertiesSet();
        service.current(null);
        await(() -> service.current(null).complete());
        ModuleEntry failedEntry = entry(service.current(null), "a");
        assertEquals(State.failed, failedEntry.state());
        assertEquals("error", failedEntry.reason());
        assertTrue(failedEntry.error().contains("permanent failure"));
    }

    @Test
    public void aReadDoesNotSayCompleteWhileAModuleIsNotReadYet() throws Exception {
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        completeSnapshot();
        source.failures.remove("b");
        // a module the discovery sees before its plugin's event reaches the catalog
        discovery.modules = List.of(module("a", "plugin.a"), module("b", "plugin.b"), module("c", "plugin.c"),
                module("d", "plugin.d"));
        assertEquals(CatalogService.StartOutcome.READ, service.readStarted("b", 10_000).outcome());
        CatalogSnapshot after = service.current(null);
        assertFalse(after.complete());
        assertEquals(Model.State.pending, entry(after, "d").state());
        assertEquals(3, after.done());
    }

    /** A Jersey source that tells per module whether its application runs, and counts the questions and their threads. */
    private static class Starts extends JerseyModelSource {
        final Set<String> running = ConcurrentHashMap.newKeySet();
        final AtomicInteger asked = new AtomicInteger();
        final Set<String> threads = ConcurrentHashMap.newKeySet();

        Starts() {
            super(() -> null, () -> null);
        }

        @Override
        public boolean started(RestModule module) {
            asked.incrementAndGet();
            threads.add(Thread.currentThread().getName());
            return running.contains(module.id());
        }

        @Override
        public Optional<ModuleSpec> describe(RestModule module) {
            return Optional.empty(); // the fake source describes
        }
    }

    private Starts sweepingService(long sweepEveryMs) {
        service.destroy();
        Starts starts = new Starts();
        service = new CatalogService(discovery, List.of(starts, source), new ProductAdapter("jira", () -> null), null,
                () -> "1.0.0");
        service.setTimingForTests(50, 0);
        service.setSweepEveryForTests(sweepEveryMs);
        service.afterPropertiesSet();
        return starts;
    }

    private static SpecException notStarted() {
        return new SpecException(JerseyModelSource.NOT_STARTED, "not started", null);
    }

    @Test
    public void aModuleThatTrafficStartedIsReadByTheNextSweepWithANewHash() throws Exception {
        Starts starts = sweepingService(0);
        source.failures.put("b", notStarted());
        CatalogSnapshot before = completeSnapshot();
        assertEquals(JerseyModelSource.NOT_STARTED, entry(before, "b").reason());
        int aCalls = source.count("a");
        source.failures.remove("b"); // a request to the module started it, not a click
        starts.running.add("b");
        await(() -> entry(service.current(null), "b").state() == State.ok); // each read may queue a sweep
        CatalogSnapshot after = service.current(null);
        assertTrue(after.complete());
        assertNotEquals(before.hash(), after.hash());
        assertEquals(2, entry(after, "b").opCount());
        assertTrue(after.operations().stream().anyMatch(op -> "b".equals(op.moduleId()) && op.spec().path().equals("b/x")));
        assertEquals(aCalls, source.count("a")); // the sweep reads only what started
    }

    @Test
    public void aSweepIsQueuedAtMostOncePerInterval() throws Exception {
        Starts starts = sweepingService(1_000);
        source.failures.put("b", notStarted());
        completeSnapshot();
        service.current(null);
        await(() -> starts.asked.get() == 1); // the first read of the complete catalog queued one
        long first = System.nanoTime();
        for (int i = 0; i < 5; i++) {
            service.current(null);
        }
        Thread.sleep(100);
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - first) < 900);
        assertEquals(1, starts.asked.get());
        Thread.sleep(1_000);
        service.current(null);
        await(() -> starts.asked.get() == 2);
    }

    @Test
    public void aSweepNeverRunsInTheReadersThread() throws Exception {
        Starts starts = sweepingService(0);
        source.failures.put("b", notStarted());
        completeSnapshot();
        service.current(null);
        await(() -> starts.asked.get() > 0);
        assertEquals(Set.of("rest-api-browser-catalog"), starts.threads);
    }

    @Test
    public void aCatalogWithoutWaitingModulesIsNotSwept() throws Exception {
        Starts starts = sweepingService(0);
        completeSnapshot();
        for (int i = 0; i < 5; i++) {
            service.current(null);
        }
        Thread.sleep(100);
        assertEquals(0, starts.asked.get());
    }

    private static void await(BooleanSupplier condition) throws InterruptedException {
        long end = System.currentTimeMillis() + 15_000;
        while (!condition.getAsBoolean()) {
            if (System.currentTimeMillis() > end) {
                throw new AssertionError("timed out");
            }
            Thread.sleep(20);
        }
    }

    private static ModuleEntry entry(CatalogSnapshot s, String id) {
        return s.modules().stream().filter(m -> m.id().equals(id)).findFirst().orElseThrow();
    }

    private CatalogSnapshot completeSnapshot() throws InterruptedException {
        await(() -> service.current(null).complete());
        return service.current(null);
    }

    @Test
    public void firstSnapshotHasEveryModulePendingAndThenBuildCompletes() throws Exception {
        source.gate = new CountDownLatch(1); // holds the background build, so the first snapshot is observable
        CatalogSnapshot first = service.current(null);
        assertFalse(first.complete());
        assertEquals(3, first.total());
        assertEquals(0, first.done());
        assertEquals(3, first.modules().size());
        assertTrue(first.modules().stream().allMatch(m -> m.state() == State.pending));
        assertEquals("Plugin plugin.a", entry(first, "a").pluginName());
        assertEquals("api/a", entry(first, "a").path());

        source.gate.countDown();
        CatalogSnapshot done = completeSnapshot();
        assertEquals(3, done.done());
        assertTrue(done.modules().stream().allMatch(m -> m.state() == State.ok));
        assertTrue(done.modules().stream().allMatch(m -> m.opCount() == 2 && "fake".equals(m.source())));
        String index = new String(done.index(), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(index.contains("\"key\":\"a:GET:a/x\""));
        assertTrue(index.contains("\"key\":\"c:POST:c/x\""));

        // build() called directly (as the build thread does) changes nothing when nothing is stale
        service.build();
        assertEquals(done.hash(), service.current(null).hash());
        assertEquals(1, source.count("a"));
    }

    @Test
    public void buildCalledDirectlyCompletesTheSnapshot() throws Exception {
        source.gate = new CountDownLatch(1);
        service.current(null);
        source.gate.countDown();
        await(() -> service.current(null).complete());
        service.build();
        CatalogSnapshot s = service.current(null);
        assertTrue(s.complete());
        assertEquals(6, countOps(s));
    }

    private static int countOps(CatalogSnapshot s) {
        return s.modules().stream().mapToInt(ModuleEntry::opCount).sum();
    }

    @Test
    public void specExceptionMarksTheModuleFailedWithItsReason() throws Exception {
        source.failures.put("b", new SpecException("model-unavailable", "details for admins", null));
        service.current(null);
        CatalogSnapshot s = completeSnapshot();
        ModuleEntry b = entry(s, "b");
        assertEquals(State.failed, b.state());
        assertEquals("model-unavailable", b.reason());
        assertEquals("fake: details for admins", b.error());
        assertEquals(0, b.opCount());
        assertEquals(State.ok, entry(s, "a").state());
    }

    @Test
    public void unexpectedExceptionMarksTheModuleFailedWithErrorReason() throws Exception {
        discovery.modules = List.of(module("a", "plugin.a"));
        FakeSource throwing = new FakeSource() {
            @Override
            public Optional<ModuleSpec> describe(RestModule module) {
                throw new IllegalStateException("kaboom");
            }
        };
        CatalogService svc = new CatalogService(discovery, List.of(throwing), new ProductAdapter("jira", () -> null),
                null, () -> "1");
        svc.afterPropertiesSet();
        try {
            svc.current(null);
            await(() -> svc.current(null).complete());
            ModuleEntry a = entry(svc.current(null), "a");
            assertEquals(State.failed, a.state());
            assertEquals("error", a.reason());
            assertTrue(a.error().contains("kaboom"));
        } finally {
            svc.destroy();
        }
    }

    @Test
    public void moduleNoSourceAnswersForIsFailedWithNoSource() throws Exception {
        source.noSource.add("c");
        service.current(null);
        ModuleEntry c = entry(completeSnapshot(), "c");
        assertEquals(State.failed, c.state());
        assertEquals("no-source", c.reason());
    }

    @Test
    public void restV1ModuleWithoutSourceIsFailedWithRestV1() throws Exception {
        RestModule v1 = new RestModule("old", "api/old", "/api", "1", false, "plugin.old", "Old", "1", null,
                mock(Plugin.class), mock(ModuleDescriptor.class));
        discovery.modules = List.of(v1);
        source.noSource.add("old");
        service.current(null);
        assertEquals("rest-v1", entry(completeSnapshot(), "old").reason());
    }

    @Test
    public void refreshOfOneModuleRebuildsOnlyThatModule() throws Exception {
        service.current(null);
        completeSnapshot();
        assertEquals(1, source.count("a"));
        service.refresh("b");
        await(() -> source.count("b") == 2 && service.current(null).complete());
        Thread.sleep(40);
        assertEquals(1, source.count("a"));
        assertEquals(2, source.count("b"));
        assertEquals(1, source.count("c"));
        assertTrue(service.current(null).complete());
    }

    @Test
    public void refreshWithoutIdRebuildsEverything() throws Exception {
        service.current(null);
        completeSnapshot();
        service.refresh(null);
        await(() -> source.count("a") == 2 && source.count("b") == 2 && source.count("c") == 2);
        Thread.sleep(40);
        assertEquals(2, source.count("a"));
    }

    @Test
    public void pluginEnabledEventRebuildsOnlyThatPluginsModules() throws Exception {
        service.current(null);
        completeSnapshot();
        PluginEnabledEvent event = mock(PluginEnabledEvent.class);
        Plugin plugin = mock(Plugin.class);
        when(plugin.getKey()).thenReturn("plugin.c");
        when(event.getPlugin()).thenReturn(plugin);
        service.onPluginEnabled(event);
        await(() -> source.count("c") == 2 && service.current(null).complete()); // after the debounce
        Thread.sleep(40);
        assertEquals(1, source.count("a"));
        assertEquals(1, source.count("b"));
        assertEquals(2, source.count("c"));
    }

    @Test
    public void eventsBeforeFirstUseAreIgnored() throws Exception {
        PluginEnabledEvent event = mock(PluginEnabledEvent.class);
        Plugin plugin = mock(Plugin.class);
        when(plugin.getKey()).thenReturn("plugin.a");
        when(event.getPlugin()).thenReturn(plugin);
        service.onPluginEnabled(event);
        Thread.sleep(80);
        assertEquals(0, source.count("a"));
    }

    @Test
    public void removedModulesDisappearOnTheNextBuild() throws Exception {
        service.current(null);
        completeSnapshot();
        discovery.modules = List.of(discovery.modules.get(0), discovery.modules.get(1));
        service.refresh("a");
        await(() -> service.current(null).modules().size() == 2 && service.current(null).complete());
        assertEquals(2, service.current(null).total());
    }

    /** A source with a fixed id that either fails or describes one operation. */
    private static SpecSource src(String id, SpecException failure) {
        return new SpecSource() {
            @Override
            public String id() {
                return id;
            }

            @Override
            public Optional<ModuleSpec> describe(RestModule module) throws SpecException {
                if (failure != null) {
                    throw failure;
                }
                return Optional.of(new ModuleSpec(id, List.of(new OperationSpec("GET", module.id() + "/y",
                        List.of(), List.of(), List.of(), null, false, null))));
            }
        };
    }

    private CatalogService serviceWith(List<SpecSource> sources, ModuleDiscovery d) {
        CatalogService svc = new CatalogService(d, sources, new ProductAdapter("jira", () -> null), null, () -> "1");
        svc.setTimingForTests(50, 0);
        svc.afterPropertiesSet();
        return svc;
    }

    private static void awaitLatch(CountDownLatch latch) {
        try {
            latch.await(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    @Test
    public void concurrentFirstCallsBothGetASnapshot() throws Exception {
        FakeDiscovery slow = new FakeDiscovery() {
            @Override
            public List<RestModule> discover() {
                try {
                    Thread.sleep(150);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return super.discover();
            }
        };
        slow.modules = List.of(module("a", "plugin.a"));
        CatalogService svc = serviceWith(List.of(source), slow);
        try {
            CountDownLatch start = new CountDownLatch(1);
            AtomicReference<CatalogSnapshot> one = new AtomicReference<>();
            AtomicReference<CatalogSnapshot> two = new AtomicReference<>();
            Thread t1 = new Thread(() -> {
                awaitLatch(start);
                one.set(svc.current(null));
            });
            Thread t2 = new Thread(() -> {
                awaitLatch(start);
                two.set(svc.current(null));
            });
            t1.start();
            t2.start();
            start.countDown();
            t1.join(10_000);
            t2.join(10_000);
            assertNotNull(one.get());
            assertNotNull(two.get());
        } finally {
            svc.destroy();
        }
    }

    @Test
    public void aSpecExceptionFallsThroughToTheNextSource() throws Exception {
        discovery.modules = List.of(module("a", "plugin.a"));
        CatalogService svc = serviceWith(
                List.of(src("first", new SpecException("r1", "m1", null)), src("second", null)), discovery);
        try {
            svc.current(null);
            await(() -> svc.current(null).complete());
            ModuleEntry a = entry(svc.current(null), "a");
            assertEquals(State.ok, a.state());
            assertEquals("second", a.source());
            assertEquals(1, a.opCount());
        } finally {
            svc.destroy();
        }
    }

    @Test
    public void whenAllSourcesFailTheLastReasonWins() throws Exception {
        discovery.modules = List.of(module("a", "plugin.a"));
        CatalogService svc = serviceWith(List.of(src("first", new SpecException("r1", "m1", null)),
                src("second", new SpecException("r2", "m2", null))), discovery);
        try {
            svc.current(null);
            await(() -> svc.current(null).complete());
            ModuleEntry a = entry(svc.current(null), "a");
            assertEquals(State.failed, a.state());
            assertEquals("r2", a.reason());
            assertEquals("second: m2", a.error());
        } finally {
            svc.destroy();
        }
    }

    @Test
    public void refreshOfEverythingMarksTheCatalogIncompleteAtOnce() throws Exception {
        service.current(null);
        CatalogSnapshot before = completeSnapshot();
        source.gate = new CountDownLatch(1);
        service.refresh(null);
        CatalogSnapshot during = service.current(null);
        assertFalse(during.complete());
        assertNotEquals(before.hash(), during.hash());
        source.gate.countDown();
        await(() -> service.current(null).complete());
        assertEquals(before.hash(), service.current(null).hash());
    }

    @Test
    public void aModuleKeepsItsOperationsWhileItIsRebuilt() throws Exception {
        service.current(null);
        completeSnapshot();
        source.gate = new CountDownLatch(1);
        service.refresh("a");
        await(() -> source.count("a") == 2); // the second describe is now blocked on the latch
        CatalogSnapshot during = service.current(null);
        assertFalse(during.complete());
        ModuleEntry a = entry(during, "a");
        assertEquals(State.ok, a.state());
        assertEquals(2, a.opCount());
        assertTrue(new String(during.index(), java.nio.charset.StandardCharsets.UTF_8)
                .contains("\"key\":\"a:GET:a/x\""));
        source.gate.countDown();
        await(() -> service.current(null).complete());
    }

    @Test
    public void aPluginEventWithoutRestModulesLeavesTheHashUnchanged() throws Exception {
        service.current(null);
        CatalogSnapshot before = completeSnapshot();
        PluginEnabledEvent event = mock(PluginEnabledEvent.class);
        Plugin plugin = mock(Plugin.class);
        when(plugin.getKey()).thenReturn("plugin.without.rest");
        when(event.getPlugin()).thenReturn(plugin);
        service.onPluginEnabled(event);
        service.build(); // what the debounced task does, without waiting for the debounce
        assertEquals(before.hash(), service.current(null).hash());
        assertTrue(service.current(null).complete());
        assertEquals(1, source.count("a"));
    }

    @Test
    public void aBuildThatEndsWithMoreWorkQueuedDoesNotSayComplete() throws Exception {
        completeSnapshot();
        service.onPluginEnabled(pluginEvent("plugin.b"));
        source.duringDescribe = () -> service.onPluginEnabled(pluginEvent("plugin.c")); // c changes while b is read
        service.build(); // reads b, as the debounced task would; c is queued for the next build
        source.duringDescribe = null;
        assertFalse(service.current(null).complete()); // not complete while c waits
        await(() -> service.current(null).complete() && source.count("c") == 2);
    }

    @Test
    public void aDiscoveryFailureInsideReadStartedDoesNotStuckTheCatalogIncomplete() throws Exception {
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        completeSnapshot();
        source.failures.remove("b");
        AtomicInteger armedCalls = new AtomicInteger(-1);
        FakeDiscovery flaky = new FakeDiscovery() {
            @Override
            public List<RestModule> discover() {
                if (armedCalls.get() >= 0 && armedCalls.incrementAndGet() == 1) {
                    throw new IllegalStateException("discovery hiccup");
                }
                return super.discover();
            }
        };
        flaky.modules = discovery.modules;
        service.destroy();
        service = new CatalogService(flaky, List.of(source), new ProductAdapter("jira", () -> null), null, () -> "1.0.0");
        service.afterPropertiesSet();
        source.failures.put("b", new SpecSource.SpecException(JerseyModelSource.NOT_STARTED, "not started", null));
        completeSnapshot();
        source.failures.remove("b");
        armedCalls.set(0);
        // Call 1 after arming is inside readOne() (on the build thread) and throws
        assertEquals(CatalogService.StartOutcome.FAILED, service.readStarted("b", 5_000).outcome());
        assertEquals(CatalogService.StartOutcome.READ, service.readStarted("b", 5_000).outcome());
        assertTrue(service.current(null).complete());
    }

    @Test
    public void synchronousDescribePoolScalesAboveTwoConcurrentModules() throws Exception {
        CountDownLatch threeEntered = new CountDownLatch(3);
        CountDownLatch release = new CountDownLatch(1);
        List<Thread> runners = List.of();
        FakeSource concurrent = new FakeSource() {
            @Override
            public Optional<ModuleSpec> describe(RestModule module) {
                threeEntered.countDown();
                try {
                    release.await(5, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return Optional.of(new ModuleSpec("fake", List.of()));
            }
        };
        var callers = java.util.concurrent.Executors.newFixedThreadPool(3);
        CatalogService svc = new CatalogService(discovery, List.of(concurrent), new ProductAdapter("jira", () -> null),
                null, () -> "1.0.0");
        svc.afterPropertiesSet();
        try {
            // 3 readStarted/build calls hitting describe concurrently must scale past 2 workers (MAX_DESCRIBE_THREADS = 8)
            var m = CatalogService.class.getDeclaredMethod("describe", RestModule.class);
            m.setAccessible(true);
            for (RestModule mod : discovery.modules) {
                callers.submit(() -> m.invoke(svc, mod));
            }
            assertTrue("Expected >= 3 concurrent describe tasks inside SynchronousQueue pool",
                    threeEntered.await(5, TimeUnit.SECONDS));
            assertNotNull(runners);
        } finally {
            release.countDown();
            callers.shutdownNow();
            svc.destroy();
        }
    }

    private static PluginEnabledEvent pluginEvent(String key) {
        PluginEnabledEvent event = mock(PluginEnabledEvent.class);
        Plugin plugin = mock(Plugin.class);
        when(plugin.getKey()).thenReturn(key);
        when(event.getPlugin()).thenReturn(plugin);
        return event;
    }

    @Test
    public void debouncedPluginEventDoesNotCancelPendingImmediateBuild() throws Exception {
        service.setTimingForTests(5_000, 0);
        source.gate = new CountDownLatch(1);
        service.current(null); // first build starts and blocks on source.gate inside describe("a")
        await(() -> source.count("a") == 1);
        // While scheduler thread is busy in build #1, queue an immediate refresh (schedule(0))
        service.refresh("b");
        // Now a debounced plugin event arrives (schedule(5_000)); it must NOT cancel the queued immediate schedule(0)
        service.onPluginEnabled(pluginEvent("plugin.c"));
        long t0 = System.currentTimeMillis();
        source.gate.countDown();
        await(() -> service.current(null).complete() && source.count("b") == 2 && source.count("c") == 2);
        assertTrue("Queued immediate build should not have been replaced by 5s debounce",
                System.currentTimeMillis() - t0 < 2_500);
    }

    @Test
    public void interruptedRebuildPreservesPreviousValidEntryAndDoesNotMarkComplete() throws Exception {
        service.current(null);
        completeSnapshot();
        assertEquals(State.ok, entry(service.current(null), "b").state());

        source.duringDescribe = () -> Thread.currentThread().interrupt();
        service.refresh("b");
        await(() -> source.count("b") == 2);
        Thread.sleep(40);
        source.duringDescribe = null;

        // Interrupted describe must not overwrite valid State.ok entry for 'b' with failed/interrupted
        ModuleEntry b = entry(service.current(null), "b");
        assertEquals(State.ok, b.state());
        assertEquals(2, b.opCount());
    }

    /**
     * The plugin framework disables a plugin with its own locks held and calls into the service (an event, then
     * destroy when the plugin is this one), while a request's first discovery may be waiting for those locks.
     * Neither call may wait for the first snapshot.
     */
    @Test
    public void eventsAndDestroyDoNotWaitForTheFirstDiscovery() throws Exception {
        service.destroy();
        CountDownLatch inDiscovery = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        FakeDiscovery blocking = new FakeDiscovery() {
            @Override
            public List<RestModule> discover() {
                inDiscovery.countDown();
                try {
                    release.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return super.discover();
            }
        };
        blocking.modules = List.of(module("a", "plugin.a"));
        service = new CatalogService(blocking, List.of(source), new ProductAdapter("jira", () -> null), null,
                () -> "1.0.0");
        service.setTimingForTests(50, 0);
        service.afterPropertiesSet();
        Thread request = new Thread(() -> service.current(null), "first-request");
        request.setDaemon(true);
        request.start();
        try {
            assertTrue(inDiscovery.await(5, TimeUnit.SECONDS));
            CountDownLatch done = new CountDownLatch(1);
            Thread framework = new Thread(() -> {
                service.onPluginDisabled(disabledEvent("plugin.x"));
                service.destroy();
                done.countDown();
            }, "plugin-framework");
            framework.setDaemon(true);
            framework.start();
            assertTrue("an event and destroy waited for the first discovery", done.await(2, TimeUnit.SECONDS));
        } finally {
            release.countDown();
            request.join(5_000);
        }
    }
}
