import { describe, it, expect } from 'vitest';
import { buildWorkspacePathIndex } from '@/core/ai/domain/grounding/WorkspacePathIndex';
import { buildRivneGoldenWorkspace } from '../fixtures/rivne-golden-tree';

describe('WorkspacePathIndex — Multi-Key Indexing, Symmetry & CamelCase Picker Search', () => {
  it('builds symmetric indexes for browser-fs and ide-sync with exact descendantFileCount', () => {
    const browserWs = buildRivneGoldenWorkspace('browser-fs');
    const syncWs = buildRivneGoldenWorkspace('ide-sync');

    const browserIdx = buildWorkspacePathIndex({
      nodes: browserWs.nodes,
      rootName: 'Rivne',
      sourceMode: 'browser-fs',
    });
    const syncIdx = buildWorkspacePathIndex({
      nodes: syncWs.nodes,
      rootName: 'Rivne',
      sourceMode: 'ide-sync',
    });

    expect(browserIdx.allNodes.length).toBe(syncIdx.allNodes.length);

    const hydroDirBrowser = browserIdx.getExact(
      'Assets/_Project/Scripts/Code/World/Application/Hydrology',
    );
    const hydroDirSync = syncIdx.getExact(
      'Assets/_Project/Scripts/Code/World/Application/Hydrology',
    );

    expect(hydroDirBrowser).toBeDefined();
    expect(hydroDirSync).toBeDefined();
    expect(hydroDirBrowser!.descendantFileCount).toBe(5);
    expect(hydroDirBrowser!.nodeRelativePath).toBe(
      'Rivne/Assets/_Project/Scripts/Code/World/Application/Hydrology',
    );
    expect(hydroDirSync!.nodeRelativePath).toBe(
      'Assets/_Project/Scripts/Code/World/Application/Hydrology',
    );

    // Basename index detects ConsoleIntegration collision across Core and Unity
    expect(browserIdx.getByBasename('consoleintegration')).toHaveLength(2);
  });

  it('supports substring and PascalCase/camelCase acronym search for Manual Workspace Picker', () => {
    const ws = buildRivneGoldenWorkspace('browser-fs');
    const idx = buildWorkspacePathIndex({
      nodes: ws.nodes,
      rootName: 'Rivne',
      sourceMode: 'browser-fs',
    });

    // CamelCase acronym "HMTS" -> HydrologyMacroTileStreamingCoordinator.cs
    const camelHits = idx.searchWorkspacePaths('HMTS', 10);
    expect(
      camelHits.some(
        (h) =>
          h.canonicalPath ===
          'Assets/_Project/Scripts/Code/World/Application/Hydrology/HydrologyMacroTileStreamingCoordinator.cs',
      ),
    ).toBe(true);

    // Exact basename search ranks exact directory/file first
    const hydroHits = idx.searchWorkspacePaths('Hydrology', 20);
    expect(hydroHits.length).toBeGreaterThanOrEqual(6);
    expect(hydroHits[0].canonicalPath.toLowerCase().endsWith('hydrology')).toBe(
      true,
    );
  });
});