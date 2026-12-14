import { describe, expect, it } from 'vitest';
import { runJob } from '../lib/json-lines';
import { runResult } from '../testfixtures';
import { replyJob, replyLang, replyText, SLICE_FROM } from './reply';
import { PRETTY_MAX } from './responsetext';

describe('reply', () => {
  it('formats JSON, XML and HTML, and shows anything else (or anything cut or too big) as received', () => {
    expect(replyLang(runResult())).toBe('json');
    expect(replyLang(runResult({ kind: 'xml', text: '<a/>' }))).toBe('xml');
    expect(replyLang(runResult({ kind: 'html', text: '<p>x', truncated: true }))).toBe('html');
    expect(replyLang(runResult({ truncated: true }))).toBeNull();
    expect(replyLang(runResult({ kind: 'xml', text: '<a>', truncated: true }))).toBeNull();
    expect(replyLang(runResult({ kind: 'text', text: 'plain' }))).toBeNull();
    expect(replyLang(runResult({ text: '' }))).toBeNull();
    expect(replyLang({ kind: 'json', truncated: false, text: { length: PRETTY_MAX + 1 } as string })).toBeNull();
    expect(replyJob(runResult({ kind: 'text', text: 'plain' }))).toBeNull();
  });

  it('builds the line model with a job, and says when the text is not what its type says', () => {
    const model = runJob(replyJob(runResult())!);
    expect(model?.lines.map((l) => l.text)).toEqual(['{', '"id": 1234567890123456789', '}']);
    expect(runJob(replyJob(runResult({ kind: 'xml', text: '<a><b>1</b></a>' }))!)?.lines.length).toBeGreaterThan(0);
    expect(runJob(replyJob(runResult({ kind: 'xml', text: '<a><b></a>' }))!)).toBeNull();
  });

  it('copies the body formatted, keeping big numbers as written, or as received when it cannot be', () => {
    expect(replyText(runResult())).toBe('{\n  "id": 1234567890123456789\n}\n');
    const model = runJob(replyJob(runResult())!);
    expect(replyText(runResult(), model)).toBe('{\n  "id": 1234567890123456789\n}\n');
    expect(replyText(runResult({ kind: 'text', text: 'plain' }))).toBe('plain');
    expect(replyText(runResult({ text: '{"a":' , truncated: true }))).toBe('{"a":');
    expect(replyText(runResult({ size: 0, text: '' }))).toBeNull();
    expect(replyText(runResult({ kind: 'binary', text: undefined }))).toBeNull();
  });

  it('never formats a big body at once: without the built model it is copied as received', () => {
    const big = '[' + Array.from({ length: 60_000 }, (_, i) => `{"n":${i}}`).join(',') + ']';
    expect(big.length).toBeGreaterThan(SLICE_FROM);
    const r = runResult({ text: big, size: big.length });
    expect(replyText(r)).toBe(big);          // still building, or no model given
    expect(replyText(r, null)).toBe(big);
    const model = runJob(replyJob(r)!);
    expect(replyText(r, model)?.startsWith('[\n  {')).toBe(true);
  });
});
