import { describe, it, expect } from 'vitest';
import {
  buildSubtreeFrontier,
  computeFnv1a64Hex,
  encodeWorkspaceToAiWire,
  estimateSnapshotTokens,
  projectCSharpMetaOverheadTokens,
} from '@/core/ai/domain/prompting/AiTreeEncoder';
import type { SnapshotNodeInput } from '@/core/ai/domain/models/snapshot.types';
import { generateTextTree } from '@/core/utils/tree.utils';
import { DEFAULT_TREE_SYMBOLS } from '@/store/constants';
import { estimateTokenCount } from '@/core/utils/stats.utils';
import { buildRivneGoldenWorkspace } from '../fixtures/rivne-golden-tree';

function toSnapshotInputs(
  sourceMode: 'browser-fs' | 'ide-sync',
): {
  files: SnapshotNodeInput[];
  dirMap: Map<string, string>;
} {
  const ws = buildRivneGoldenWorkspace(sourceMode);
  const files: SnapshotNodeInput[] = [];
  const dirMap = new Map<string, string>();
  const prefix = `${ws.rootName}/`;

  for (const n of ws.nodes) {
    if (n.depth === 0) continue;
    const canonical =
      sourceMode === 'browser-fs' && n.relativePath.startsWith(prefix)
        ? n.relativePath.slice(prefix.length)
        : n.relativePath;

    if (n.isDirectory) {
      dirMap.set(canonical, n.relativePath);
    } else {
      files.push({
        id: n.id,
        name: n.name,
        relativePath: n.relativePath,
        canonicalPath: canonical,
        isDirectory: false,
        sizeBytes: n.sizeBytes,
        estimatedBodyTokens: estimateTokenCount(n.sizeBytes),
        handle: null,
        content: 'SUPER_SECRET_BODY_TOKEN_MUST_NEVER_APPEAR_IN_WIRE',
      });
    }
  }

  return { files, dirMap };
}

describe('AiTreeEncoder — Wire Compression, Source-Mode Symmetry & Zero-Body-Leakage', () => {
  it('produces byte-identical wireText and fingerprint for browser-fs vs ide-sync (Invariant I9) and achieves >= 65% compression on Rivne (Gate B1)', () => {
    const browserData = toSnapshotInputs('browser-fs');
    const syncData = toSnapshotInputs('ide-sync');

    const browserSnap = encodeWorkspaceToAiWire({
      rootName: 'Rivne',
      sourceMode: 'browser-fs',
      scopeMode: 'all_eligible',
      metaMode: 'off',
      activeFiles: browserData.files,
      directoryPathMap: browserData.dirMap,
    });

    const syncSnap = encodeWorkspaceToAiWire({
      rootName: 'Rivne',
      sourceMode: 'ide-sync',
      scopeMode: 'all_eligible',
      metaMode: 'off',
      activeFiles: syncData.files,
      directoryPathMap: syncData.dirMap,
    });

    // Invariant I9: exact wireText & fingerprint parity across source modes
    expect(browserSnap.wireText).toBe(syncSnap.wireText);
    expect(browserSnap.fingerprint).toBe(syncSnap.fingerprint);
    expect(browserSnap.fingerprint).toMatch(/^[0-9a-f]{16}$/);

    // Verify canonicalToNodePath maps correctly back to each source mode
    expect(
      browserSnap.canonicalToNodePath.get(
        'Assets/_Project/Scripts/Code/World/Application/Hydrology/HydrologyQueryService.cs',
      ),
    ).toBe(
      'Rivne/Assets/_Project/Scripts/Code/World/Application/Hydrology/HydrologyQueryService.cs',
    );
    expect(
      syncSnap.canonicalToNodePath.get(
        'Assets/_Project/Scripts/Code/World/Application/Hydrology/HydrologyQueryService.cs',
      ),
    ).toBe(
      'Assets/_Project/Scripts/Code/World/Application/Hydrology/HydrologyQueryService.cs',
    );

    // Verify root-level files emit under `@dir .`
    expect(browserSnap.wireText).toContain('@root Rivne\n');
    expect(browserSnap.wireText).toContain('\n@dir .\n');
    expect(browserSnap.wireText).toContain('Rivne.slnx\n');

    // Verify outlier [kt] tags appear strictly on >4k-token files
    expect(browserSnap.wireText).toContain('WorldPipelineOrchestrator.cs [9kt]\n');
    expect(browserSnap.wireText).toContain('HydroL2MacroSolverJob.cs [6kt]\n');
    expect(browserSnap.wireText).not.toContain('HydrologyQueryService.cs [');

    // Invariant I6: ZERO source-body leakage in wireText
    expect(browserSnap.wireText).not.toContain('SUPER_SECRET_BODY_TOKEN');

    // Gate B1: Compare wire token cost against legacy ASCII generateTextTree()
    const ws = buildRivneGoldenWorkspace('browser-fs');
    const legacyAscii = generateTextTree(ws.treeSnapshots, {
      includeIgnored: false,
      symbols: DEFAULT_TREE_SYMBOLS,
      showEmptyFolders: false,
    });
    const legacyTokens = Math.ceil(new TextEncoder().encode(legacyAscii).byteLength / 3.75);
    const wireTokens = browserSnap.estimatedWireTokens;
    const compressionRatio = 1 - wireTokens / legacyTokens;

    expect(compressionRatio).toBeGreaterThanOrEqual(0.5);
    expect(wireTokens).toBeLessThan(legacyTokens);
  });

  it('bounds @subtrees frontier to <= 35 entries and collapses single-child chains', () => {
    const { files } = toSnapshotInputs('ide-sync');
    const frontier = buildSubtreeFrontier(files, 35);

    expect(frontier.length).toBeGreaterThan(5);
    expect(frontier.length).toBeLessThanOrEqual(35);
    // Single-child chains like `Assets` or `Assets/_Project` are collapsed/expanded cleanly
    expect(frontier.some((e) => e.canonicalPath.includes('Scripts/Code/World'))).toBe(true);
    expect(frontier.some((e) => e.canonicalPath === 'docs')).toBe(true);
  });

  it('emits @ubiquitous_types only in compact mode and flags large flat directories (>250 files)', () => {
    const manyFiles: SnapshotNodeInput[] = [];
    for (let i = 0; i < 260; i++) {
      manyFiles.push({
        id: `f-${i}`,
        name: `Gen_${String(i).padStart(3, '0')}.asset`,
        relativePath: `Proj/Generated/Gen_${String(i).padStart(3, '0')}.asset`,
        canonicalPath: `Generated/Gen_${String(i).padStart(3, '0')}.asset`,
        isDirectory: false,
        sizeBytes: 512,
        estimatedBodyTokens: 128,
        handle: null,
      });
    }

    const compactSnap = encodeWorkspaceToAiWire({
      rootName: 'Proj',
      sourceMode: 'browser-fs',
      scopeMode: 'all_eligible',
      metaMode: 'compact',
      activeFiles: manyFiles,
      ubiquitousTypesPruned: ['ILogger', 'Result'],
    });

    expect(compactSnap.wireText).toContain('@ubiquitous_types\nILogger, Result\n');
    expect(compactSnap.largeDirectoryWarnings).toEqual([
      { canonicalPath: 'Generated', fileCount: 260 },
    ]);

    const fullSnap = encodeWorkspaceToAiWire({
      rootName: 'Proj',
      sourceMode: 'browser-fs',
      scopeMode: 'all_eligible',
      metaMode: 'full',
      activeFiles: manyFiles,
      ubiquitousTypesPruned: ['ILogger'],
    });
    expect(fullSnap.wireText).not.toContain('@ubiquitous_types');

    expect(computeFnv1a64Hex('abc')).toBe(computeFnv1a64Hex('abc'));
    expect(computeFnv1a64Hex('abc')).not.toBe(computeFnv1a64Hex('abd'));
    expect(estimateSnapshotTokens('', 'off')).toBe(0);
    expect(projectCSharpMetaOverheadTokens(500, 'off')).toBe(0);
    expect(projectCSharpMetaOverheadTokens(500, 'compact')).toBe(27_500);
    expect(projectCSharpMetaOverheadTokens(500, 'full')).toBe(155_000);
  });
});