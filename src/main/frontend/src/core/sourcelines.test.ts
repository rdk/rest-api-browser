import { describe, expect, it } from 'vitest';
import { mapDecompiledToOriginal, mapOriginalToDecompiled } from './sourcelines';

const MAP = [10, 8, 25, 14, 42, 17, 70, 18];

describe('core/sourcelines', () => {
  it('maps original bytecode lines to exact or closest preceding decompiled line within range', () => {
    expect(mapOriginalToDecompiled(MAP, 42)).toBe(17);
    expect(mapOriginalToDecompiled(MAP, 30)).toBe(14);
    expect(mapOriginalToDecompiled(MAP, 75)).toBe(18);
    expect(mapOriginalToDecompiled(MAP, 85)).toBe(18);
    expect(mapOriginalToDecompiled(MAP, 5)).toBeNull();
    expect(mapOriginalToDecompiled(MAP, 200)).toBeNull();
    expect(mapOriginalToDecompiled(MAP, 70, 12)).toBe(12);
    expect(mapOriginalToDecompiled(undefined, 10)).toBeNull();
  });

  it('maps decompiled lines back to the closest original bytecode line', () => {
    expect(mapDecompiledToOriginal(MAP, 17)).toBe(42);
    expect(mapDecompiledToOriginal(MAP, 15)).toBe(25);
    expect(mapDecompiledToOriginal(MAP, 25)).toBe(70);
    expect(mapDecompiledToOriginal(MAP, 3)).toBeNull();
    expect(mapDecompiledToOriginal([], 10)).toBeNull();
  });
});
