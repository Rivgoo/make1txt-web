import { describe, it, expect, beforeEach } from 'vitest';
import type { FileNode } from '@/core/types/file.types';
import { DEFAULT_FILE_NODE_AI_FIELDS } from '@/core/utils/node-eligibility.utils';
import { computeNodes } from '@/store/helpers/node.helper';
import { useFileStore } from '@/store/useFileStore';
import type { CompiledAiRuleSet } from '@/core/ai/domain/models/curation.types';

function makeFileNode(
  id: string,
  name: string,
  relativePath: string,
  isDirectory: boolean,
  depth: number,
  parentId: string | null,
  sizeBytes = 4_000,
): FileNode {
  return {
    id,
    name,
    relativePath,
    isDirectory,
    sizeBytes: isDirectory ? 0 : sizeBytes,
    handle: null,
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
    csharpCompressionLevel: 'none',
    csharpCompressionSource: 'default',
    csharpCompressionAnchorPath: null,
    ...DEFAULT_FILE_NODE_AI_FIELDS,
  };
}

function buildTestNodes(): FileNode[] {
  return [
    makeFileNode('r', 'Proj', 'Proj', true, 0, null),
    makeFileNode('d-hydro', 'Hydrology', 'Proj/Hydrology', true, 1, 'r'),
    makeFileNode('f-h1', 'Solver.cs', 'Proj/Hydrology/Solver.cs', false, 2, 'd-hydro', 8_000),
    makeFileNode('f-h2', 'Unchecked.cs', 'Proj/Hydrology/Unchecked.cs', false, 2, 'd-hydro', 4_000),
    makeFileNode('d-audio', 'Audio', 'Proj/Audio', true, 1, 'r'),
    makeFileNode('f-a1', 'Mixer.cs', 'Proj/Audio/Mixer.cs', false, 2, 'd-audio', 12_000),
    makeFileNode('f-a2', 'Clips.cs', 'Proj/Audio/Clips.cs', false, 2, 'd-audio', 12_000),
    makeFileNode('d-vendor', 'Vendor', 'Proj/Vendor', true, 1, 'r'),
    makeFileNode('f-v1', 'Lib.cs', 'Proj/Vendor/Lib.cs', false, 2, 'd-vendor', 20_000),
    makeFileNode('d-terrain', 'Terrain', 'Proj/Terrain', true, 1, 'r'),
    makeFileNode('f-t1', 'Dem.cs', 'Proj/Terrain/Dem.cs', false, 2, 'd-terrain', 16_000),
  ];
}

function makeCompiledRules(): CompiledAiRuleSet {
  return {
    defaultVerdict: 'keep',
    ruleMap: {
      'Proj/Audio': 'exclude',
      'Proj/Vendor': 'exclude',
      'Proj/Terrain': 'review',
    },
    ruleMetadataMap: {
      'Proj/Audio': { verdict: 'exclude', reason: 'Audio unrelated', sourceRuleId: 'r1' },
      'Proj/Vendor': { verdict: 'exclude', reason: 'Vendor unrelated', sourceRuleId: 'r2' },
      'Proj/Terrain': {
        verdict: 'review',
        reason: 'DEM adjacent',
        leaning: 'likely_keep',
        sourceRuleId: 'r3',
      },
    },
    diagnostics: {
      polarity: 'exclude_list',
      defaultVerdict: 'keep',
      totalInputRules: 3,
      canonicalRuleCount: 3,
      redundantRulesPruned: 0,
      samePathConflicts: [],
      extremeExclusionWarning: false,
      resolvedCounts: { keepFiles: 2, reviewFiles: 1, excludeFiles: 3 },
    },
  };
}

describe('Store Integration — Token Conservation, Zero Double-Counting & Non-Destructive Involution', () => {
  beforeEach(() => {
    const nodes = buildTestNodes();
    // Pre-uncheck f-h2 manually to verify strict non-destructive preservation (L1)
    nodes.find((n) => n.id === 'f-h2')!.isSelected = false;

    useFileStore.setState({
      nodes,
      isAiFilterActive: false,
      activeAiSession: null,
      aiCompiledRuleSet: null,
      aiDispositionPolicy: {
        onExclude: 'demote_to_meta_only',
        onUnresolvedReview: 'keep_full',
      },
      aiUserOverrides: {},
      baseMetricsMap: {
        'f-h1': { bytes: 8_000, exactTokens: 2_000 },
        'f-a1': { bytes: 12_000, exactTokens: 3_000 },
        'f-a2': { bytes: 12_000, exactTokens: 3_000 },
        'f-v1': { bytes: 20_000, exactTokens: 5_000 },
        'f-t1': { bytes: 16_000, exactTokens: 4_000 },
      },
      optimizedMetricsMap: {},
      localFilters: {
        ...useFileStore.getState().localFilters,
        outputModeOverrides: { 'Proj/Vendor': 'structure-only' }, // Manual L5 meta-only!
        generateTree: false,
      },
    });

    useFileStore.setState((s) => ({ nodes: computeNodes(s) }));
  });

  it('satisfies Conservation Laws (I4), zero double-counting with manual structure-only, and auto-enables generateTree', () => {
    const store = useFileStore.getState();

    // Baseline pre-AI snapshot (5 manually selected files: f-h1, f-a1, f-a2, f-v1, f-t1; f-h2 unchecked)
    const beforeStats = store.getStats();
    const beforeNodesSnapshot = useFileStore.getState().nodes.map((n) => ({
      id: n.id,
      isSelected: n.isSelected,
      outputMode: n.outputMode,
      outputModeSource: n.outputModeSource,
    }));

    expect(beforeStats.fullSelectedFiles).toBe(4);
    expect(beforeStats.structureOnlyFiles).toBe(1); // Manual Proj/Vendor
    expect(beforeStats.aiExcludedFiles).toBe(0);
    expect(beforeStats.aiDemotedMetaFiles).toBe(0);

    // Activate AI Filter with onExclude = 'demote_to_meta_only' while generateTree === false
    useFileStore.setState({ aiCompiledRuleSet: makeCompiledRules() });
    const { autoEnabledTree } = useFileStore.getState().setAiFilterActive(true);
    expect(autoEnabledTree).toBe(true);
    expect(useFileStore.getState().localFilters.generateTree).toBe(true);

    const metaStats = useFileStore.getState().getStats();
    // Conservation Law: full(2: f-h1, f-t1) + structureOnly(3: f-v1 manual + f-a1,f-a2 AI) + aiExcluded(0) === 5
    expect(
      metaStats.fullSelectedFiles +
        metaStats.structureOnlyFiles +
        metaStats.aiExcludedFiles,
    ).toBe(5);
    // ZERO double-counting: Proj/Vendor (f-v1) stays manual structure-only; only f-a1 & f-a2 are AI-demoted!
    expect(metaStats.aiDemotedMetaFiles).toBe(2);
    expect(metaStats.aiDemotedSavedTokens).toBe(6_000);
    expect(metaStats.structureOnlySavedTokens).toBe(11_000); // 5k manual + 6k AI
    expect(metaStats.aiUnresolvedReviewFiles).toBe(1); // f-t1

    // Switch live to onExclude = 'exclude_from_selection' (0 API calls)
    useFileStore
      .getState()
      .setAiDispositionPolicy({ onExclude: 'exclude_from_selection' });
    const exclStats = useFileStore.getState().getStats();

    // Now f-a1, f-a2, f-v1 are AI-excluded (3); f-h1 & f-t1 remain full (2); 2 + 0 + 3 === 5
    expect(exclStats.aiExcludedFiles).toBe(3);
    expect(exclStats.aiExcludedSavedTokens).toBe(11_000);
    expect(exclStats.fullSelectedFiles).toBe(2);
    expect(exclStats.structureOnlyFiles).toBe(0);
    expect(
      exclStats.fullSelectedFiles +
        exclStats.structureOnlyFiles +
        exclStats.aiExcludedFiles,
    ).toBe(5);

    // Cached baseMetricsMap entries MUST remain preserved for instant 0ms toggle-off!
    expect(useFileStore.getState().baseMetricsMap['f-a1']?.exactTokens).toBe(3_000);

    // Non-Destructive Involution (Invariant I1): toggle AI Filter OFF -> restores exact pre-AI state!
    useFileStore.getState().setAiFilterActive(false);
    const afterOffNodes = useFileStore.getState().nodes.map((n) => ({
      id: n.id,
      isSelected: n.isSelected,
      outputMode: n.outputMode,
      outputModeSource: n.outputModeSource,
    }));
    expect(afterOffNodes).toEqual(beforeNodesSnapshot);
    expect(useFileStore.getState().getStats()).toEqual(beforeStats);
  });

  it('supports L3 user override & bulk review triage directly through Zustand actions', () => {
    useFileStore.setState({ aiCompiledRuleSet: makeCompiledRules() });
    useFileStore.getState().setAiFilterActive(true);
    useFileStore
      .getState()
      .setAiDispositionPolicy({ onExclude: 'exclude_from_selection' });

    // Rescue Proj/Audio via L3 override
    useFileStore.getState().setNodeAiOverride('Proj/Audio', 'keep');
    const afterRescue = useFileStore.getState().getStats();
    expect(afterRescue.fullSelectedFiles).toBe(4); // f-h1, f-t1, f-a1, f-a2
    expect(afterRescue.aiExcludedFiles).toBe(1); // Only f-v1

    // Bulk resolve review tier via follow_leaning -> Proj/Terrain resolves to 'keep' (0 unresolved!)
    useFileStore.getState().bulkResolveAiReviewTier('follow_leaning');
    expect(useFileStore.getState().getStats().aiUnresolvedReviewFiles).toBe(0);

    // Clear all overrides -> returns to base AI verdicts
    useFileStore.getState().clearAllAiOverrides();
    expect(useFileStore.getState().getStats().aiExcludedFiles).toBe(3);
    expect(useFileStore.getState().getStats().aiUnresolvedReviewFiles).toBe(1);
  });
});