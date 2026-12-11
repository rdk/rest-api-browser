import { useEffect, useState } from 'preact/hooks';
import { bomOf, HEX_MAX, HEX_WIDTH, hexRow, rawFacts } from '../../core/rawbytes';
import type { RunResult } from '../../core/responsetext';
import { formatBytes } from '../../core/responsestats';
import { VirtualList } from '../VirtualList';
import { TextView } from './TextView';
import type { Step } from './useFind';

/** The body's first bytes, read from its Blob once per result; null until read, or when there is no Blob. */
function useHead(result: RunResult, max: number): Uint8Array | null {
  const [head, setHead] = useState<{ result: RunResult; bytes: Uint8Array } | null>(null);
  useEffect(() => {
    let live = true;
    const blob = result.blob;
    if (!blob) return;
    blob.slice(0, max).arrayBuffer().then(
      (buf) => live && setHead({ result, bytes: new Uint8Array(buf) }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [result, max]);
  return head?.result === result ? head.bytes : null;
}

/** The first HEX_MAX bytes of a binary answer: offset, hex and ASCII, sixteen bytes a row. */
function HexView({ result }: { result: RunResult }) {
  const bytes = useHead(result, HEX_MAX);
  if (!result.blob) return <div class="rab-n-response-state rab-n-subtle">The bytes of this answer were not kept: send the request again to see them.</div>;
  if (!bytes) return <div class="rab-n-response-state rab-n-subtle"><span class="rab-n-spinner" aria-hidden="true" /> Reading the bytes…</div>;
  const rows = Math.ceil(bytes.length / HEX_WIDTH);
  return (
    <div class="rab-n-code-wrap rab-n-hex" data-testid="hex-view">
      <div class="rab-n-raw-facts" role="note">
        Binary ({result.contentType || 'no content type'}):{' '}
        {bytes.length < result.size ? `the first ${formatBytes(bytes.length)} of ${formatBytes(result.size)}` : formatBytes(result.size)}.
        Download saves all of it, as received.
      </div>
      <VirtualList
        className="rab-n-code rab-n-code-raw"
        count={rows}
        rowHeight={20}
        focusable
        renderRow={(i) => {
          const r = hexRow(bytes, i);
          return (
            <div class="rab-n-line rab-n-hex-row">
              <span class="rab-n-hex-offset">{r.offset}</span>
              <span class="rab-n-hex-bytes">{r.hex}</span>
              <span class="rab-n-hex-ascii">{r.ascii}</span>
            </div>
          );
        }}
      />
    </div>
  );
}

/**
 * The Raw tab: the body exactly as received (decoded with its charset), with what is needed to trust it (bytes,
 * charset, lines, line endings, byte order mark); a binary body as a hex dump of its first bytes.
 */
export function RawView({ result, needle, step, onFound, wrap }: {
  result: RunResult; needle: string; step: Step; onFound: (count: number, index: number, forNeedle: string) => void; wrap: boolean;
}) {
  const head = useHead(result, 4);
  if (result.kind === 'empty' || result.size === 0) return <div class="rab-n-response-state rab-n-subtle">No content.</div>;
  if (result.kind === 'binary' || result.text === undefined) return <HexView result={result} />;
  return (
    <div class="rab-n-raw" data-testid="raw-view">
      <div class="rab-n-raw-facts" data-testid="raw-facts">{rawFacts(result, head ? bomOf(head) : result.blob ? undefined : null).join(' · ')}</div>
      <TextView text={result.text} needle={needle} step={step} onFound={onFound} wrap={wrap} />
    </div>
  );
}
