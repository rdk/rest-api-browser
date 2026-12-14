import { describe, expect, it } from 'vitest';
import { index, module, op, summary } from '../testfixtures';
import { extractRestLink } from './jsonlinks';
import { createMatcher } from './routes';

const sm = summary([module('jira:api2', 'api/2')]);
const ops = index([
  op('jira:api2', 'GET', 'issue/{id}'),
  op('jira:api2', 'GET', 'serverInfo'),
]);
const matcher = createMatcher(sm, ops);

describe('core/jsonlinks', () => {
  it('extracts relative and context-prefixed REST links from JSON properties', () => {
    const line1 = '"self": "/rest/api/2/issue/PROJ-1?fields=summary",';
    const hit1 = extractRestLink(line1, matcher, '/jira');
    expect(hit1).not.toBeNull();
    expect(line1.slice(hit1!.start, hit1!.end)).toBe('/rest/api/2/issue/PROJ-1?fields=summary');
    expect(hit1!.match.op.key).toBe('jira:api2:GET:issue/{}');
    expect(hit1!.match.values).toEqual({ id: 'PROJ-1' });
    expect(hit1!.match.query).toEqual({ fields: ['summary'] });

    const line2 = '"self": "/jira/rest/api/2/issue/PROJ-9"';
    const hit2 = extractRestLink(line2, matcher, '/jira');
    expect(hit2).not.toBeNull();
    expect(hit2!.match.values).toEqual({ id: 'PROJ-9' });
  });

  it('allows same-origin absolute URLs and rejects cross-origin URLs', () => {
    const same = '"self": "https://jira.example.com:443/jira/rest/api/2/issue/ABC-5?expand=names"';
    const hit = extractRestLink(same, matcher, '/jira', 'https://jira.example.com');
    expect(hit).not.toBeNull();
    expect(hit!.match.values).toEqual({ id: 'ABC-5' });
    expect(hit!.match.query).toEqual({ expand: ['names'] });

    const foreign = '"self": "https://evil.example.com/jira/rest/api/2/issue/ABC-5"';
    expect(extractRestLink(foreign, matcher, '/jira', 'https://jira.example.com')).toBeNull();
  });

  it('supports array string items and JSON-escaped slashes', () => {
    const arrLine = '"\\/rest\\/api\\/2\\/serverInfo",';
    const hit = extractRestLink(arrLine, matcher, '/jira');
    expect(hit).not.toBeNull();
    expect(lineSlice(arrLine, hit!)).toBe('\\/rest\\/api\\/2\\/serverInfo');
    expect(hit!.rawUrl).toBe('/rest/api/2/serverInfo');
    expect(hit!.match.op.key).toBe('jira:api2:GET:serverInfo');
  });

  it('bails out on non-matching paths, non-URL strings, and non-string property values', () => {
    expect(extractRestLink('"self": "/rest/unknown/path"', matcher, '/jira')).toBeNull();
    expect(extractRestLink('"summary": "Just plain text"', matcher, '/jira')).toBeNull();
    expect(extractRestLink('"url": 42', matcher, '/jira')).toBeNull();
    expect(extractRestLink('"rel": "relative/rest/api/2/serverInfo"', matcher, '/jira')).toBeNull();
  });
});

function lineSlice(s: string, hit: { start: number; end: number }) {
  return s.slice(hit.start, hit.end);
}
