import { describe, expect, it } from 'vitest';
import { buildRequest, urlParts, type RequestValues } from './request';
import type { Operation, Summary } from './types';

const show = (parts: { text: string; kind: string; hit?: boolean }[]) =>
  parts.map((p) => (p.hit ? `[${p.kind}:${p.text}]!` : `[${p.kind}:${p.text}]`)).join('');

const summary = {
  baseUrl: '/jira',
  modules: [{ id: 'm', path: 'api/2' }],
} as unknown as Summary;
const op: Operation = {
  key: 'k', module: 'm', method: 'GET', path: 'issue/{issueIdOrKey}/comment', consumes: [], produces: [],
  params: [{ name: 'issueIdOrKey', in: 'path', type: 'string', required: true }, { name: 'expand', in: 'query', type: 'string', required: false }],
};
const values = (path: Record<string, string>, query: Record<string, string[]> = {}): RequestValues =>
  ({ path, query, header: {}, matrix: {} });

describe('urlParts', () => {
  it('marks a missing path value as the template, and names it', () => {
    const { parts, missing } = urlParts(summary, op, values({}));
    expect(show(parts)).toBe('[base:/jira/rest/][mod:api][sep:/][ver:2][sep:/][lead:issue][sep:/][param:{issueIdOrKey}][sep:/][sub:comment]');
    expect(missing).toEqual(['issueIdOrKey']);
  });

  it('marks the filled values, path and query, and joins into the URL that is sent', () => {
    const v = values({ issueIdOrKey: 'A B' }, { expand: ['x&y'], other: [''] });
    const { parts, missing } = urlParts(summary, op, v);
    expect(missing).toEqual([]);
    expect(show(parts)).toBe(
      '[base:/jira/rest/][mod:api][sep:/][ver:2][sep:/][lead:issue][sep:/][value:A%20B][sep:/][sub:comment][qsep:?][qname:expand][qsep:=][qvalue:x%26y]');
    expect(parts.map((p) => p.text).join('')).toBe(buildRequest(summary, op, v).url);
  });
});
