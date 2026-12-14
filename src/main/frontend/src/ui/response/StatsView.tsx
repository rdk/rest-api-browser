import { useMemo } from 'preact/hooks';
import { formatMs, orderHeaders, responseStats, timingBars } from '../../core/responsestats';
import type { RunResult } from '../../core/responsetext';
import { ResponseHeadersView } from './HeadersView';

/** The request's time as one bar, a segment per phase, sized by its share. */
function TimingBar({ result }: { result: RunResult }) {
  const bars = timingBars(result.timing);
  const total = bars.reduce((sum, b) => sum + b.ms, 0);
  if (!bars.length || total <= 0) return null;
  return (
    <div class="rab-n-stats-timing" data-testid="stats-timing">
      <div class="rab-n-stats-bar" role="img"
           aria-label={'Where the time went: ' + bars.map((b) => `${b.label} ${formatMs(b.ms)}`).join(', ')}>
        {bars.map((b) => (
          <span key={b.id} class={'rab-n-stats-seg seg-' + b.id} style={{ flexGrow: b.ms }} title={`${b.label}: ${formatMs(b.ms)}`} />
        ))}
      </div>
      <div class="rab-n-stats-legend" aria-hidden="true">
        {bars.map((b) => (
          <span key={b.id} class="rab-n-stats-legend-item"><span class={'rab-n-stats-dot seg-' + b.id} />{b.label}</span>
        ))}
      </div>
    </div>
  );
}

/**
 * The Stats tab: the exchange summed up on one screen (status and what it means, time and where it went, sizes,
 * the node and request id, caching, the body's shape), then the response's headers, the important ones first.
 */
export function StatsView({ result, reveal = false }: { result: RunResult; reveal?: boolean }) {
  const cards = useMemo(() => responseStats(result, reveal), [result, reveal]);
  const headers = useMemo(() => orderHeaders(result.headers), [result]);
  return (
    <div class="rab-n-stats" data-testid="response-stats" tabIndex={0}>
      <div class="rab-n-stats-cards">
        {cards.map((card) => (
          <section key={card.id} class={'rab-n-stats-card card-' + card.id} data-testid={'stats-' + card.id} aria-label={card.title}>
            <h3 class="rab-n-stats-title">{card.title}</h3>
            <dl class="rab-n-stats-facts">
              {card.facts.map((f, i) => (
                <div key={i} class={'rab-n-stats-fact' + (f.tone ? ' tone-' + f.tone : '')}>
                  <dt>{f.label}</dt>
                  <dd>
                    <span class={f.mono ? 'rab-n-stats-mono' : undefined}>{f.value}</span>
                    {f.detail && <span class="rab-n-stats-detail">{f.detail}</span>}
                  </dd>
                </div>
              ))}
            </dl>
            {card.id === 'time' && <TimingBar result={result} />}
          </section>
        ))}
      </div>
      <h3 class="rab-n-stats-title rab-n-stats-headers-title">Response headers <span class="rab-n-headers-count">{headers.length}</span></h3>
      <ResponseHeadersView headers={headers} />
    </div>
  );
}
