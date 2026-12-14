import { describe, expect, it } from 'vitest';
import { runResult } from '../testfixtures';
import { downloadOf, textOf, TOOLBAR_VIEWS } from './responseviews';

describe('responseviews', () => {
  const post = runResult({
    method: 'POST',
    url: '/jira/rest/api/2/issue',
    requestHeaders: [['Accept', 'application/json'], ['Authorization', 'Bearer abc']],
    requestBodyBytes: 7,
    request: { pathParams: [], bodyKind: 'text', contentType: 'application/json', body: '{"a":1}' },
  });

  it('gives each toolbar tab its text: stats, the body formatted, the body as received, the request', async () => {
    expect([...TOOLBAR_VIEWS]).toEqual(['stats', 'reply', 'raw', 'request']);
    expect(await textOf('stats', post, '')).toContain('Response headers\nHTTP 200 OK\n');
    expect(await textOf('reply', post, '')).toBe('{\n  "id": 1234567890123456789\n}\n');
    expect(await textOf('raw', post, '')).toBe(post.text);

    const echo = async () => [['x-forwarded-host', 'proxy'], ['accept', 'ignored']] as [string, string][];
    const request = await textOf('request', post, '/jira', echo);
    expect(request).toContain('POST /jira/rest/api/2/issue\nAccept: application/json\nAuthorization: (hidden)\nx-forwarded-host: proxy\ncontent-length: 7\n');
    expect(request).toContain('\n{"a":1}\n');
    expect(await textOf('request', post, '/jira', echo, { reveal: true })).toContain('Authorization: Bearer abc\n');
    const offline = await textOf('request', post, '/jira', async () => {
      throw new Error('offline');
    });
    expect(offline).toContain('# The headers the browser added could not be read: offline');

    expect(await textOf('log', post, '')).toBeNull();
    expect(await textOf('export', post, '')).toBeNull();
    expect(await textOf('raw', runResult({ size: 0, text: '', kind: 'empty' }), '')).toBeNull();
  });

  it('names the downloads, and saves the body formatted from Reply, as received from Raw', async () => {
    expect((await downloadOf('stats', post, ''))?.name).toBe('response-stats.txt');
    expect((await downloadOf('request', post, ''))?.name).toBe('request.txt');
    const reply = await downloadOf('reply', post, '');
    expect(reply?.name).toBe('response.json');
    expect(await reply?.blob.text()).toBe('{\n  "id": 1234567890123456789\n}\n');
    const raw = await downloadOf('raw', post, '');
    expect(await raw?.blob.text()).toBe(post.text);
    expect(await downloadOf('reply', runResult({ size: 0, text: undefined, kind: 'empty' }), '')).toBeNull();
    expect(await downloadOf('export', post, '')).toBeNull();
  });
});
