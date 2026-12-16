package com.atlassian.labs.restbrowser.decompile;

import com.atlassian.labs.restbrowser.inspect.SingleFlightLruCache.CacheBusyException;

import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Runs each decompile on its own daemon thread against a deadline for the whole class: at most {@code maxConcurrent}
 * at a time, and one per key. The key names what the engine reads (a class of a bundle, and the engine), not the
 * part of it a request asked for, so a class takes one worker however many of its methods are requested.
 * <p>
 * The caller waits up to the deadline; then it sets the worker's cancel flag and gets a
 * {@link DecompileTimeoutException}. That does not stop the worker. The engine reads the flag through
 * {@link #cancellation()}: Vineflower only where one method ends and the next begins (on its own pool thread too; an
 * interrupt would only end the wait for that pool, not the work), never inside a method, so a method that makes it run
 * away keeps running; CFR never reads it; and Java 21 has no way to kill a thread. Such a worker keeps its key and its
 * permit until it really ends:
 * <ul>
 *     <li>a later request for its key gets the {@link DecompileTimeoutException} at once: it does not wait for the
 *     deadline again, and no second worker starts for the same class;</li>
 *     <li>a stuck decompile still counts against the limit instead of burning a core unseen;</li>
 *     <li>the workers of one group (an engine) take at most all permits but one, so that the other engine, which
 *     the timeout's hint recommends, always has a permit to wait for.</li>
 * </ul>
 * A request for a key whose worker is still within its deadline (another part of the same class) waits for that
 * worker to end, as it would wait for a permit, and then runs its own task.
 * <p>
 * What a task returns is taken as its whole result, however late: a decompile that stops because of its cancel flag
 * throws ({@link DecompileTimeoutException}) instead of returning the part it has. A result that arrives after its
 * caller gave up is handed to the {@code late} consumer of {@link #run(Object, Object, Supplier, Consumer)}, which
 * keeps it for the next request; without that, a class that needs longer than the deadline could never be served.
 * <p>
 * {@link #close()} is for the plugin's shutdown: it cancels and interrupts every worker, answers their callers and
 * starts nothing more. A worker that reads neither the flag nor the interrupt still runs to its end, and holds the
 * plugin's class loader until then.
 */
public class DecompileRunner {

    /** The decompile did not finish within the deadline; its worker may still be running. */
    public static final class DecompileTimeoutException extends RuntimeException {
        private final long deadlineMs;

        public DecompileTimeoutException(long deadlineMs) {
            super("decompile-timeout: no result within " + deadlineMs + " ms");
            this.deadlineMs = deadlineMs;
        }

        /** A decompiler that stopped because its worker was cancelled at the deadline. */
        public DecompileTimeoutException(String message) {
            super(message);
            this.deadlineMs = -1L;
        }

        public long deadlineMs() {
            return deadlineMs;
        }
    }

    /**
     * One worker: its result for the caller that started it, and its end (or the runner's closing) for the callers
     * that wait for its key.
     */
    private static final class Running {
        final CompletableFuture<Object> result = new CompletableFuture<>();
        final AtomicBoolean cancelled = new AtomicBoolean();
        /** Set by whoever is first: the worker with its result, which its caller then takes, or the caller giving up. */
        final AtomicBoolean settled = new AtomicBoolean();
        final CountDownLatch ended = new CountDownLatch(1);
        final long deadlineNanos;
        Thread thread;

        Running(long deadlineNanos) {
            this.deadlineNanos = deadlineNanos;
        }

        /** Past its deadline: its caller gave up, or would at this moment. */
        boolean overdue(long nowNanos) {
            return cancelled.get() || nowNanos - deadlineNanos >= 0L;
        }
    }

    private static final Object NO_GROUP = new Object();

    private static final AtomicInteger THREADS = new AtomicInteger();
    private static final ThreadLocal<BooleanSupplier> CANCELLATION = new ThreadLocal<>();

    /**
     * Whether the decompile running on this thread was cancelled. Off a worker, it is whether this thread is
     * interrupted (read from any thread, as Vineflower's pool threads do).
     */
    public static BooleanSupplier cancellation() {
        BooleanSupplier own = CANCELLATION.get();
        if (own != null) {
            return own;
        }
        Thread caller = Thread.currentThread();
        return caller::isInterrupted;
    }

    /** Runs {@code task} on this thread with {@code cancelled} as its {@link #cancellation()}. */
    public static <T> T withCancellation(BooleanSupplier cancelled, Supplier<T> task) {
        BooleanSupplier before = CANCELLATION.get();
        CANCELLATION.set(cancelled);
        try {
            return task.get();
        } finally {
            if (before == null) {
                CANCELLATION.remove();
            } else {
                CANCELLATION.set(before);
            }
        }
    }

    private final Semaphore permits;
    private final int maxPerGroup;
    private final Map<Object, Semaphore> groupPermits = new ConcurrentHashMap<>();
    private final long permitWaitMs;
    private final long deadlineMs;
    private final Map<Object, Running> running = new ConcurrentHashMap<>();
    private volatile boolean closed;

    public DecompileRunner(int maxConcurrent, long permitWaitMs, long deadlineMs) {
        int max = Math.max(1, maxConcurrent);
        this.permits = new Semaphore(max);
        this.maxPerGroup = Math.max(1, max - 1);
        this.permitWaitMs = Math.max(0L, permitWaitMs);
        this.deadlineMs = Math.max(1L, deadlineMs);
    }

    public long deadlineMs() {
        return deadlineMs;
    }

    /** Workers that hold a permit now, finished or not. */
    public int busyWorkers() {
        return running.size();
    }

    /**
     * Stops what can be stopped, for a plugin that is disabled or upgraded: sets every worker's cancel flag and
     * interrupts it, answers the callers that wait for one, and refuses new work from then on.
     */
    public void close() {
        closed = true;
        for (Running worker : running.values()) {
            worker.cancelled.set(true);
            worker.result.completeExceptionally(shutDown());
            // Callers waiting for its key: they find the runner closed and leave.
            worker.ended.countDown();
            Thread thread = worker.thread;
            if (thread != null) {
                thread.interrupt();
            }
        }
    }

    private static CacheBusyException shutDown() {
        return new CacheBusyException("The decompiler was shut down");
    }

    /** Runs {@code task} for {@code key} in no group: only the limit for all workers applies. */
    public <T> T run(Object key, Supplier<T> task) {
        return run(key, NO_GROUP, task);
    }

    /** Runs {@code task} for {@code key}; a result that arrives after the deadline is dropped. */
    public <T> T run(Object key, Object group, Supplier<T> task) {
        return run(key, group, task, null);
    }

    /**
     * Runs {@code task} for {@code key} on a worker and returns its result.
     *
     * @param key   what is decompiled: one worker runs for it at a time
     * @param group whose share of the permits the worker counts against (the engine)
     * @param late  gets the result of a worker that finished after this caller gave up at the deadline; called on the
     *              worker's thread before the key is free, so the next request finds either the worker or the result
     * @throws CacheBusyException        when no permit frees up within the permit wait, or the key's worker is still
     *                                   within its deadline by then
     * @throws DecompileTimeoutException when the worker has no result by the deadline, or the key's earlier worker
     *                                   ran past its deadline and has not ended
     */
    @SuppressWarnings("unchecked")
    public <T> T run(Object key, Object group, Supplier<T> task, Consumer<? super T> late) {
        long waitEndNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(permitWaitMs);
        while (true) {
            if (closed) {
                throw shutDown();
            }
            Running current = running.get(key);
            if (current == null) {
                Running own = start(key, group == null ? NO_GROUP : group, (Supplier<Object>) task,
                        (Consumer<Object>) late, waitEndNanos);
                if (own != null) {
                    return (T) await(own);
                }
                continue; // another request started a worker for this key first
            }
            long now = System.nanoTime();
            if (current.overdue(now)) {
                // Nothing can stop it and it would run away the same way again: the answer is known at once.
                current.cancelled.set(true);
                throw new DecompileTimeoutException(deadlineMs);
            }
            if (now - waitEndNanos >= 0L) {
                throw new CacheBusyException("Another decompile of the same class is still running");
            }
            try {
                current.ended.await(Math.min(waitEndNanos, current.deadlineNanos) - now, TimeUnit.NANOSECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new CacheBusyException("Interrupted while waiting for a decompile of the same class", e);
            }
        }
    }

    /** A new worker for {@code key}, or null when another request's worker took the key in the meantime. */
    private Running start(Object key, Object group, Supplier<Object> task, Consumer<Object> late, long waitEndNanos) {
        // The group's permit first: a request waiting for its own engine's share must not hold a permit of all.
        Semaphore ofGroup = groupPermits.computeIfAbsent(group,
                g -> new Semaphore(g == NO_GROUP ? Integer.MAX_VALUE : maxPerGroup));
        acquire(ofGroup, waitEndNanos);
        try {
            acquire(permits, waitEndNanos);
        } catch (RuntimeException e) {
            ofGroup.release();
            throw e;
        }
        Running self = new Running(System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(deadlineMs));
        Runnable release = () -> {
            running.remove(key, self);
            permits.release();
            ofGroup.release();
            self.ended.countDown();
        };
        Runnable body = () -> {
            Object value = null;
            Throwable failure = null;
            try {
                value = withCancellation(self.cancelled::get, task);
            } catch (Throwable t) {
                failure = t;
            }
            try {
                if (!self.settled.compareAndSet(false, true) && failure == null && late != null && !closed) {
                    // The caller gave up at the deadline, and here is the whole result after all.
                    late.accept(value);
                }
            } catch (RuntimeException ignored) {
                // not kept, then: the next request decompiles again
            } finally {
                // The key and the permits are free before the caller has its answer, so its next request finds them.
                release.run();
            }
            if (failure != null) {
                self.result.completeExceptionally(failure);
            } else {
                self.result.complete(value);
            }
        };
        // A worker may outlive the request, and the plugin: it takes nothing of the request thread with it, neither
        // the inheritable thread-locals (false below) nor the context class loader. The name starts as the plugin's
        // other threads do, so a thread dump shows whose it is.
        Thread worker = new Thread(null, body, "rest-api-browser-decompile-" + THREADS.incrementAndGet(), 0, false);
        worker.setDaemon(true);
        worker.setContextClassLoader(DecompileRunner.class.getClassLoader());
        self.thread = worker;
        if (running.putIfAbsent(key, self) != null) {
            permits.release();
            ofGroup.release();
            return null;
        }
        try {
            if (closed) {
                // close() may have read the workers before this one was among them
                throw shutDown();
            }
            worker.start();
        } catch (RuntimeException | Error e) {
            release.run();
            throw e;
        }
        return self;
    }

    private static void acquire(Semaphore semaphore, long waitEndNanos) {
        try {
            if (!semaphore.tryAcquire(waitEndNanos - System.nanoTime(), TimeUnit.NANOSECONDS)) {
                throw new CacheBusyException("Too many concurrent decompiles; timed out waiting for a slot");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new CacheBusyException("Interrupted while waiting for a decompile slot", e);
        }
    }

    private Object await(Running current) {
        try {
            try {
                return current.result.get(deadlineMs, TimeUnit.MILLISECONDS);
            } catch (TimeoutException e) {
                if (current.settled.compareAndSet(false, true)) {
                    current.cancelled.set(true);
                    throw new DecompileTimeoutException(deadlineMs);
                }
                // The worker finished at this very moment: its result is on its way here.
                return current.result.get();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new CacheBusyException("Interrupted while waiting for a decompile", e);
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof RuntimeException re) {
                throw re;
            }
            if (cause instanceof StackOverflowError) {
                // It overflowed the worker's stack, not the caller's: an ordinary failure for this class.
                throw new IllegalStateException("The decompiler overflowed its stack", cause);
            }
            if (cause instanceof Error err) {
                throw err;
            }
            throw new IllegalStateException(cause);
        }
    }
}
