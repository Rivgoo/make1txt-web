import { describe, it, expect } from 'vitest';
import {
  computeDirectoryAlignment,
  computeExtensionSimilarity,
  computeJaroWinkler,
  computeOsaDistance,
  computeOsaSimilarity,
  scoreCandidatePath,
} from '@/core/ai/domain/grounding/FuzzySimilarity';
import { normalizeRawAiPath } from '@/core/ai/domain/grounding/PathNormalizer';
import type { IndexedWorkspaceNode } from '@/core/ai/domain/models/grounding.types';

function makeIndexed(
  canonicalPath: string,
  isDirectory = false,
): IndexedWorkspaceNode {
  const lowerPath = canonicalPath.toLowerCase();
  const segments = lowerPath.split('/');
  const basenameLower = segments[segments.length - 1];
  const dot = basenameLower.lastIndexOf('.');
  const stemLower = dot > 0 ? basenameLower.slice(0, dot) : basenameLower;
  const extLower = dot > 0 ? basenameLower.slice(dot) : '';

  return {
    canonicalPath,
    nodeRelativePath: `Rivne/${canonicalPath}`,
    isDirectory,
    lowerPath,
    segments,
    parentSegments: segments.slice(0, -1),
    basenameLower,
    stemLower,
    extLower,
    descendantFileCount: isDirectory ? 5 : 1,
  };
}

describe('FuzzySimilarity — OSA, Jaro-Winkler, Extension Families, Segment-LCS & Floor Gate', () => {
  it('computes exact OSA Damerau-Levenshtein distance with unit-cost transpositions', () => {
    expect(computeOsaDistance('consoleintergation', 'consoleintegration')).toBe(1);
    expect(computeOsaDistance('hydrologywaterwayroutre', 'hydrologywaterwayrouter')).toBe(1);
    expect(computeOsaDistance('iu', 'ui')).toBe(1);
    expect(computeOsaSimilarity('abc', 'abc')).toBe(1);
    expect(computeJaroWinkler('iu', 'ui')).toBeGreaterThan(0.8);
    expect(computeJaroWinkler('ab', 'cd')).toBe(0);
  });

  it('boosts related extension families (.shader <-> .hlsl) over unrelated extensions', () => {
    expect(computeExtensionSimilarity('.hlsl', '.hlsl')).toBe(1.0);
    expect(computeExtensionSimilarity('.shader', '.hlsl')).toBe(0.5);
    expect(computeExtensionSimilarity('.ts', '.tsx')).toBe(0.5);
    expect(computeExtensionSimilarity('.cs', '.png')).toBe(0.0);
    expect(computeExtensionSimilarity('', '.cs')).toBe(0.15);
  });

  it('scores skipped intermediate directories high via soft Segment-LCS F_1.5', () => {
    const alignMatch = computeDirectoryAlignment(
      ['assets', 'scripts', 'world', 'view'],
      ['assets', '_project', 'scripts', 'code', 'world', 'view'],
    );
    const alignWrong = computeDirectoryAlignment(
      ['assets', 'scripts', 'world', 'view'],
      ['assets', '_project', 'scripts', 'code', 'world', 'domain'],
    );

    expect(alignMatch.dirSim).toBeGreaterThan(0.85);
    expect(alignMatch.suffixSim).toBe(0.5);
    expect(alignMatch.dirSim).toBeGreaterThan(alignWrong.dirSim + 0.12);
  });

  it('enforces Mandatory Gate 1 (Terminal Floor Gate >= 0.55) to reject same-folder ghosts', () => {
    const ghostQuery = normalizeRawAiPath(
      'Assets/_Project/Scripts/Code/World/Domain/Hydrology/WaterPhysicsManager.cs',
      { rootName: 'Rivne' },
    );
    const realSibling = makeIndexed(
      'Assets/_Project/Scripts/Code/World/Domain/Hydrology/WaterBodyId.cs',
    );

    expect(scoreCandidatePath(ghostQuery, realSibling)).toBeNull();
  });
});