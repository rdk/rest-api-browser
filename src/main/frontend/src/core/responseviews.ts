import { replyLang, replyText } from './reply';
import { requestText } from './requestview';
import { echoLines, EXTENSIONS, responseBlob, type EchoFetcher, type ResponseViewKind, type RunResult, type TextOptions } from './responsetext';
import { statsText } from './responsestats';

/** The tabs whose content the toolbar's Copy and Download take; Log and Export have buttons of their own. */
export const TOOLBAR_VIEWS: ReadonlySet<ResponseViewKind> = new Set(['stats', 'reply', 'raw', 'request']);

/**
 * What the open tab shows, as text: Stats as its facts and the response's headers, Reply formatted (numbers and keys
 * as written), Raw as received, Request as an HTTP request with the browser's headers from the echo. Null for a body
 * that is empty or binary, and for the tabs with buttons of their own.
 */
export async function textOf<T extends RunResult>(
  view: ResponseViewKind,
  result: T,
  baseUrl: string,
  fetchEchoFn?: EchoFetcher<T>,
  options: TextOptions = {},
): Promise<string | null> {
  if (view === 'stats') return statsText(result, options.reveal);
  if (view === 'request') return requestText(result, await echoLines(result, baseUrl, fetchEchoFn), options.reveal);
  if (view === 'reply') return replyText(result, options.model);
  if (view === 'raw') return result.size === 0 || result.text === undefined ? null : result.text;
  return null;
}

/** The open tab as a downloadable file, or null when there is nothing to save. */
export async function downloadOf<T extends RunResult>(
  view: ResponseViewKind,
  result: T,
  baseUrl: string,
  fetchEchoFn?: EchoFetcher<T>,
  options: TextOptions = {},
): Promise<{ blob: Blob; name: string } | null> {
  if (view === 'stats' || view === 'request') {
    const text = await textOf(view, result, baseUrl, fetchEchoFn, options);
    return text === null ? null : { blob: new Blob([text], { type: 'text/plain' }), name: view === 'stats' ? 'response-stats.txt' : 'request.txt' };
  }
  if (view === 'reply' && replyLang(result)) {
    const text = replyText(result, options.model);
    if (text !== null && text !== result.text) {
      return { blob: new Blob([text], { type: result.contentType.split(';')[0] || 'text/plain' }), name: 'response' + (EXTENSIONS[result.kind] ?? '.txt') };
    }
  }
  if (view !== 'reply' && view !== 'raw') return null;
  const blob = responseBlob(result);
  return blob && result.size > 0 ? { blob, name: 'response' + (EXTENSIONS[result.kind] ?? '') } : null;
}
