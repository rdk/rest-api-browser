import { describe, expect, it } from 'vitest';
import { runResult } from '../testfixtures';
import {
  formatMs, jsonShape, lineCount, lineEndings, orderHeaders, parseServerTiming, responseStats, statsText, timingBars, timingFacts,
  type ResourceTimingLike,
} from './responsestats';

const entry = (e: Partial<ResourceTimingLike>): ResourceTimingLike => ({
  startTime: 100, fetchStart: 100, redirectStart: 0, redirectEnd: 0, domainLookupStart: 0, domainLookupEnd: 0,
  connectStart: 0, connectEnd: 0, secureConnectionStart: 0, requestStart: 101, responseStart: 151, responseEnd: 160,
  ...e,
});

describe('responsestats', () => {
  it('formats durations', () => {
    expect([formatMs(0), formatMs(0.4), formatMs(12.6), formatMs(1234), formatMs(12_345)]).toEqual(['0 ms', '<1 ms', '13 ms', '1.23 s', '12.3 s']);
  });

  it('splits a timing entry into its phases and knows a reused connection', () => {
    const fresh = timingFacts(entry({
      domainLookupStart: 100, domainLookupEnd: 104, connectStart: 104, connectEnd: 120, secureConnectionStart: 110,
      requestStart: 121, responseStart: 171, responseEnd: 180, nextHopProtocol: 'h2', transferSize: 900, encodedBodySize: 600, decodedBodySize: 3000,
      serverTiming: [{ name: 'db', duration: 12.5, description: 'Database' }],
    }));
    expect(fresh).toMatchObject({ dns: 4, connect: 16, tls: 10, waiting: 50, download: 9, reused: false, protocol: 'h2', queued: 1 });
    expect(fresh.serverTiming).toEqual([{ name: 'db', dur: 12.5, desc: 'Database' }]);
    const reused = timingFacts(entry({}));
    expect(reused).toMatchObject({ reused: true, dns: 0, connect: 0, waiting: 50, download: 9 });
    expect(timingBars(reused).map((b) => b.id)).toEqual(['queued', 'waiting', 'download']);
    expect(timingBars(fresh).find((b) => b.id === 'connect')?.label).toBe('Connect + TLS');
    expect(timingBars(undefined)).toEqual([]);
  });

  it('parses Server-Timing with quoted descriptions', () => {
    expect(parseServerTiming('db;dur=53.2;desc="Database, primary", cache;desc=hit, total;dur=x, ;dur=1'))
      .toEqual([{ name: 'db', dur: 53.2, desc: 'Database, primary' }, { name: 'cache', desc: 'hit' }, { name: 'total' }]);
  });

  it('sizes up a JSON body without parsing it', () => {
    expect(jsonShape('[1, {"a": [2, "]"]}, 3]')).toEqual({ type: 'array', count: 3, depth: 3 });
    expect(jsonShape(' {"a,b": 1, "c": "\\"x"} ')).toEqual({ type: 'object', count: 2, depth: 1 });
    expect(jsonShape('[]')).toEqual({ type: 'array', count: 0, depth: 1 });
    expect(jsonShape('"s"')).toEqual({ type: 'string', depth: 0 });
    expect(jsonShape('   ')).toBeNull();
  });

  it('counts lines and names line endings', () => {
    expect([lineEndings('a\nb'), lineEndings('a\r\nb'), lineEndings('a\rb'), lineEndings('a\r\nb\n'), lineEndings('ab')])
      .toEqual(['LF', 'CRLF', 'CR', 'mixed', 'none']);
    expect([lineCount(''), lineCount('a\nb\n')]).toEqual([1, 3]);
  });

  it('puts the important headers first and keeps the others in order', () => {
    expect(orderHeaders([['X-B', '1'], ['ETag', 'e'], ['X-A', '2'], ['content-type', 'j']]).map(([k]) => k))
      .toEqual(['content-type', 'ETag', 'X-B', 'X-A']);
  });

  it('sums the answer up in cards: status, time, size, server, caching, body', () => {
    const r = runResult({
      text: '[{"a":1},{"a":2}]', size: 17, durationMs: 61,
      headers: [['Content-Type', 'application/json'], ['X-ANODEID', 'node1'], ['X-AREQUESTID', '873x1x1'], ['Cache-Control', 'no-cache'],
        ['Server-Timing', 'app;dur=40']],
      contentType: 'application/json',
    });
    const cards = responseStats(r);
    expect(cards.map((c) => c.id)).toEqual(['status', 'time', 'size', 'server', 'caching', 'body']);
    const fact = (card: string, label: string) => cards.find((c) => c.id === card)?.facts.find((f) => f.label === label);
    expect(fact('status', 'Status')?.value).toBe('200 OK');
    expect(fact('status', 'Charset')?.detail).toContain('read as UTF-8');
    expect(fact('time', 'Breakdown')?.value).toBe('Not available');
    expect(fact('time', 'Server: app')?.value).toBe('40 ms');
    expect(fact('server', 'Node')?.value).toBe('node1');
    expect(fact('server', 'Request ID')?.value).toBe('873x1x1');
    expect(fact('body', 'Top level')?.value).toBe('Array of 2 items');
    const text = statsText(r);
    expect(text).toContain('GET /jira/rest/api/2/issue/ABC-1\n\nStatus\n  Status: 200 OK');
    // the request line hides credentials, as the Request tab does, unless they are shown there
    const secret = runResult({ url: '/jira/rest/x?password=abc', redirected: true, finalUrl: 'https://h/jira/rest/y?token=t' });
    expect(statsText(secret)).toContain('GET /jira/rest/x?password=(hidden)\n');
    expect(statsText(secret)).toContain('Redirected: https://h/jira/rest/y?token=(hidden)');
    expect(statsText(secret, true)).toContain('?password=abc');
    expect(text).toContain('Response headers\nHTTP 200 OK\nContent-Type: application/json\n');
  });

  it('names the charset the body was read in: UTF-8 when the server named one the browser does not know', () => {
    const charset = (contentType: string) => responseStats(runResult({ contentType }))[0].facts.find((f) => f.label === 'Charset');
    expect(charset('text/plain; charset=ISO-8859-1')).toMatchObject({ value: 'ISO-8859-1' });
    expect(charset('text/plain; charset=x-no-such-charset')).toMatchObject({ value: 'UTF-8', tone: 'warn' });
    expect(charset('text/plain; charset=x-no-such-charset')?.detail).toContain('x-no-such-charset');
  });

  it('says when the body came from the cache, was cut, or is binary', () => {
    const cached = responseStats(runResult({
      timing: { queued: 0, redirect: 0, dns: 0, connect: 0, tls: 0, waiting: 1, download: 0, reused: true, transferSize: 0, decodedBodySize: 26 },
    }));
    expect(cached.find((c) => c.id === 'size')?.facts.find((f) => f.label === 'Transferred')?.value).toBe('From the browser\'s cache');
    const cut = responseStats(runResult({ truncated: true }));
    expect(cut.find((c) => c.id === 'size')?.facts[0].tone).toBe('warn');
    const binary = responseStats(runResult({ kind: 'binary', text: undefined, contentType: 'image/png', headers: [] }));
    expect(binary.find((c) => c.id === 'body')?.facts[0].value).toBe('Binary');
    expect(binary.some((c) => c.id === 'server' || c.id === 'caching')).toBe(false);
  });
});
