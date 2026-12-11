import { useCallback, useMemo } from 'preact/hooks';
import { hasHidden, requestSections, type RequestRow, type RequestSection } from '../../core/requestview';
import type { RunResult } from '../../core/responsetext';
import { buildLines, buildXmlLines } from '../../lib/json-lines';
import { MethodBadge } from '../bits';
import { BrowserHeadersView } from './HeadersView';
import { JsonView } from './JsonView';

const NO_STEP = { n: 0, dir: 1 };

function Rows({ rows, rowTestId }: { rows: RequestRow[]; rowTestId?: string }) {
  return (
    <div class="rab-n-req-rows" role="table">
      {rows.map((r, i) => (
        <div key={i} class="rab-n-req-row" role="row" data-testid={rowTestId}>
          <span class="rab-n-req-name" role="rowheader">{r.name}</span>
          <span class={'rab-n-req-value' + (r.hidden ? ' is-hidden' : '')} role="cell">
            {r.value === '' ? <span class="rab-n-subtle">(empty)</span> : r.value}
            {r.note && <span class="rab-n-req-note"> {r.note}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

/** The body as sent: JSON and XML formatted in the Reply viewer, other text as written. */
function Body({ section }: { section: Extract<RequestSection, { id: 'body' }> }) {
  const onFound = useCallback(() => undefined, []);
  const type = (section.contentType ?? '').toLowerCase().split(';')[0].trim();
  const lang = type === 'application/json' || type.endsWith('+json') ? 'json'
    : type === 'application/xml' || type === 'text/xml' || type.endsWith('+xml') ? 'xml' : null;
  const model = useMemo(
    () => (section.text === undefined || !lang ? null : lang === 'json' ? buildLines(section.text) : buildXmlLines(section.text)),
    [section.text, lang],
  );
  return (
    <section class="rab-n-req-section" aria-label="Body">
      <h3 class="rab-n-stats-title">Body {section.contentType && <span class="rab-n-req-type">{section.contentType}</span>}</h3>
      {section.note && <div class="rab-n-headers-note">{section.note}</div>}
      {section.text !== undefined && (model ? (
        <div class="rab-n-req-body" data-testid="request-body">
          <JsonView model={model} lang={lang!} needle="" step={NO_STEP} onFound={onFound} wrap={model.lines.length <= 2000} />
        </div>
      ) : (
        <pre class="rab-n-req-body rab-n-req-pre" data-testid="request-body">{section.text}</pre>
      ))}
      {section.truncated && <div class="rab-n-headers-note">Only the first 1 MB of the body was kept with the answer.</div>}
    </section>
  );
}

/**
 * The Request tab: the request that produced this answer, as it was sent (the form may have changed since): the
 * request line, the parameters as tables, the form fields, multipart parts or body, the headers the app set, then
 * those the browser and proxies added. Secrets are hidden until `reveal`.
 */
export function RequestView({ result, baseUrl, reveal, onReveal }: {
  result: RunResult; baseUrl: string; reveal: boolean; onReveal: (on: boolean) => void;
}) {
  const sections = useMemo(() => requestSections(result, reveal), [result, reveal]);
  const hidden = useMemo(() => reveal || hasHidden(sections), [reveal, sections]);
  return (
    <div class="rab-n-req" data-testid="request-view" tabIndex={0}>
      {sections.map((s) => {
        if (s.id === 'line') {
          return (
            <div key="line" class="rab-n-req-line" data-testid="request-line">
              <MethodBadge method={s.method} />
              <code class="rab-n-req-url">{s.url}</code>
              {s.decoded !== s.url && <code class="rab-n-req-decoded" title="Decoded">{s.decoded}</code>}
              {hidden && (
                <label class="rab-n-req-reveal">
                  <input type="checkbox" checked={reveal} data-testid="request-reveal"
                         onChange={(e) => onReveal((e.target as HTMLInputElement).checked)} />
                  Show hidden values
                </label>
              )}
            </div>
          );
        }
        if (s.id === 'body') return <Body key="body" section={s} />;
        return (
          <section key={s.id} class="rab-n-req-section" aria-label={s.title} data-testid={'request-' + s.id}>
            <h3 class="rab-n-stats-title">{s.title} <span class="rab-n-headers-count">{s.rows.length}</span></h3>
            {s.rows.length ? <Rows rows={s.rows} rowTestId={s.id === 'headers' ? 'request-header' : undefined} /> : <div class="rab-n-subtle">None.</div>}
          </section>
        );
      })}
      {!result.request && (
        <div class="rab-n-headers-note">The request's parameters and body were not kept with this answer: only its URL and headers are known.</div>
      )}
      <BrowserHeadersView result={result} baseUrl={baseUrl} />
    </div>
  );
}
