import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Escape in a search box clears it, explicitly: browsers differ (Firefox does not), and the Escape owners behind step
// aside for a search box with text. So every search box is a SearchInput, or calls clearOnEscape itself.
describe('search boxes', () => {
  it('every type="search" input clears itself on Escape', () => {
    const dir = new URL('./', import.meta.url);
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'));
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(new URL(file.replace(/\\/g, '/'), dir), 'utf8');
      if (source.includes('type="search"') && !source.includes('clearOnEscape(')) offenders.push(file);
    }
    expect(files.length).toBeGreaterThan(20);
    expect(offenders).toEqual([]);
  });
});
