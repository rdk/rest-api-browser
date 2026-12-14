import { describe, expect, it } from 'vitest';
import { PROXY, addedHeaders, echoLines, extractPrettyLineMeta, indexIn, type ResponseData } from './responsetext';

function makeResult(partial: Partial<ResponseData> = {}): ResponseData {
  return {
    method: 'POST',
    url: '/jira/rest/api/2/issue',
    status: 200,
    statusText: 'OK',
    headers: [['Content-Type', 'application/json'], ['X-AUSERNAME', 'admin']],
    requestHeaders: [['Accept', 'application/json']],
    requestBodyBytes: 42,
    contentType: 'application/json',
    size: 20,
    truncated: false,
    kind: 'json',
    text: '{"id":1234567890123456789}',
    ...partial,
  };
}

describe('responsetext', () => {
  it('merges added echo headers and substitutes real requestBodyBytes for content-length', () => {
    const r = makeResult({
      requestHeaders: [['Accept', 'application/json'], ['X-Custom', '1']],
      requestBodyBytes: 128,
    });
    const echo: [string, string][] = [
      ['accept', 'application/json'],
      ['content-length', '0'],
      ['cookie', 'JSESSIONID=(hidden)'],
      ['x-forwarded-for', '10.0.0.1'],
    ];
    expect(addedHeaders(r, echo)).toEqual([
      ['content-length', '128'],
      ['cookie', 'JSESSIONID=(hidden)'],
      ['x-forwarded-for', '10.0.0.1'],
    ]);

    // When echo omitted content-length and app did not set it, append synthetic content-length
    expect(addedHeaders(makeResult({ requestHeaders: [], requestBodyBytes: 99 }), [['host', 'example']])).toEqual([
      ['host', 'example'],
      ['content-length', '99'],
    ]);
  });

  it('recognizes proxy headers case-insensitively', () => {
    expect(PROXY.test('X-Forwarded-For')).toBe(true);
    expect(PROXY.test('traceparent')).toBe(true);
    expect(PROXY.test('cf-ray')).toBe(true);
    expect(PROXY.test('User-Agent')).toBe(false);
  });

  it('binary-searches sorted line indices', () => {
    expect(indexIn([2, 5, 9, 14], 2)).toBe(0);
    expect(indexIn([2, 5, 9, 14], 9)).toBe(2);
    expect(indexIn([2, 5, 9, 14], 14)).toBe(3);
    expect(indexIn([2, 5, 9, 14], 7)).toBe(-1);
    expect(indexIn([], 1)).toBe(-1);
  });

  it('extracts JSON property keys and trimmed text losslessly', () => {
    expect(extractPrettyLineMeta('  "avatar": "data:image/png;base64,AAA",'))
      .toEqual({ key: 'avatar', text: '"avatar": "data:image/png;base64,AAA",' });
    expect(extractPrettyLineMeta('  "a\\"b": 9007199254740993'))
      .toEqual({ key: 'a"b', text: '"a\\"b": 9007199254740993' });
    expect(extractPrettyLineMeta('    "just-an-array-element"'))
      .toEqual({ text: '"just-an-array-element"' });
  });
});

describe('echoLines', () => {
  it('lists the headers the browser added, asks the echo with the base URL, and says why when it could not', async () => {
    const result = makeResult();
    const asked: string[] = [];
    const lines = await echoLines(result, '/jira', async (baseUrl, r) => {
      asked.push(baseUrl);
      expect(r).toBe(result);
      return [['Accept', 'application/json'], ['User-Agent', 'Browser/1'], ['Content-Length', '0']];
    });
    expect(asked).toEqual(['/jira']);
    // Accept is the request's own; Content-Length is the real body's, not the echo's empty copy
    expect(lines).toBe('User-Agent: Browser/1\nContent-Length: 42\n');
    expect(await echoLines(makeResult({ requestBodyBytes: undefined }), '/jira')).toBe('');
    expect(await echoLines(result, '/jira', async () => {
      throw new Error('HTTP 403');
    })).toBe('# The headers the browser added could not be read: HTTP 403\n');
  });
});
