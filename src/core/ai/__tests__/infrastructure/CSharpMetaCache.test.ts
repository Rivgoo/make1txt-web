import { describe, it, expect } from 'vitest';
import {
  CSharpMetaCache,
  computeFnv1a32Hex,
} from '@/core/ai/infrastructure/cache/CSharpMetaCache';
import type { SerializedFileMetaData } from '@/core/services/CSharpAnalyzer';

const SAMPLE_META: SerializedFileMetaData = {
  classes: [{ name: 'HydroQuery', baseClass: null, interfaces: ['IHydroQuery'] }],
  interfaces: [],
  structs: [],
  records: [],
  enums: [],
  delegates: [],
  publicMethods: ['void Run()'],
  publicProperties: [],
  publicFields: [],
  usedTypes: ['HydroQuery', 'IHydroQuery'],
};

describe('CSharpMetaCache — Incremental AST Metadata Caching & Surgical Invalidation', () => {
  it('returns cache hits on matching (sizeBytes, lastModified) and misses when either changes', () => {
    const cache = new CSharpMetaCache();
    const path = 'Rivne/Assets/HydroQuery.cs';

    cache.setCSharp(path, {
      sizeBytes: 1200,
      lastModified: 1_700_000_000_000,
      meta: SAMPLE_META,
    });

    expect(
      cache.getCSharp(path, { sizeBytes: 1200, lastModified: 1_700_000_000_000 }),
    ).toEqual(SAMPLE_META);

    // Modified file size -> miss
    expect(
      cache.getCSharp(path, { sizeBytes: 1204, lastModified: 1_700_000_000_000 }),
    ).toBeNull();

    // Modified mtime -> miss
    expect(
      cache.getCSharp(path, { sizeBytes: 1200, lastModified: 1_700_000_005_000 }),
    ).toBeNull();
  });

  it('validates ide-sync string entries via contentHash and supports surgical path eviction', () => {
    const cache = new CSharpMetaCache();
    const csPath = 'Assets/A.cs';
    const asmPath = 'Assets/World.asmdef';

    const hash1 = computeFnv1a32Hex('class A {}');
    const hash2 = computeFnv1a32Hex('class A { int x; }');

    cache.setCSharp(csPath, {
      sizeBytes: 10,
      lastModified: 0,
      contentHash: hash1,
      meta: SAMPLE_META,
    });
    cache.setAsmdef(asmPath, {
      sizeBytes: 40,
      lastModified: 0,
      contentHash: computeFnv1a32Hex('{"name":"World"}'),
      meta: { moduleName: 'World', references: [] },
    });

    expect(
      cache.getCSharp(csPath, { sizeBytes: 10, lastModified: 0, contentHash: hash1 }),
    ).toEqual(SAMPLE_META);
    expect(
      cache.getCSharp(csPath, { sizeBytes: 10, lastModified: 0, contentHash: hash2 }),
    ).toBeNull();

    // Surgical eviction drops only csPath, keeping asmPath warm
    expect(cache.invalidatePaths([csPath])).toBe(1);
    expect(cache.getStats()).toEqual({ csharpEntries: 0, asmdefEntries: 1 });

    cache.clear();
    expect(cache.getStats()).toEqual({ csharpEntries: 0, asmdefEntries: 0 });
  });
});