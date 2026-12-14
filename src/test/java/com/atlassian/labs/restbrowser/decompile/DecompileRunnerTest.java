package com.atlassian.labs.restbrowser.decompile;

import com.atlassian.labs.restbrowser.decompile.DecompileRunner.DecompileTimeoutException;
import com.atlassian.labs.restbrowser.inspect.SingleFlightLruCache.CacheBusyException;
import org.junit.Test;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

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
        DecompileRunner runner = new DecompileRunner(1, 50, 150);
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
        assertTrue("waited " + ms + " ms", ms >= 140 && ms < 3_000);
        assertEquals(150, timeout.deadlineMs());
        assertTrue(started.await(1, TimeUnit.SECONDS));

        // The stuck worker still holds the only permit: another class is refused, not run beside it.
        assertEquals(1, runner.busyWorkers());
        assertThrows(CacheBusyException.class, () -> runner.run("other", () -> "x"));

        // A retry of the same class joins the running worker instead of starting a second one.
        assertThrows(DecompileTimeoutException.class, () -> runner.run("stuck", () -> {
            starts.incrementAndGet();
            return "second";
        }));
        assertEquals(1, starts.get());

        // Once the worker really ends, its permit is free again.
        release.countDown();
        waitUntil(() -> runner.busyWorkers() == 0);
        assertEquals("x", runner.run("other", () -> "x"));
    }

    @Test
    public void workerThatChecksForCancellationEndsAtTheDeadlineAndItsResultIsDropped() throws Exception {
        DecompileRunner runner = new DecompileRunner(1, 50, 100);
        CountDownLatch ended = new CountDownLatch(1);
        assertThrows(DecompileTimeoutException.class, () -> runner.run("k", () -> {
            java.util.function.BooleanSupplier cancelled = DecompileRunner.cancellation();
            while (!cancelled.getAsBoolean()) {
                Thread.onSpinWait();
            }
            ended.countDown();
            return "partial";
        }));
        assertTrue(ended.await(2, TimeUnit.SECONDS));
        waitUntil(() -> runner.busyWorkers() == 0);
        assertEquals("next", runner.run("k", () -> "next"));
    }

    @Test
    public void cancellationOffAWorkerIsTheCallersInterruptFlag() {
        java.util.function.BooleanSupplier c = DecompileRunner.cancellation();
        assertTrue(!c.getAsBoolean());
        assertEquals(Boolean.TRUE, DecompileRunner.withCancellation(() -> true, () -> DecompileRunner.cancellation().getAsBoolean()));
        assertTrue(!DecompileRunner.cancellation().getAsBoolean());
    }

    @Test
    public void workersAreDaemonsAndDoNotKeepTheCallersContextLoader() throws Exception {
        DecompileRunner runner = new DecompileRunner(1, 1_000, 5_000);
        ClassLoader foreign = new ClassLoader(null) { };
        Thread caller = Thread.currentThread();
        ClassLoader before = caller.getContextClassLoader();
        caller.setContextClassLoader(foreign);
        try {
            Object[] seen = runner.run("t", () -> new Object[]{
                    Thread.currentThread().isDaemon(), Thread.currentThread().getContextClassLoader()});
            assertEquals(Boolean.TRUE, seen[0]);
            assertTrue(seen[1] != foreign);
        } finally {
            caller.setContextClassLoader(before);
        }
    }
}
