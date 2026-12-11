import { useEffect, useState } from 'preact/hooks';
import { CLIPBOARD_MAX } from '../../core/export/exchange';
import { buildExport, EXPORT_FORMATS, previewOf, type ExportFormatId, type ExportOutput } from '../../core/export/formats';
import type { RunResult } from '../../core/responsetext';
import { formatBytes } from '../../core/responsestats';
import { tipProps } from '../../core/uitips';
import { copyText, download, useFlash } from '../bits';

let lastFormat: ExportFormatId = 'markdown';

/**
 * The Export tab: the whole exchange (or the request as a command) in the format the next step needs, previewed by
 * its first lines, copied or saved. Credentials are left out unless "Include credentials" is on, and that switch is
 * off every time the tab opens. A big export is built from the body's own text in parts and offered as a download
 * only past CLIPBOARD_MAX.
 */
export function ExportView({ result, baseUrl }: { result: RunResult; baseUrl: string }) {
  const [format, setFormat] = useState<ExportFormatId>(lastFormat);
  const [credentials, setCredentials] = useState(false);
  const [built, setBuilt] = useState<{ key: string; output?: ExportOutput; error?: string } | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle');
  const flash = useFlash<'done' | 'failed'>(setCopyState);
  const key = `${format}:${credentials}`;

  useEffect(() => {
    let live = true;
    const origin = typeof location !== 'undefined' ? location.origin : 'http://localhost';
    buildExport(format, result, { credentials, origin, baseUrl }).then(
      (output) => live && setBuilt({ key, output }),
      (e) => live && setBuilt({ key, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [format, credentials, result, baseUrl, key]);

  const current = built?.key === key ? built : null;
  const output = current?.output;
  const preview = output ? previewOf(output) : null;
  const tooBig = !!output && output.size > CLIPBOARD_MAX;
  const info = EXPORT_FORMATS.find((f) => f.id === format)!;
  const choose = (id: ExportFormatId) => {
    lastFormat = id;
    setFormat(id);
  };

  return (
    <div class="rab-n-export" data-testid="export-view">
      <div class="rab-n-export-formats" role="radiogroup" aria-label="Export format">
        {(['exchange', 'command'] as const).map((group) => (
          <div key={group} class="rab-n-export-group">
            <div class="rab-n-export-group-title">{group === 'exchange' ? 'The exchange' : 'The request as a command'}</div>
            {EXPORT_FORMATS.filter((f) => f.group === group).map((f) => (
              <label key={f.id} class={'rab-n-export-format' + (f.id === format ? ' on' : '')} {...tipProps({ title: f.label, body: f.description })}>
                <input type="radio" name="rab-n-export-format" value={f.id} checked={f.id === format}
                       data-testid={'export-format-' + f.id} onChange={() => choose(f.id)} />
                {f.label}
              </label>
            ))}
          </div>
        ))}
      </div>
      <div class="rab-n-export-main">
        <div class="rab-n-export-bar">
          <span class="rab-n-export-desc">{info.description}</span>
          <span class="rab-n-spacer" />
          <label class="rab-n-export-creds">
            <input type="checkbox" checked={credentials} data-testid="export-credentials"
                   onChange={(e) => setCredentials((e.target as HTMLInputElement).checked)} />
            Include credentials
          </label>
          <button type="button" class={'rab-n-button' + (copyState === 'done' ? ' copied' : copyState === 'failed' ? ' failed' : '')}
                  data-testid="export-copy" disabled={!output || tooBig}
                  {...tipProps(tooBig
                    ? { title: 'Copy', body: `Too big for the clipboard (${formatBytes(output!.size)}): download it.`, tone: 'warn' }
                    : { title: 'Copy', body: `Copy the ${info.label} export.` })}
                  onClick={async () => {
                    if (!output) return;
                    flash((await copyText(output.parts.join(''))) ? 'done' : 'failed');
                  }}>
            {copyState === 'done' ? 'Copied' : copyState === 'failed' ? 'Failed' : 'Copy'}
          </button>
          <button type="button" class="rab-n-button" data-testid="export-download" disabled={!output}
                  {...tipProps({ title: 'Download', body: output ? `Save ${output.name} (${formatBytes(output.size)}).` : 'Building the export…' })}
                  onClick={() => output && download(new Blob(output.parts, { type: output.mime }), output.name)}>
            Download
          </button>
        </div>
        {output && output.notes.length > 0 && (
          <ul class="rab-n-export-notes" data-testid="export-notes">
            {output.notes.map((n, i) => <li key={i}>{n}</li>)}
          </ul>
        )}
        {current?.error ? (
          <div class="rab-n-headers-note is-error" role="alert">The export failed: {current.error}</div>
        ) : !preview ? (
          <div class="rab-n-headers-note"><span class="rab-n-spinner" aria-hidden="true" /> Building the export…</div>
        ) : (
          <pre class="rab-n-export-preview" data-testid="export-preview" tabIndex={0}>
            {preview.text}
            {preview.more && <span class="rab-n-folded">{'\n'}… the preview ends here; the export has {formatBytes(output!.size)}</span>}
          </pre>
        )}
      </div>
    </div>
  );
}
