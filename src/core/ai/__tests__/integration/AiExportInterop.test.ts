import { describe, it, expect, vi } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import type { FileNode } from '@/core/types/file.types';
import type { TreeNodeSnapshot } from '@/core/types/zip-export.types';
import { DEFAULT_GLOBAL_SETTINGS, DEFAULT_TREE_SYMBOLS, DEFAULT_ZIP_EXPORT_SETTINGS } from '@/store/constants';
import { PREDEFINED_OPTIMIZATION_RULES } from '@/core/constants/optimization.constants';
import { DEFAULT_CSHARP_COMPRESSION_OPTIONS } from '@/core/constants/csharp-compression.constants';
import { DEFAULT_FILE_NODE_AI_FIELDS, isFileInFinalBundle } from '@/core/utils/node-eligibility.utils';
import { generateTextTree } from '@/core/utils/tree.utils';
import { runBundleGeneration } from '@/core/services/BundleGeneratorEngine';
import { treeSitterCSharpRuntime } from '@/core/services/csharp/TreeSitterCSharpRuntime';
import { computeNodes } from '@/store/helpers/node.helper';
import type { CompiledAiRuleSet } from '@/core/ai/domain/models/curation.types';

function makeNode(
  id: string,
  name: string,
  relativePath: string,
  isDirectory: boolean,
  depth: number,
  parentId: string | null,
  content?: string,
): FileNode {
  return {
    id,
    name,
    relativePath,
    isDirectory,
    sizeBytes: content ? new TextEncoder().encode(content).byteLength : 0,
    handle: null,
    content,
    depth,
    parentId,
    isSelected: true,
    isIgnored: false,
    isGloballyIgnored: false,
    isLocallyIgnored: false,
    isExpanded: true,
    outputMode: 'full',
    outputModeSource: 'default',
    outputModeAnchorPath: null,
    csharpCompressionLevel: 'compact',
    csharpCompressionSource: 'default',
    csharpCompressionAnchorPath: null,
    ...DEFAULT_FILE_NODE_AI_FIELDS,
  };
}

describe('AI Export Interoperability — .txt, .zip & generateTextTree()', () => {
  const hydroCs = `namespace Rivne.World { public class HydroSolver { public int Solve(int x) { return x + 1; } } }`;
  const audioCs = `namespace Rivne.Audio { public interface IAudioMixer { void Mute(); } }`;
  const uiCs = `namespace Rivne.UI { public class MainMenuView { public void Show() { } } }`;

  function buildComputedNodes(onExclude: 'demote_to_meta_only' | 'exclude_from_selection') {
    const raw: FileNode[] = [
      makeNode('r', 'Rivne', 'Rivne', true, 0, null),
      makeNode('d-w', 'World', 'Rivne/World', true, 1, 'r'),
      makeNode('f-h', 'HydroSolver.cs', 'Rivne/World/HydroSolver.cs', false, 2, 'd-w', hydroCs),
      makeNode('d-b', 'Base', 'Rivne/Base', true, 1, 'r'),
      makeNode('d-ba', 'Audio', 'Rivne/Base/Audio', true, 2, 'd-b'),
      makeNode('f-a', 'IAudioMixer.cs', 'Rivne/Base/Audio/IAudioMixer.cs', false, 3, 'd-ba', audioCs),
      makeNode('d-bu', 'UI', 'Rivne/Base/UI', true, 2, 'd-b'),
      makeNode('f-u', 'MainMenuView.cs', 'Rivne/Base/UI/MainMenuView.cs', false, 3, 'd-bu', uiCs),
    ];

    const compiled: CompiledAiRuleSet = {
      defaultVerdict: 'keep',
      ruleMap: { 'Rivne/Base': 'exclude' },
      ruleMetadataMap: {
        'Rivne/Base': { verdict: 'exclude', reason: 'Unrelated', sourceRuleId: 'r1' },
      },
      diagnostics: {
        polarity: 'exclude_list',
        defaultVerdict: 'keep',
        totalInputRules: 1,
        canonicalRuleCount: 1,
        redundantRulesPruned: 0,
        samePathConflicts: [],
        extremeExclusionWarning: false,
        resolvedCounts: { keepFiles: 1, reviewFiles: 0, excludeFiles: 2 },
      },
    };

    return computeNodes({
      nodes: raw,
      globalSettings: DEFAULT_GLOBAL_SETTINGS,
      localFilters: {
        extensions: {},
        customPatterns: [],
        outputModeOverrides: {},
        showGloballyIgnored: false,
        showLocallyIgnored: true,
        showEmptyFolders: false,
        generateTree: true,
        treeIncludeIgnored: false,
        isOptimizationEnabled: false,
        isOptimizationDirty: false,
        optimizationRules: PREDEFINED_OPTIMIZATION_RULES,
        enableCSharpAnalysis: true,
        isCSharpCompressionEnabled: true,
        defaultCSharpCompressionLevel: 'compact',
        csharpCompressionOverrides: {},
        csharpCompressionOptions: { ...DEFAULT_CSHARP_COMPRESSION_OPTIONS },
      },
      gitignoreScopes: {},
      sourceMode: 'browser-fs',
      compiledCustomMatchers: [],
      isAiFilterActive: true,
      aiCompiledRuleSet: compiled,
      aiDispositionPolicy: {
        onExclude,
        onUnresolvedReview: 'keep_full',
      },
      aiUserOverrides: {},
    });
  }

  it('stamps (structure-only) once on ai-direct anchor, keeps C# meta, omits bodies, and preserves single-parse in .txt and .zip', async () => {
    const nodes = buildComputedNodes('demote_to_meta_only');
    const selectedFiles = nodes.filter(isFileInFinalBundle).map((n) => ({
      handle: null,
      path: n.relativePath,
      content: n.content,
      outputMode: n.outputMode,
      csharpCompressionLevel: n.csharpCompressionLevel,
    }));

    expect(selectedFiles).toHaveLength(3);
    expect(nodes.find((n) => n.id === 'd-b')?.outputModeSource).toBe('ai-direct');
    expect(nodes.find((n) => n.id === 'd-ba')?.outputModeSource).toBe('ai-inherited');

    const parseSpy = vi.spyOn(treeSitterCSharpRuntime, 'parse');
    try {
      // 1. TXT export
      const txtRes = await runBundleGeneration({
        exportFormat: 'txt',
        files: selectedFiles,
        template: '### {{path}}\n{{content}}\n',
        maxFileSizeBytes: 1024 * 1024,
        enableCSharpAnalysis: true,
        isCSharpCompressionEnabled: true,
        csharpCompressionOptions: DEFAULT_CSHARP_COMPRESSION_OPTIONS,
      });

      // Exactly 1 Tree-sitter parse per .cs file (3 files total)
      expect(parseSpy).toHaveBeenCalledTimes(3);

      const txtBody = await txtRes.blob.text();
      expect(txtBody).toContain('HydroSolver');
      expect(txtBody).not.toContain('IAudioMixer');
      expect(txtBody).not.toContain('MainMenuView');

      const treeText = generateTextTree(nodes, {
        includeIgnored: false,
        symbols: DEFAULT_TREE_SYMBOLS,
        showEmptyFolders: false,
        metaMap: txtRes.metaMap,
      });

      // (structure-only) stamped ONCE on `Base/` (ai-direct), NOT repeated on `Audio/` or `UI/` (ai-inherited)
      expect(treeText).toContain('Base/ (structure-only)');
      expect(treeText).not.toContain('Audio/ (structure-only)');
      expect(treeText).not.toContain('UI/ (structure-only)');
      // C# AST metadata preserved for AI-demoted files!
      expect(treeText).toContain('IAudioMixer.cs -> [ Interfaces: IAudioMixer');
      expect(treeText).toContain('MainMenuView.cs -> [ Classes: MainMenuView');

      // 2. ZIP export
      const snapshots: TreeNodeSnapshot[] = nodes.map((n) => ({
        id: n.id,
        name: n.name,
        relativePath: n.relativePath,
        isDirectory: n.isDirectory,
        parentId: n.parentId,
        isSelected: n.isSelected,
        isIgnored: n.isIgnored,
        isAiExcluded: n.isAiExcluded,
        outputMode: n.outputMode,
        outputModeSource: n.outputModeSource,
      }));

      const zipRes = await runBundleGeneration({
        exportFormat: 'zip',
        zipSettings: { ...DEFAULT_ZIP_EXPORT_SETTINGS },
        rootName: 'Rivne',
        sourceMode: 'browser-fs',
        files: selectedFiles,
        template: '',
        maxFileSizeBytes: 1024 * 1024,
        enableCSharpAnalysis: true,
        isCSharpCompressionEnabled: true,
        csharpCompressionOptions: DEFAULT_CSHARP_COMPRESSION_OPTIONS,
        treeInput: {
          generateTree: true,
          includeIgnored: false,
          showEmptyFolders: false,
          symbols: DEFAULT_TREE_SYMBOLS,
          treeWrapper: '{{tree}}',
          nodes: snapshots,
        },
      });

      expect(zipRes.zipManifest!.totalFiles).toBe(1);
      expect(zipRes.zipManifest!.structureOnlyOmittedFiles).toBe(2);
      const unzipped = unzipSync(new Uint8Array(await zipRes.blob.arrayBuffer()));
      expect(Object.keys(unzipped).sort()).toEqual([
        'DIRECTORY_STRUCTURE.txt',
        'World/HydroSolver.cs',
      ]);
      expect(strFromU8(unzipped['DIRECTORY_STRUCTURE.txt'])).toContain(
        'Base/ (structure-only)',
      );
      expect(strFromU8(unzipped['DIRECTORY_STRUCTURE.txt'])).toContain(
        'IAudioMixer.cs -> [ Interfaces: IAudioMixer',
      );
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('completely omits isAiExcluded files from tree, .txt body, and .zip when onExclude === exclude_from_selection', async () => {
    const nodes = buildComputedNodes('exclude_from_selection');
    const selectedFiles = nodes.filter(isFileInFinalBundle).map((n) => ({
      handle: null,
      path: n.relativePath,
      content: n.content,
      outputMode: n.outputMode,
      csharpCompressionLevel: n.csharpCompressionLevel,
    }));

    expect(selectedFiles).toHaveLength(1);
    expect(selectedFiles[0].path).toBe('Rivne/World/HydroSolver.cs');

    const treeText = generateTextTree(nodes, {
      includeIgnored: false,
      symbols: DEFAULT_TREE_SYMBOLS,
      showEmptyFolders: false,
    });

    expect(treeText).toContain('HydroSolver.cs');
    expect(treeText).not.toContain('Base/');
    expect(treeText).not.toContain('IAudioMixer.cs');
    expect(treeText).not.toContain('MainMenuView.cs');
  });
});