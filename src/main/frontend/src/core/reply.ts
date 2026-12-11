import { formatJson, formatXml, linesJob, linesText, xmlLinesJob, type Job, type LineModel } from '../lib/json-lines';
import { PRETTY_MAX, type ResponseData } from './responsetext';

/** The kinds the Reply view formats into lines; other text is shown as received. */
export type ReplyLang = 'json' | 'xml' | 'html';

/** Below this size a body is formatted at once; above it, in slices that leave the page free between them. */
export const SLICE_FROM = 512 * 1024;

/** The language the Reply view formats a result in, or null when it shows the text as received. */
export function replyLang(result: Pick<ResponseData, 'kind' | 'text' | 'truncated'>): ReplyLang | null {
  if (result.text === undefined || !result.text.length || result.text.length > PRETTY_MAX) return null;
  if (result.kind === 'json') return result.truncated ? null : 'json';
  if (result.kind === 'xml') return result.truncated ? null : 'xml';
  if (result.kind === 'html') return 'html';
  return null;
}

/** The job that builds the Reply view's line model of a result, or null when it shows the text as received. */
export function replyJob(result: Pick<ResponseData, 'kind' | 'text' | 'truncated'>): Job<LineModel | null> | null {
  const lang = replyLang(result);
  if (!lang) return null;
  return lang === 'json' ? linesJob(result.text!) : xmlLinesJob(result.text!, lang === 'html');
}

/**
 * The body as the Reply view shows it, as text: formatted when it could be (from the view's own line model when
 * given, so Copy does not format again), else as received. A body above SLICE_FROM is never formatted here: without
 * the view's model (still being built in slices, or not well-formed) it is copied as received, so a click cannot
 * freeze the page. Null for a body that is empty or binary.
 */
export function replyText(result: Pick<ResponseData, 'kind' | 'text' | 'truncated' | 'size'>, model?: LineModel | null): string | null {
  if (result.size === 0 || result.text === undefined) return null;
  const lang = replyLang(result);
  if (!lang) return result.text;
  if (model) return (linesText(model) ?? result.text) + '\n';
  if (result.text.length > SLICE_FROM) return result.text;
  const formatted = lang === 'json' ? formatJson(result.text) : formatXml(result.text, lang === 'html');
  return formatted === null ? result.text : formatted + '\n';
}
