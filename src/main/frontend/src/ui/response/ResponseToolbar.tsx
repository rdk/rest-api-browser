import { useEffect, useRef, useState } from 'preact/hooks';
import { statusInfo } from '../../core/explain';
import type { ResponseViewKind, TextOptions } from '../../core/responsetext';
import { downloadOf, textOf } from '../../core/responseviews';
import { tipProps } from '../../core/uitips';
import { clearOnEscape, CopyButton, download, plural } from '../bits';
import { fetchEcho, type RunResult } from '../runner';

/** The rich tooltip of the response's status code. */
export function StatusTip({ status, statusText }: { status: number; statusText: string }) {
  const info = statusInfo(status, statusText);
  return (
    <>
      {(status > 0 || info.title) && <><span class="rab-n-tip-title">{[status || '', info.title].filter(Boolean).join(' ')}</span>{' '}</>}
      <span class="rab-n-tip-text">{info.text}</span>
    </>
  );
}

/** What the toolbar's Copy and Download take from the open tab, in words. */
function whatOf(view: ResponseViewKind, formatted: boolean, reveal: boolean): string {
  if (view === 'stats') return 'the stats and the response\'s headers';
  if (view === 'request') return reveal ? 'the request, hidden values shown' : 'the request, secrets hidden';
  if (view === 'reply') return formatted ? 'the body, formatted' : 'the body';
  return 'the body as received';
}

/** Copies what the open tab shows as text; safe against unmount or switching operations mid-echo fetch. */
export function CopyContentButton({ view, result, baseUrl, formatted, options = {} }: {
  view: ResponseViewKind; result: RunResult; baseUrl: string; formatted: boolean; options?: TextOptions;
}) {
  const current = useRef({ view, result });
  current.current = { view, result };
  const body = view === 'reply' || view === 'raw';
  const off = body && (result.size === 0 || result.kind === 'binary');
  const what = whatOf(view, formatted, !!options.reveal);
  const label = off ? (result.kind === 'binary' ? 'A binary body cannot be copied: download it' : 'Nothing to copy: the body is empty')
    : 'Copy ' + what;
  return (
    <CopyButton look="tool" label={label} doneLabel="Copied" failedLabel="The browser did not allow copying" disabled={off}
                testId="copy-content" tip={{ title: 'Copy content', body: label, tone: off ? 'warn' : undefined }}
                text={async () => {
                  const text = await textOf(view, result, baseUrl, fetchEcho, options);
                  // the tab or the response changed while the text was made: it is not what the user asked for
                  return current.current.view !== view || current.current.result !== result ? undefined : text;
                }} />
  );
}

/** Downloads what the open tab shows; safe against unmount or switching operations mid-echo fetch. */
export function DownloadButton({ view, result, baseUrl, formatted, options = {} }: {
  view: ResponseViewKind; result: RunResult; baseUrl: string; formatted: boolean; options?: TextOptions;
}) {
  const empty = (view === 'reply' || view === 'raw') && result.size === 0;
  const mounted = useRef(true);
  const current = useRef({ view, result });
  current.current = { view, result };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const what = view === 'reply' && !formatted ? 'the body as received' : whatOf(view, formatted, !!options.reveal);
  const label = empty ? 'Nothing to download: the body is empty' : 'Download ' + what;
  return (
    <button class="rab-n-tool" disabled={empty} aria-label={label} data-testid="download"
            {...tipProps({ title: 'Download', body: label, tone: empty ? 'warn' : undefined })}
            onClick={async () => {
              const file = await downloadOf(view, result, baseUrl, fetchEcho, options);
              if (mounted.current && file && current.current.view === view && current.current.result === result) {
                download(file.blob, file.name);
              }
            }}>
      <svg class="rab-n-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 2.5v7.5M5 7.5L8 10.5l3-3M3 13h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

/** Find as you type, 150 ms after the last key; Enter and Shift+Enter step through matches. */
export function FindBox({
  initial, reportedNeedle, onFind, onStep, count, index, unit,
  placeholder = 'Find in response', ariaLabel, inputRef, testId,
}: {
  initial: string; reportedNeedle: string; onFind: (needle: string) => void; onStep: (step: number) => void;
  count: number; index: number; unit: 'line' | 'row';
  placeholder?: string; ariaLabel?: string; inputRef?: { current: HTMLInputElement | null }; testId?: string;
}) {
  const [needle, setNeedle] = useState(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const pending = needle !== reportedNeedle;
  return (
    <div class="rab-n-find" data-testid={testId}>
      <div class="rab-n-find-wrap">
        <svg class="rab-n-svg rab-n-find-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5L13.5 13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <input
          ref={(el) => { if (inputRef) inputRef.current = el; }}
          type="search"
          placeholder={placeholder}
          value={needle}
          onInput={(e) => {
            const v = (e.target as HTMLInputElement).value;
            setNeedle(v);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => {
              timer.current = undefined;
              onFind(v);
            }, 150);
          }}
          onKeyDown={(e) => {
            const cleared = clearOnEscape(e, needle, () => {
              clearTimeout(timer.current);
              timer.current = undefined;
              setNeedle('');
              onFind('');
            });
            if (cleared) return;
            if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.altKey) return;
            e.preventDefault();
            if (timer.current !== undefined) {
              clearTimeout(timer.current);
              timer.current = undefined;
              onFind(needle);
            } else {
              onStep(e.shiftKey ? -1 : 1);
            }
          }}
          aria-label={ariaLabel ?? placeholder}
        />
      </div>
      {needle && (
        <span class="rab-n-subtle rab-n-find-count" data-testid="find-count" aria-live="polite">
          {pending ? '…' : count ? `${index + 1} of ${plural(count, unit)}` : 'no match'}
        </span>
      )}
    </div>
  );
}
