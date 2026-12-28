import { describe, it, expect, vi } from 'vitest';
import {
  BuildStructureSnapshotUseCase,
  type SnapshotWorkspaceNode,
} from '@/core/ai/application/BuildStructureSnapshotUseCase';
import { CSharpMetaCache } from '@/core/ai/infrastructure/cache/CSharpMetaCache';
import { treeSitterCSharpRuntime } from '@/core/services/csharp/TreeSitterCSharpRuntime';

function makeMockFileHandle(
  name: string,
  content: string,
  lastModified = 1_700_000_000_000,
) {
  const getFileSpy = vi.fn(async () => ({
    size: new TextEncoder().encode(content).byteLength,
    lastModified,
    text: async () => content,
  }));

  const handle = {
    kind: 'file' as const,
    name,
    getFile: getFileSpy,
  };

  return { handle, getFileSpy };
}

function makeWorkspaceFixture() {
  const hydroCs = `
namespace Rivne.World.Hydrology {
  public class HydrologyRouter : IHydrologyRouter {
    public int MaxDepth;
    public bool IsReady { get; }
    public HydroNode Route(WaterBodyId id, ILogger log) {
      var secret = "BODY_SECRET_999";
      return default;
    }
  }
}`;

  const hydroNodeCs = `
namespace Rivne.World.Hydrology {
  public struct HydroNode { public float Elevation; }
  public struct WaterBodyId { public int Value; }
  public interface IHydrologyRouter { HydroNode Route(WaterBodyId id, ILogger log); }
  public interface ILogger { void Info(string m); }
}`;

  const asmdefText = `
// World Hydrology assembly
{
  "name": "Rivne.World.Hydrology",
  "references": ["GUID:1234", "Rivne.Base.Core"]
}`;

  const h1 = makeMockFileHandle('HydrologyRouter.cs', hydroCs);
  const h2 = makeMockFileHandle('HydroNode.cs', hydroNodeCs);
  const h3 = makeMockFileHandle('Rivne.World.Hydrology.asmdef', asmdefText);
  const hIgnored = makeMockFileHandle('Ignored.cs', 'public class Ignored {}');

  const nodes: SnapshotWorkspaceNode[] = [
    {
      id: 'r',
      name: 'Rivne',
      relativePath: 'Rivne',
      isDirectory: true,
      sizeBytes: 0,
      depth: 0,
      isSelected: true,
      isIgnored: false,
      isGloballyIgnored: false,
      isLocallyIgnored: false,
      handle: null,
    },
    {
      id: 'd1',
      name: 'Hydrology',
      relativePath: 'Rivne/Hydrology',
      isDirectory: true,
      sizeBytes: 0,
      depth: 1,
      isSelected: true,
      isIgnored: false,
      isGloballyIgnored: false,
      isLocallyIgnored: false,
      handle: null,
    },
    {
      id: 'f1',
      name: 'HydrologyRouter.cs',
      relativePath: 'Rivne/Hydrology/HydrologyRouter.cs',
      isDirectory: false,
      sizeBytes: 300,
      depth: 2,
      isSelected: true,
      isIgnored: false,
      isGloballyIgnored: false,
      isLocallyIgnored: false,
      handle: h1.handle,
    },
    {
      id: 'f2',
      name: 'HydroNode.cs',
      relativePath: 'Rivne/Hydrology/HydroNode.cs',
      isDirectory: false,
      sizeBytes: 250,
      depth: 2,
      isSelected: false, // Unselected manually — still included in 'all_eligible'
      isIgnored: false,
      isGloballyIgnored: false,
      isLocallyIgnored: false,
      handle: h2.handle,
    },
    {
      id: 'f3',
      name: 'Rivne.World.Hydrology.asmdef',
      relativePath: 'Rivne/Hydrology/Rivne.World.Hydrology.asmdef',
      isDirectory: false,
      sizeBytes: 120,
      depth: 2,
      isSelected: true,
      isIgnored: false,
      isGloballyIgnored: false,
      isLocallyIgnored: false,
      handle: h3.handle,
    },
    {
      id: 'f4',
      name: 'Ignored.cs',
      relativePath: 'Rivne/Hydrology/Ignored.cs',
      isDirectory: false,
      sizeBytes: 100,
      depth: 2,
      isSelected: false,
      isIgnored: true,
      isGloballyIgnored: true,
      isLocallyIgnored: false,
      handle: hIgnored.handle,
    },
  ];

  return { nodes, h1, h2, h3, hIgnored };
}

describe('BuildStructureSnapshotUseCase — Zero-IO Fast Path, Caching, F9 Guard & Token Reduction', () => {
  it('performs ZERO disk reads and ZERO WASM parses when metaMode === "off" (Invariant I5)', async () => {
    const { nodes, h1, h2, h3, hIgnored } = makeWorkspaceFixture();
    const parseSpy = vi.spyOn(treeSitterCSharpRuntime, 'parse');

    try {
      const useCase = new BuildStructureSnapshotUseCase(new CSharpMetaCache(), {
        useWorker: false,
      });

      const snap = await useCase.execute({
        nodes,
        rootName: 'Rivne',
        sourceMode: 'browser-fs',
        scopeMode: 'all_eligible',
        metaMode: 'off',
        isRestoredFromProfile: false,
      });

      expect(h1.getFileSpy).not.toHaveBeenCalled();
      expect(h2.getFileSpy).not.toHaveBeenCalled();
      expect(h3.getFileSpy).not.toHaveBeenCalled();
      expect(hIgnored.getFileSpy).not.toHaveBeenCalled();
      expect(parseSpy).not.toHaveBeenCalled();

      // Excludes globally ignored file, includes unselected file under all_eligible
      expect(snap.activeFileCount).toBe(3);
      expect(snap.wireText).toContain('HydrologyRouter.cs');
      expect(snap.wireText).toContain('HydroNode.cs');
      expect(snap.wireText).not.toContain('Ignored.cs');

      // selected_only scope omits unselected f2
      const selectedSnap = await useCase.execute({
        nodes,
        rootName: 'Rivne',
        sourceMode: 'browser-fs',
        scopeMode: 'selected_only',
        metaMode: 'off',
        isRestoredFromProfile: false,
      });
      expect(selectedSnap.activeFileCount).toBe(2);
      expect(selectedSnap.wireText).not.toContain('HydroNode.cs');
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('caches parsed AST across compact <-> full toggles (0 re-parses), respects F9 profile hydration, and never leaks source body', async () => {
    const { nodes } = makeWorkspaceFixture();
    const cache = new CSharpMetaCache();
    const useCase = new BuildStructureSnapshotUseCase(cache, {
      useWorker: false,
    });
    const parseSpy = vi.spyOn(treeSitterCSharpRuntime, 'parse');

    try {
      // Cold run in compact mode with F9 isRestoredFromProfile: true
      const compactSnap = await useCase.execute({
        nodes,
        rootName: 'Rivne',
        sourceMode: 'browser-fs',
        scopeMode: 'all_eligible',
        metaMode: 'compact',
        isRestoredFromProfile: true,
      });

      expect(parseSpy).toHaveBeenCalledTimes(2); // Only the 2 eligible .cs files
      expect(compactSnap.csharpFilesParsed).toBe(2);
      expect(compactSnap.asmdefFilesParsed).toBe(1);
      expect(compactSnap.wireText).toContain(
        'HydrologyRouter.cs | T::(IHydrologyRouter) | D:',
      );
      expect(compactSnap.wireText).toContain(
        'Rivne.World.Hydrology.asmdef | M:Rivne.World.Hydrology->Rivne.Base.Core',
      );
      // Zero source body leakage (Invariant I6)
      expect(compactSnap.wireText).not.toContain('BODY_SECRET_999');

      // Warm toggle to full mode: ZERO Tree-sitter re-parses!
      const fullSnap = await useCase.execute({
        nodes,
        rootName: 'Rivne',
        sourceMode: 'browser-fs',
        scopeMode: 'all_eligible',
        metaMode: 'full',
        isRestoredFromProfile: true,
      });

      expect(parseSpy).toHaveBeenCalledTimes(2); // Still 2 total!
      expect(fullSnap.wireText).toContain('Classes: HydrologyRouter (IHydrologyRouter)');
      expect(fullSnap.wireText).toContain('Methods: HydroNode Route');
      expect(fullSnap.wireText).not.toContain('BODY_SECRET_999');
      expect(compactSnap.estimatedWireTokens).toBeLessThan(fullSnap.estimatedWireTokens);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('aborts cleanly when AbortSignal is already aborted', async () => {
    const { nodes } = makeWorkspaceFixture();
    const ctrl = new AbortController();
    ctrl.abort();

    const useCase = new BuildStructureSnapshotUseCase(new CSharpMetaCache(), {
      useWorker: false,
    });

    await expect(
      useCase.execute({
        nodes,
        rootName: 'Rivne',
        sourceMode: 'browser-fs',
        scopeMode: 'all_eligible',
        metaMode: 'compact',
        isRestoredFromProfile: false,
        signal: ctrl.signal,
      }),
    ).rejects.toThrowError(/Aborted/);
  });
});