import { describe, expect, it } from 'vitest';
import {
  EMPTY_LOG, filterLog, levelCounts, levelOf, LOG_MAX_ENTRIES, logLineCount, logText, logUrl, matchedByText, mergeLog, nodeMismatch,
  parseLogPage,
  type LogEntry,
} from './requestlog';

const entry = (level: string, text = level.toLowerCase()): LogEntry => ({ level, time: 1, text });

describe('requestlog', () => {
  it('says how the lines were matched, and nothing for a way it does not know', () => {
    expect(matchedByText('request-id')).toBe(', matched by the request\'s id');
    expect(matchedByText('thread-tag')).toBe(', matched by the id in its thread\'s name');
    expect(matchedByText('thread')).toBe(', matched by its thread and time');
    expect(matchedByText(undefined)).toBe('');
    expect(matchedByText('toString')).toBe('');
    expect(matchedByText('something-new')).toBe('');
  });

  it('builds the endpoint URL with the offset to read on from', () => {
    expect(logUrl('/jira/', 'abc12345')).toBe('/jira/rest/restbrowser/1/log?request=abc12345');
    expect(logUrl('', 'abc12345', 42)).toBe('/rest/restbrowser/1/log?request=abc12345&after=42');
    // 0 is an offset like any other, and a negative one (in the file that replaced a rolled-over log) goes back as is
    expect(logUrl('', 'abc12345', 0)).toBe('/rest/restbrowser/1/log?request=abc12345&after=0');
    expect(logUrl('', 'abc12345', -1)).toBe('/rest/restbrowser/1/log?request=abc12345&after=-1');
  });

  it('adds pages, keeps where to read on, and stops when done, unknown or full', () => {
    let s = mergeLog(EMPTY_LOG, { request: 'r', known: true, running: true, done: false, next: 10, node: 'n1', file: 'a.log', entries: [entry('WARN')] });
    expect(s).toMatchObject({ next: 10, done: false, running: true, node: 'n1', file: 'a.log' });
    s = mergeLog(s, { request: 'r', known: true, running: false, done: false, next: 20, entries: [entry('INFO')], note: 'n' });
    s = mergeLog(s, { request: 'r', known: true, running: false, done: true, next: 20, entries: [], note: 'n' });
    expect(s.entries.map((e) => e.level)).toEqual(['WARN', 'INFO']);
    expect(s).toMatchObject({ next: 20, done: true, file: 'a.log', notes: ['n'] });

    expect(mergeLog(EMPTY_LOG, { request: 'r', known: false, done: false }).done).toBe(true);
    const many = Array.from({ length: LOG_MAX_ENTRIES + 5 }, () => entry('INFO'));
    const full = mergeLog(EMPTY_LOG, { request: 'r', known: true, running: true, done: false, entries: many });
    expect(full.entries).toHaveLength(LOG_MAX_ENTRIES);
    expect(full.done).toBe(true);
    expect(full.notes.join(' ')).toContain(String(LOG_MAX_ENTRIES));
  });

  it('filters by level, counts levels and joins the text', () => {
    const entries = [entry('ERROR'), entry('WARNING'), entry('INFO'), entry(''), entry('TRACE'), entry('FATAL')];
    expect(entries.map((e) => levelOf(e.level))).toEqual(['ERROR', 'WARN', 'INFO', 'INFO', 'DEBUG', 'ERROR']);
    expect(filterLog(entries, 'WARN').map((e) => e.text)).toEqual(['error', 'warning', 'fatal']);
    expect(filterLog(entries, 'DEBUG')).toBe(entries);
    expect(levelCounts(entries)).toEqual({ ERROR: 2, WARN: 1, INFO: 2, DEBUG: 1 });
    expect(logText([entry('INFO', 'a\n\tat x'), entry('INFO', 'b')])).toBe('a\n\tat x\nb\n');
    expect(logText([])).toBe('');
  });

  it('counts the lines of an entry as written', () => {
    expect(logLineCount('')).toBe(1);
    expect(logLineCount('one line')).toBe(1);
    expect(logLineCount('a\n\tat x\n\tat y')).toBe(3);
    expect(logLineCount('a\r\n\tat x\r\n')).toBe(2);
    expect(logLineCount('a\n\n')).toBe(2);
  });

  it('names a node mismatch only when both nodes are known and differ', () => {
    const r = { headers: [['X-ANODEID', 'node2']] as [string, string][] };
    expect(nodeMismatch(r, { node: 'node1' })).toContain('answered by node node2');
    expect(nodeMismatch(r, { node: 'node2' })).toBeNull();
    expect(nodeMismatch({ headers: [] }, { node: 'node1' })).toBeNull();
    expect(nodeMismatch(r, {})).toBeNull();
  });

  it('parses the answer and rejects anything else', () => {
    const page = parseLogPage({ request: 'r', known: true, done: false, entries: [{ level: 'WARN', time: 5, text: 't' }, { bogus: 1 }, null] });
    expect(page.entries).toEqual([{ level: 'WARN', time: 5, text: 't' }]);
    expect(() => parseLogPage({ error: 'system-admin-only' })).toThrow(/something other/);
    expect(() => parseLogPage(null)).toThrow();
  });
});
