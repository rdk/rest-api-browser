package com.atlassian.labs.restbrowser.decompile;

import com.atlassian.labs.restbrowser.decompile.DecompileRunner.DecompileTimeoutException;
import com.atlassian.labs.restbrowser.inspect.SingleFlightLruCache.CacheBusyException;
import org.junit.Test;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

public class DecompileRunnerTest {

    /** A decompile that ignores interrupts, like CFR, until {@code release} opens. */
    private static String stubborn(CountDownLatch started, CountDownLatch release) {
        started.countDown();
        while (true) {
            try {
                if (release.await(10, TimeUnit.SECONDS)) {
                    return "late";
                }
            } catch (InterruptedException ignored) {
                // keeps going, as a decompiler that never checks would
            }
        }
    }

    private static void waitUntil(java.util.function.BooleanSupplier condition) throws InterruptedException {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (!condition.getAsBoolean()) {
            assertTrue("condition not met in time", System.nanoTime() < end);
            Thread.sleep(5);
        }
    }

    @Test
    public void returnsResultsAndPassesExceptionsThrough() {
        DecompileRunner runner = new DecompileRunner(2, 1_000, 5_000);
        assertEquals("ok", runner.run("a", () -> "ok"));
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> runner.run("b", () -> {
                    throw new IllegalArgumentException("bad class");
                }));
        assertEquals("bad class", e.getMessage());
        // A stack overflow in the worker is an ordinary failure for the caller, not an Error on its thread.
        assertThrows(IllegalStateException.class, () -> runner.run("c", () -> {
            throw new StackOverflowError();
        }));
        assertEquals(0, runner.busyWorkers());
    }

    @Test
    public void workerThatNeverFinishesTimesOutAndKeepsItsPermitUntilItEnds() throws Exception {
        DecompileRunner runner = new DecompileRunner(1, 50, 600);
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger starts = new AtomicInteger();

        long t0 = System.nanoTime();
        DecompileTimeoutException timeout = assertThrows(DecompileTimeoutException.class,
                () -> runner.run("stuck", () -> {
                    starts.incrementAndGet();
                    return stubborn(started, release);
                }));
        long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
        assertTrue("waited " + ms + " ms", ms >= 590 && ms < 3_000);
        assertEquals(600, timeout.deadlineMs());
        assertTrue(started.await(1, TimeUnit.SECONDS));

        // The stuck worker still holds the only permit: another class is refused, not run beside it.
        assertEquals(1, runner.busyWorkers());
        assertThrows(CacheBusyException.class, () -> runner.run("other", () -> "x"));

        // A retry of the same class is answered at once: no second worker, and no second wait for the deadline.
        long t1 = System.nanoTime();
        for (int i = 0; i < 3; i++) {
            assertThrows(DecompileTimeoutException.class, () -> runner.run("stuck", () -> {
                starts.incrementAndGet();
                return "second";
            }));
        }
        long retries = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t1);
        assertTrue("three retries took " + retries + " ms", retries < 300);
        assertEquals(1, starts.get());
        assertEquals(1, runner.busyWorkers());

        // Once the worker really ends, its permit and its key are free again.
        release.countDown();
        waitUntil(() -> runner.busyWorkers() == 0);
        assertEquals("x", runner.run("other", () -> "x"));
        assertEquals("second", runner.run("stuck", () -> "second"));
    }

    @Test
    public void aKeyHasOneWorkerAndAnotherTaskForItRunsWhenThatWorkerEnds() throws Exception {
        DecompileRunner runner = new DecompileRunner(4, 5_000, 5_000);
        CountDownLatch firstStarted = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger atOnce = new AtomicInteger();
        AtomicInteger mostAtOnce = new AtomicInteger();
        java.util.concurrent.ExecutorService callers = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            // The whole class and one of its methods are two tasks for one key.
            java.util.concurrent.Future<String> whole = callers.submit(() -> runner.run("class", () -> {
                mostAtOnce.accumulateAndGet(atOnce.incrementAndGet(), Math::max);
                String out = stubborn(firstStarted, release);
                atOnce.decrementAndGet();
                return out;
            }));
            assertTrue(firstStarted.await(2, TimeUnit.SECONDS));
            java.util.concurrent.Future<String> method = callers.submit(() -> runner.run("class", () -> {
                mostAtOnce.accumulateAndGet(atOnce.incrementAndGet(), Math::max);
                atOnce.decrementAndGet();
                return "method";
            }));
            Thread.sleep(150);
            assertTrue(!method.isDone());
            assertEquals(1, runner.busyWorkers());

            release.countDown();
            assertEquals("late", whole.get(2, TimeUnit.SECONDS));
            // Its own result, not the other task's.
            assertEquals("method", method.get(2, TimeUnit.SECONDS));
            assertEquals(1, mostAtOnce.get());
        } finally {
            release.countDown();
            callers.shutdownNow();
        }
    }

    @Test
    public void aTaskWaitingForItsKeyIsBusyAfterThePermitWaitAndTimedOutOnceTheWorkerIsOverdue() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        java.util.concurrent.ExecutorService callers = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            // The worker is within its deadline when the permit wait ends: busy, try again.
            DecompileRunner patient = new DecompileRunner(4, 100, 5_000);
            CountDownLatch started = new CountDownLatch(1);
            callers.submit(() -> patient.run("class", () -> stubborn(started, release)));
            assertTrue(started.await(2, TimeUnit.SECONDS));
            AtomicInteger starts = new AtomicInteger();
            assertThrows(CacheBusyException.class, () -> patient.run("class", starts::incrementAndGet));

            // The worker passes its deadline while the other task waits: that task times out with it, then and there.
            DecompileRunner quick = new DecompileRunner(4, 5_000, 400);
            CountDownLatch startedToo = new CountDownLatch(1);
            callers.submit(() -> quick.run("class", () -> stubborn(startedToo, release)));
            assertTrue(startedToo.await(2, TimeUnit.SECONDS));
            long t0 = System.nanoTime();
            assertThrows(DecompileTimeoutException.class, () -> quick.run("class", starts::incrementAndGet));
            long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
            assertTrue("waited " + ms + " ms", ms < 3_000);
            assertEquals(0, starts.get());
            assertEquals(1, quick.busyWorkers());
        } finally {
            release.countDown();
            callers.shutdownNow();
        }
    }

    @Test
    public void oneGroupLeavesAPermitForTheOthers() throws Exception {
        DecompileRunner runner = new DecompileRunner(4, 50, 100);
        CountDownLatch release = new CountDownLatch(1);
        try {
            // Three classes that never finish in one engine: each takes a slot and times out.
            for (String heavy : java.util.List.of("vineflower:A", "vineflower:B", "vineflower:C")) {
                assertThrows(DecompileTimeoutException.class,
                        () -> runner.run(heavy, "vineflower", () -> stubborn(new CountDownLatch(1), release)));
            }
            assertEquals(3, runner.busyWorkers());
            // The fourth slot is not that engine's to take ...
            AtomicInteger starts = new AtomicInteger();
            assertThrows(CacheBusyException.class, () -> runner.run("vineflower:D", "vineflower", starts::incrementAndGet));
            assertEquals(0, starts.get());
            // ... so the other engine still runs, for one of those classes or any other.
            assertEquals("fallback", runner.run("cfr:A", "cfr", () -> "fallback"));
            assertEquals("other", runner.run("cfr:D", "cfr", () -> "other"));
            assertEquals(3, runner.busyWorkers());
        } finally {
            release.countDown();
        }
        waitUntil(() -> runner.busyWorkers() == 0);
        assertEquals(1, (int) runner.run("vineflower:D", "vineflower", () -> 1));

        // Tasks in no group share only the limit for all.
        DecompileRunner ungrouped = new DecompileRunner(2, 50, 100);
        CountDownLatch releaseToo = new CountDownLatch(1);
        try {
            for (String key : java.util.List.of("A", "B")) {
                assertThrows(DecompileTimeoutException.class,
                        () -> ungrouped.run(key, () -> stubborn(new CountDownLatch(1), releaseToo)));
            }
            assertEquals(2, ungrouped.busyWorkers());
            assertThrows(CacheBusyException.class, () -> ungrouped.run("C", () -> "x"));
        } finally {
            releaseToo.countDown();
        }
    }

    @Test
    public void workerThatStopsAtItsCancelFlagEndsAtTheDeadlineAndKeepsNothing() throws Exception {
        DecompileRunner runner = new DecompileRunner(1, 50, 100);
        CountDownLatch ended = new CountDownLatch(1);
        java.util.List<String> kept = new java.util.concurrent.CopyOnWriteArrayList<>();
        assertThrows(DecompileTimeoutException.class, () -> runner.<String>run("k", "vineflower", () -> {
            java.util.function.BooleanSupplier cancelled = DecompileRunner.cancellation();
            while (!cancelled.getAsBoolean()) {
                Thread.onSpinWait();
            }
            ended.countDown();
            // What it has is a part of the class: a stopped decompile says so, as Vineflower's engine does.
            throw new DecompileTimeoutException("stopped at the deadline");
        }, kept::add));
        assertTrue(ended.await(2, TimeUnit.SECONDS));
        waitUntil(() -> runner.busyWorkers() == 0);
        assertTrue(kept.isEmpty());
        assertEquals("next", runner.run("k", "vineflower", () -> "next", kept::add));
        assertTrue(kept.isEmpty());
    }

    @Test
    public void aResultThatArrivesAfterTheDeadlineIsKeptForTheNextRequest() throws Exception {
        // A decompiler that never reads the cancel flag, as CFR: what it returns is the whole class, however late.
        DecompileRunner runner = new DecompileRunner(1, 50, 150);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger starts = new AtomicInteger();
        java.util.List<String> kept = new java.util.concurrent.CopyOnWriteArrayList<>();
        Supplier<String> slow = () -> {
            starts.incrementAndGet();
            return stubborn(new CountDownLatch(1), release);
        };
        try {
            assertThrows(DecompileTimeoutException.class, () -> runner.run("k", "cfr", slow, kept::add));
            // While it runs, a retry is answered at once and starts nothing.
            assertThrows(DecompileTimeoutException.class, () -> runner.run("k", "cfr", slow, kept::add));
            assertTrue(kept.isEmpty());
        } finally {
            release.countDown();
        }
        waitUntil(() -> runner.busyWorkers() == 0);
        // The result was handed over before the key was free: no request can start a second decompile in between.
        assertEquals(java.util.List.of("late"), kept);
        assertEquals(1, starts.get());

        // A result that arrives in time goes to its caller only.
        assertEquals("quick", runner.run("k", "cfr", () -> "quick", kept::add));
        assertEquals(java.util.List.of("late"), kept);
    }

    @Test
    public void cancellationOffAWorkerIsTheCallersInterruptFlag() {
        java.util.function.BooleanSupplier c = DecompileRunner.cancellation();
        assertTrue(!c.getAsBoolean());
        assertEquals(Boolean.TRUE, DecompileRunner.withCancellation(() -> true, () -> DecompileRunner.cancellation().getAsBoolean()));
        assertTrue(!DecompileRunner.cancellation().getAsBoolean());
    }

    @Test
    public void closeCancelsAndInterruptsTheWorkersAnswersTheirCallersAndRefusesNewWork() throws Exception {
        DecompileRunner runner = new DecompileRunner(2, 5_000, 30_000);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch bothStarted = new CountDownLatch(2);
        CountDownLatch sawItsFlag = new CountDownLatch(1);
        CountDownLatch interrupted = new CountDownLatch(1);
        java.util.concurrent.ExecutorService callers = java.util.concurrent.Executors.newFixedThreadPool(3);
        try {
            // One decompile reads its cancel flag, as Vineflower does between methods ...
            java.util.concurrent.Future<String> checks = callers.submit(() -> runner.run("checks", () -> {
                java.util.function.BooleanSupplier cancelled = DecompileRunner.cancellation();
                bothStarted.countDown();
                while (!cancelled.getAsBoolean()) {
                    Thread.onSpinWait();
                }
                sawItsFlag.countDown();
                throw new DecompileTimeoutException("stopped");
            }));
            // ... the other reads nothing, as CFR, and only notes that it was interrupted.
            java.util.concurrent.Future<String> stubborn = callers.submit(() -> runner.run("stubborn", () -> {
                bothStarted.countDown();
                while (true) {
                    try {
                        if (release.await(10, TimeUnit.SECONDS)) {
                            return "late";
                        }
                    } catch (InterruptedException e) {
                        interrupted.countDown();
                    }
                }
            }));
            assertTrue(bothStarted.await(2, TimeUnit.SECONDS));
            // A request for another part of the class that is still being read waits for its key.
            java.util.concurrent.Future<String> waiting = callers.submit(() -> runner.run("stubborn", () -> "second"));
            Thread.sleep(100);

            runner.close();

            assertTrue(sawItsFlag.await(2, TimeUnit.SECONDS));
            assertTrue(interrupted.await(2, TimeUnit.SECONDS));
            // No caller is left waiting for the 30 s deadline, whether its worker ended or not.
            for (java.util.concurrent.Future<String> caller : java.util.List.of(checks, stubborn, waiting)) {
                java.util.concurrent.ExecutionException e = assertThrows(java.util.concurrent.ExecutionException.class,
                        () -> caller.get(2, TimeUnit.SECONDS));
                assertTrue(String.valueOf(e.getCause()), e.getCause() instanceof CacheBusyException
                        || e.getCause() instanceof DecompileTimeoutException);
            }
            AtomicInteger starts = new AtomicInteger();
            assertThrows(CacheBusyException.class, () -> runner.run("new", starts::incrementAndGet));
            assertThrows(CacheBusyException.class, () -> runner.run("stubborn", starts::incrementAndGet));
            assertEquals(0, starts.get());
            // What cannot be stopped is all that is left.
            waitUntil(() -> runner.busyWorkers() == 1);
        } finally {
            release.countDown();
            callers.shutdownNow();
        }
        waitUntil(() -> runner.busyWorkers() == 0);
    }

    @Test
    public void workersAreNamedDaemonsThatKeepNothingOfTheCallingThread() throws Exception {
        DecompileRunner runner = new DecompileRunner(1, 1_000, 5_000);
        ClassLoader foreign = new ClassLoader(null) { };
        Thread caller = Thread.currentThread();
        ClassLoader before = caller.getContextClassLoader();
        // What a product hangs on its request threads (the user, the request, a transaction) for child threads.
        InheritableThreadLocal<String> ofTheRequest = new InheritableThreadLocal<>();
        ofTheRequest.set("request state");
        caller.setContextClassLoader(foreign);
        try {
            Object[] seen = runner.run("t", () -> new Object[]{
                    Thread.currentThread().isDaemon(), Thread.currentThread().getContextClassLoader(),
                    ofTheRequest.get(), Thread.currentThread().getName()});
            assertEquals(Boolean.TRUE, seen[0]);
            assertTrue(seen[1] != foreign);
            assertEquals(null, seen[2]);
            // The plugin's prefix, as its other threads have: the way to find them in a thread dump.
            assertTrue((String) seen[3], ((String) seen[3]).startsWith("rest-api-browser-decompile-"));
        } finally {
            caller.setContextClassLoader(before);
            ofTheRequest.remove();
        }
    }
}
