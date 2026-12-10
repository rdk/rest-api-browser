/**
 * Maps an original bytecode `LineNumberTable` source line to the closest decompiled source line
 * using `[orig0, decomp0, orig1, decomp1, ...]` pairs emitted by Vineflower's bytecode source mapping.
 */
export function mapOriginalToDecompiled(
  lineMap: readonly number[] | undefined,
  originalLine: number,
  totalLines?: number,
): number | null {
  if (!lineMap || lineMap.length < 2 || !Number.isFinite(originalLine) || originalLine < 1) return null;

  let exact = Number.POSITIVE_INFINITY;
  let minOrig = Number.POSITIVE_INFINITY;
  let maxOrig = 0;
  let bestPrecedingOrig = 0;
  let bestPrecedingDecomp = 0;

  for (let i = 0; i + 1 < lineMap.length; i += 2) {
    const orig = lineMap[i];
    const decomp = lineMap[i + 1];
    if (!Number.isFinite(orig) || !Number.isFinite(decomp) || orig < 1 || decomp < 1) continue;
    if (orig < minOrig) minOrig = orig;
    if (orig > maxOrig) maxOrig = orig;

    if (orig === originalLine && decomp < exact) {
      exact = decomp;
    } else if (orig < originalLine) {
      if (orig > bestPrecedingOrig || (orig === bestPrecedingOrig && decomp < bestPrecedingDecomp)) {
        bestPrecedingOrig = orig;
        bestPrecedingDecomp = decomp;
      }
    }
  }

  let mapped: number | null = null;
  if (Number.isFinite(exact)) {
    mapped = exact;
  } else if (bestPrecedingOrig > 0 && originalLine >= minOrig && originalLine <= maxOrig + 15) {
    mapped = bestPrecedingDecomp;
  }

  if (mapped === null) return null;
  if (totalLines !== undefined && totalLines > 0) {
    return Math.max(1, Math.min(totalLines, mapped));
  }
  return mapped;
}

/**
 * Resolves the closest original source line for a given 1-based decompiled source line.
 */
export function mapDecompiledToOriginal(
  lineMap: readonly number[] | undefined,
  decompiledLine: number,
): number | null {
  if (!lineMap || lineMap.length < 2 || !Number.isFinite(decompiledLine) || decompiledLine < 1) return null;

  let exactOrig: number | null = null;
  let bestPrecedingDecomp = 0;
  let bestPrecedingOrig = 0;

  for (let i = 0; i + 1 < lineMap.length; i += 2) {
    const orig = lineMap[i];
    const decomp = lineMap[i + 1];
    if (!Number.isFinite(orig) || !Number.isFinite(decomp) || orig < 1 || decomp < 1) continue;

    if (decomp === decompiledLine) {
      if (exactOrig === null || orig < exactOrig) exactOrig = orig;
    } else if (decomp < decompiledLine) {
      if (decomp > bestPrecedingDecomp || (decomp === bestPrecedingDecomp && orig < bestPrecedingOrig)) {
        bestPrecedingDecomp = decomp;
        bestPrecedingOrig = orig;
      }
    }
  }

  if (exactOrig !== null) return exactOrig;
  return bestPrecedingOrig > 0 ? bestPrecedingOrig : null;
}
