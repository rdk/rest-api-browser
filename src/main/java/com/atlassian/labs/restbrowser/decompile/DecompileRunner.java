package com.atlassian.labs.restbrowser.decompile;

import com.atlassian.labs.restbrowser.inspect.SingleFlightLruCache.CacheBusyException;

import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/**
 * Runs each decompile on its own daemon thread, at most {@code maxConcurrent} at a time, against a deadline for the
 * whole class.
 * <p>
 * The caller waits up to the deadline; then it cancels the worker and gets a {@link DecompileTimeoutException}.
 * Cancelling sets a flag the engine reads through {@link #cancellation()}: Vineflower checks it between passes and
 * methods, on its own pool thread too (an interrupt would only end the wait for that pool, not the work). CFR never
 * checks, and Java 21 has no way to kill a thread, so the worker keeps its permit until it really ends: a stuck
 * decompile still counts against the limit instead of burning a core unseen. A later request for the same key while
 * that worker still runs waits for it instead of starting a second one, and the result of a cancelled worker is never
 * handed out.
 */
public class DecompileRunner {

    /** The decompile did not finish within the deadline; its worker was cancelled. */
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

    private record Running(CompletableFuture<Object> result, AtomicBoolean cancelled) {
    }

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
    private final long permitWaitMs;
    private final long deadlineMs;
    private final Map<Object, Running> running = new ConcurrentHashMap<>();

    public DecompileRunner(int maxConcurrent, long permitWaitMs, long deadlineMs) {
        this.permits = new Semaphore(Math.max(1, maxConcurrent));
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
     * Runs {@code task} for {@code key} on a worker and returns its result.
     *
     * @throws CacheBusyException        when no permit frees up within the permit wait
     * @throws DecompileTimeoutException when the worker has no result by the deadline
     */
    @SuppressWarnings("unchecked")
    public <T> T run(Object key, Supplier<T> task) {
        Running current = running.get(key);
        if (current == null) {
            current = start(key, (Supplier<Object>) task);
        }
        return (T) await(current);
    }

    private Running start(Object key, Supplier<Object> task) {
        try {
            if (!permits.tryAcquire(permitWaitMs, TimeUnit.MILLISECONDS)) {
                throw new CacheBusyException("Too many concurrent decompiles; timed out waiting for a slot");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new CacheBusyException("Interrupted while waiting for a decompile slot", e);
        }
        CompletableFuture<Object> result = new CompletableFuture<>();
        AtomicBoolean cancelled = new AtomicBoolean();
        Running[] self = new Running[1];
        Thread worker = new Thread(() -> {
            try {
                Object value = withCancellation(cancelled::get, task);
                if (cancelled.get()) {
                    // Partial output of a stopped decompile is never cached or handed to a later waiter.
                    result.completeExceptionally(new DecompileTimeoutException(deadlineMs));
                } else {
                    result.complete(value);
                }
            } catch (Throwable t) {
                result.completeExceptionally(t);
            } finally {
                running.remove(key, self[0]);
                permits.release();
            }
        }, "rest-api-browser-decompile-" + THREADS.incrementAndGet());
        worker.setDaemon(true);
        // Never pin the request thread's context loader on a worker that may outlive the request.
        worker.setContextClassLoader(DecompileRunner.class.getClassLoader());
        self[0] = new Running(result, cancelled);
        Running earlier = running.putIfAbsent(key, self[0]);
        if (earlier != null) {
            permits.release();
            return earlier;
        }
        try {
            worker.start();
        } catch (RuntimeException | Error e) {
            running.remove(key, self[0]);
            permits.release();
            throw e;
        }
        return self[0];
    }

    private Object await(Running current) {
        try {
            return current.result().get(deadlineMs, TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            current.cancelled().set(true);
            throw new DecompileTimeoutException(deadlineMs);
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
