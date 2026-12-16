import { describe, expect, it } from 'vitest';
import { DetailsError } from './details';
import { describeCatalogError, describeDetailsError, describeSourceError, formatIsoTime } from './detailserror';

describe('detailserror', () => {
  it('describes 403 and reason-specific DetailsErrors for both details and source views', () => {
    expect(describeDetailsError(new DetailsError(403, 'decompile-disabled'))).toContain('Decompiling is disabled');
    expect(describeDetailsError(new DetailsError(403, 'forbidden'), 'details')).toContain('Java behind an operation');
    expect(describeDetailsError(new DetailsError(403, 'forbidden'), 'source')).toContain('decompiled source');
    expect(describeDetailsError(new DetailsError(404, 'class-not-found'), 'source')).toContain('not on the classpath');
    expect(describeDetailsError(new DetailsError(404, 'class-not-found'), 'details')).toContain('generated at runtime');
    expect(describeDetailsError(new DetailsError(400, 'invalid-class'), 'source')).toBe('Invalid class name.');
    expect(describeDetailsError(new DetailsError(401, 'session-expired'))).toContain('session has expired');
    expect(describeDetailsError(new DetailsError(500, 'boom'), 'source')).toBe('The server could not decompile it (boom).');
    expect(describeDetailsError(new Error('network'))).toBe('The request failed: network');
  });

  it('describes a failed decompile with what the server says to do: its hint, the names it suggests, the other decompiler', () => {
    const hint = 'The decompiler had no result within 30 s and was stopped. Try decompiler=cfr, or /code/class for the outline.';
    expect(describeSourceError(new DetailsError(503, 'decompile-timeout', undefined, { hint, decompilerFallback: 'cfr' }))).toEqual({
      message: 'The server could not decompile it (decompile-timeout).',
      hint,
      fallback: 'Try the other decompiler: choose CFR in the Vineflower / CFR switch above.',
    });
    expect(describeSourceError(new DetailsError(500, 'decompile-empty', undefined, { decompilerFallback: 'vineflower' })).fallback)
      .toBe('Try the other decompiler: choose Vineflower in the Vineflower / CFR switch above.');

    // the suggestions say what they are: for a method the class does not declare, the methods it does
    const missing = new DetailsError(404, 'method-not-found', undefined, { hint: 'Class Foo declares no method bar.', suggestions: ['Foo', 'get'] });
    expect(describeSourceError(missing)).toEqual({
      message: 'The server could not decompile it (method-not-found).',
      hint: 'Class Foo declares no method bar.',
      suggestionsLabel: 'Methods the class declares',
      suggestions: ['Foo', 'get'],
    });
    expect(describeSourceError(new DetailsError(404, 'class-not-found', undefined, { suggestions: ['com.example.Foo'] })))
      .toMatchObject({ suggestionsLabel: 'Suggestions', suggestions: ['com.example.Foo'] });

    // nothing to add: the message alone, as before
    expect(describeSourceError(new DetailsError(503, 'decompile-busy'))).toEqual({ message: 'The server could not decompile it (decompile-busy).' });
    expect(describeSourceError(new DetailsError(500, 'x', undefined, { suggestions: [] }))).toEqual({ message: 'The server could not decompile it (x).' });
    expect(describeSourceError(new Error('network'))).toEqual({ message: 'The request failed: network' });
  });

  it('describes catalog errors and preserves invalid date strings safely', () => {
    const expired = new Error('401');
    expired.name = 'SessionExpired';
    expect(describeCatalogError(expired)).toContain('session has expired');
    expect(describeCatalogError(new Error('timeout'))).toBe('Could not load the catalog: timeout');

    expect(formatIsoTime('not-a-date')).toBe('not-a-date');
    expect(formatIsoTime('2026-01-15T10:30:00Z')).not.toBe('Invalid Date');
  });
});
