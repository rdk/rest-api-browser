import { useEffect, useMemo, useState } from 'preact/hooks';
import { replyJob, replyLang, SLICE_FROM, type ReplyLang } from '../../core/reply';
import type { RunResult } from '../../core/responsetext';
import { runJob, type Job, type LineModel } from '../../lib/json-lines';

/** How long one slice of formatting may hold the page, in milliseconds. */
export const SLICE_MS = 8;

/** Runs `fn` after the current task, before timers (a message to ourselves), or on a timer where there is no channel. */
function nextTask(fn: () => void): () => void {
  if (typeof MessageChannel === 'undefined') {
    const t = setTimeout(fn, 0);
    return () => clearTimeout(t);
  }
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    fn();
  };
  channel.port2.postMessage(null);
  return () => {
    channel.port1.onmessage = null;
    channel.port1.close();
  };
}

export interface ReplyModel {
  lang: ReplyLang | null;
  /** The lines, once built; null while building, or when the text could not be formatted (see `failed`). */
  model: LineModel | null;
  /** How far the build got, 0 to 1, while it runs in slices; null when it is not running. */
  progress: number | null;
  /** The text is not what its type says (not JSON, not well-formed XML): it is shown as received. */
  failed: boolean;
}

interface Built {
  job: Job<LineModel | null>;
  model: LineModel | null;
  progress: number | null;
}

/**
 * The Reply view's line model of a result. A small body is formatted at once; a big one in slices of SLICE_MS, each
 * leaving the page free (scrolling, typing, Cancel), with its progress meanwhile. A new result, or the view going
 * away, stops the slices of the old one.
 */
export function useReplyModel(result: RunResult | null): ReplyModel {
  const lang = result ? replyLang(result) : null;
  const job = useMemo(() => (result ? replyJob(result) : null), [result]);
  const small = !!job && (result?.text?.length ?? 0) <= SLICE_FROM;
  const now = useMemo(() => (job && small ? runJob(job) : undefined), [job, small]);
  const [built, setBuilt] = useState<Built | null>(null);

  useEffect(() => {
    if (!job || small) return;
    let live = true;
    let cancel = () => undefined as void;
    const slice = () => {
      if (!live) return;
      const clock = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
      const deadline = clock() + SLICE_MS;
      const step = job(() => clock() > deadline);
      if (!live) return;
      if (step.done) {
        setBuilt({ job, model: step.value, progress: null });
      } else {
        setBuilt({ job, model: null, progress: step.progress });
        cancel = nextTask(slice);
      }
    };
    cancel = nextTask(slice);
    return () => {
      live = false;
      cancel();
    };
  }, [job, small]);

  if (!job) return { lang, model: null, progress: null, failed: false };
  if (small) return { lang, model: now ?? null, progress: null, failed: now === null };
  if (built?.job !== job) return { lang, model: null, progress: 0, failed: false };
  return { lang, model: built.model, progress: built.progress, failed: built.progress === null && built.model === null };
}
