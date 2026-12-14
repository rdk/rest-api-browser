import { describe, expect, it } from 'vitest';
import { pathParts, searchWords } from '.';

const show = (parts: { text: string; kind: string; hit?: boolean }[]) =>
  parts.map((p) => (p.hit ? `[${p.kind}:${p.text}]!` : `[${p.kind}:${p.text}]`)).join('');

describe('pathParts', () => {
  it('tells separators, templates and versions apart; the first resource word leads, the second follows', () => {
    expect(show(pathParts('/issue/{issueIdOrKey}/comment/{id}/properties'))).toBe(
      '[sep:/][lead:issue][sep:/][param:{issueIdOrKey}][sep:/][sub:comment][sep:/][param:{id}][sep:/][text:properties]');
    expect(show(pathParts('api/2/serverInfo', { prefix: 5 }))).toBe('[mod:api][sep:/][ver:2][sep:/][lead:serverInfo]');
    expect(show(pathParts('activities/1.0', { rank: false }))).toBe('[text:activities][sep:/][ver:1.0]');
    expect(show(pathParts('x/latest/v3/v3a'))).toBe('[lead:x][sep:/][ver:latest][sep:/][ver:v3][sep:/][sub:v3a]');
    expect(show(pathParts('/{activityId}'))).toBe('[sep:/][param:{activityId}]');
  });

  it('keeps a slash inside a template regex in the template', () => {
    expect(show(pathParts('file/{path: .+/x}'))).toBe('[lead:file][sep:/][param:{path: .+/x}]');
  });

  it('marks the search words, case-insensitively, also inside templates', () => {
    expect(show(pathParts('/issue/{issueIdOrKey}', { words: ['ISSUE'] }))).toBe(
      '[sep:/][lead:issue]![sep:/][param:{][param:issue]![param:IdOrKey}]');
    // punctuation alone marks nothing
    expect(show(pathParts('/a/b', { words: ['/'], rank: false }))).toBe('[sep:/][text:a][sep:/][text:b]');
    expect(searchWords('  post  Issue ')).toEqual(['post', 'issue']);
  });

  it('gives back the path unchanged', () => {
    for (const p of ['', '/', 'a//b', '{x}', 'x/{a}{b}/1.0/', 'api/2/issue/{issueIdOrKey}/properties/{propertyKey}']) {
      expect(pathParts(p, { prefix: 3, words: ['a', 'pro'] }).map((x) => x.text).join('')).toBe(p);
    }
  });
});
