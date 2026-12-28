import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import { DatabaseService } from '@/core/services/DatabaseService';
import { WebCryptoKeyVault } from '@/core/ai/infrastructure/crypto/WebCryptoKeyVault';
import {
  analyzeMigrationCompatibility,
  applyRulesBundleToFilters,
  canonicalizeSavedLocalFilters,
  exportProfilesToJsonString,
  exportRulesToBundle,
  parseAndValidateRulesBundle,
  parseImportedProfilesJson,
  rebaseSavedLocalFilters,
} from '@/core/services/ProfileMigrationService';
import type { Profile, SavedLocalFilters } from '@/core/types/file.types';
import { DEFAULT_GLOBAL_SETTINGS } from '@/store/constants';
import { PREDEFINED_OPTIMIZATION_RULES } from '@/core/constants/optimization.constants';
import { DEFAULT_CSHARP_COMPRESSION_OPTIONS } from '@/core/constants/csharp-compression.constants';
import { DEFAULT_AI_DISPOSITION_POLICY } from '@/core/ai/domain/models/curation.types';
import { useFileStore } from '@/store/useFileStore';
import { DEFAULT_FILE_NODE_AI_FIELDS } from '@/core/utils/node-eligibility.utils';
import { computeNodes } from '@/store/helpers/node.helper';
import type { AiFilterSession } from '@/core/ai/domain/models/session.types';

const SECRET_TEST_KEY = 'AIzaSyTopSecretMustNeverAppearInExports9999';

function makeFiltersWithAi(root = 'RivneOld'): SavedLocalFilters {
  return {
    hiddenExtensions: ['.log'],
    customPatterns: [],
    outputModeOverrides: {},
    showGloballyIgnored: false,
    showLocallyIgnored: true,
    showEmptyFolders: false,
    generateTree: true,
    treeIncludeIgnored: false,
    isOptimizationEnabled: false,
    optimizationRules: PREDEFINED_OPTIMIZATION_RULES,
    enableCSharpAnalysis: true,
    isCSharpCompressionEnabled: false,
    defaultCSharpCompressionLevel: 'compact',
    csharpCompressionOverrides: {},
    csharpCompressionOptions: { ...DEFAULT_CSHARP_COMPRESSION_OPTIONS },
    aiFilterState: {
      isActive: true,
      defaultVerdict: 'keep',
      ruleMap: {
        [`${root}/Assets/Base/Audio`]: 'exclude',
        [`${root}/Assets/World/Terrain`]: 'review',
      },
      ruleReasons: {
        [`${root}/Assets/Base/Audio`]: 'Audio unrelated',
        [`${root}/Assets/World/Terrain`]: 'DEM input',
      },
      reviewLeanings: {
        [`${root}/Assets/World/Terrain`]: 'likely_keep',
      },
      userOverrides: {
        [`${root}/Assets/Base/Audio/KeepMe.cs`]: 'keep',
      },
      dispositionPolicy: { ...DEFAULT_AI_DISPOSITION_POLICY },
      showAiExcludedInTree: true,
      taskSummary: 'Hydrology optimization',
      modelId: 'gemini-3.8-flash',
    },
  };
}

describe('AI Resync Reconciliation, Profile Migration Rebasing & Zero-Secret Export (Invariant I6)', () => {
  const activeDbs: DatabaseService[] = [];

  afterEach(() => {
    for (const db of activeDbs) db.close();
    activeDbs.length = 0;
  });

  it('canonicalizes, rebases OldRoot -> NewRoot, analyzes compatibility, transfers rules, and NEVER leaks API keys', async () => {
    // Store an active secret key in WebCryptoKeyVault to prove total isolation during export
    const db = new DatabaseService(`ExportSecDB_${crypto.randomUUID()}`);
    activeDbs.push(db);
    const vault = new WebCryptoKeyVault({ db });
    await vault.initialize();
    await vault.saveKey({
      label: 'Secret Key',
      rawSecret: SECRET_TEST_KEY,
      storageMode: 'encrypted_device',
    });

    const filters = makeFiltersWithAi('RivneOld');

    // 1. Canonicalization strips root prefix from all 4 AI path maps
    const canonical = canonicalizeSavedLocalFilters(filters, 'RivneOld');
    expect(canonical.aiFilterState?.ruleMap).toEqual({
      'Assets/Base/Audio': 'exclude',
      'Assets/World/Terrain': 'review',
    });
    expect(canonical.aiFilterState?.userOverrides).toEqual({
      'Assets/Base/Audio/KeepMe.cs': 'keep',
    });

    // 2. Rebasing RivneOld -> Rivne2026 updates all path maps and reports rebasedAiFilterRules
    const { filters: rebased, summary } = rebaseSavedLocalFilters(
      filters,
      'RivneOld',
      'Rivne2026',
    );
    expect(summary.rebasedAiFilterRules).toBe(3); // 2 ruleMap + 1 userOverrides
    expect(rebased.aiFilterState?.ruleMap).toEqual({
      'Rivne2026/Assets/Base/Audio': 'exclude',
      'Rivne2026/Assets/World/Terrain': 'review',
    });
    expect(rebased.aiFilterState?.ruleReasons).toEqual({
      'Rivne2026/Assets/Base/Audio': 'Audio unrelated',
      'Rivne2026/Assets/World/Terrain': 'DEM input',
    });

    // 3. Compatibility analysis detects matched & orphaned AI paths
    const compat = analyzeMigrationCompatibility(
      rebased,
      new Set(['Rivne2026/Assets/Base/Audio', 'Rivne2026/Assets/World/Terrain']),
      'RivneOld',
      'Rivne2026',
    );
    expect(compat.matchedPaths).toEqual([
      'Rivne2026/Assets/Base/Audio',
      'Rivne2026/Assets/World/Terrain',
    ]);
    expect(compat.orphanedPaths).toEqual(['Rivne2026/Assets/Base/Audio/KeepMe.cs']);

    // 4. Portable rule bundle export/validate/apply (Merge & Replace)
    const bundle = exportRulesToBundle(
      {
        settings: DEFAULT_GLOBAL_SETTINGS,
        localFilters: filters,
        rootName: 'RivneOld',
        profileName: 'Hydro Profile',
      },
      ['aiFilterRules'],
    );
    const bundleJson = JSON.stringify(bundle);
    expect(bundleJson).not.toContain(SECRET_TEST_KEY);
    expect(bundleJson).not.toContain('AIza');

    const parsedBundle = parseAndValidateRulesBundle(bundleJson);
    expect(parsedBundle.categories).toEqual(['aiFilterRules']);

    const targetFilters = makeFiltersWithAi('RivneNew');
    targetFilters.aiFilterState = {
      ...targetFilters.aiFilterState!,
      ruleMap: { 'RivneNew/Assets/UI': 'exclude' },
      userOverrides: {},
    };

    const merged = applyRulesBundleToFilters(
      { settings: DEFAULT_GLOBAL_SETTINGS, localFilters: targetFilters },
      parsedBundle,
      'RivneNew',
      'merge',
    );
    expect(merged.localFilters.aiFilterState?.ruleMap).toEqual({
      'RivneNew/Assets/UI': 'exclude',
      'RivneNew/Assets/Base/Audio': 'exclude',
      'RivneNew/Assets/World/Terrain': 'review',
    });

    const replaced = applyRulesBundleToFilters(
      { settings: DEFAULT_GLOBAL_SETTINGS, localFilters: targetFilters },
      parsedBundle,
      'RivneNew',
      'replace',
    );
    expect(replaced.localFilters.aiFilterState?.ruleMap).toEqual({
      'RivneNew/Assets/Base/Audio': 'exclude',
      'RivneNew/Assets/World/Terrain': 'review',
    });

    // 5. Profile export/import round-trip & zero-secret check
    const profile: Profile = {
      id: 'prof-1',
      name: 'Rivne Hydrology',
      lastUsed: 1_700_000_000_000,
      directoryName: 'RivneOld',
      settings: DEFAULT_GLOBAL_SETTINGS,
      localFilters: filters,
    };
    const exportedProfilesJson = exportProfilesToJsonString([profile]);
    expect(exportedProfilesJson).not.toContain(SECRET_TEST_KEY);
    expect(exportedProfilesJson).not.toContain('AIza');

    const imported = parseImportedProfilesJson(exportedProfilesJson);
    expect(imported[0].localFilters.aiFilterState?.ruleMap).toEqual({
      'Assets/Base/Audio': 'exclude',
      'Assets/World/Terrain': 'review',
    });
  });

  it('prunes deleted AI paths, flags workspace drift, and auto-inherits excluded verdict for new files on resync', () => {
    const initialSession: AiFilterSession = {
      id: 'sess-resync',
      workspaceRootName: 'Proj',
      createdAt: 1000,
      updatedAt: 1000,
      taskBrief: {
        rawText: 'Work on Hydrology only',
        strictness: 'conservative',
        targetExcludeDisposition: 'exclude_from_selection',
      },
      modelId: 'gemini-3.8-flash',
      modelDisplayName: 'Gemini 3.8 Flash',
      keyLabelSnapshot: 'Free',
      snapshotMeta: {
        fingerprint: 'abc',
        metaMode: 'off',
        scopeMode: 'all_eligible',
        activeFileCount: 2,
        estimatedWireTokens: 200,
      },
      promptPreview: {
        systemInstruction: 'SYS',
        userPromptByteLength: 500,
        userPromptExcerpt: 'USER',
      },
      rawResponse: {
        rawJsonText: '{}',
        thoughtSummary: null,
        finishReason: 'STOP',
        usage: {
          promptTokenCount: 200,
          candidatesTokenCount: 50,
          thoughtsTokenCount: 0,
          totalTokenCount: 250,
        },
        latencyMs: 500,
        schemaFallbackUsed: false,
      },
      structuredResponse: {
        strategy_summary: 'Exclude Audio & Legacy',
        polarity: 'exclude_list',
        primary_targets: [
          { path: 'Audio', reason: 'Audio' },
          { path: 'Legacy', reason: 'Deleted later' },
        ],
        exceptions: [],
        review_candidates: [],
      },
      validationWarnings: [],
      groundingReport: {
        items: [
          {
            id: 'r1',
            bucket: 'primary',
            rawAiPath: 'Audio',
            normalizedPath: 'Audio',
            normalizationSteps: [],
            reason: 'Audio',
            status: 'exact',
            resolvedPaths: ['Proj/Audio'],
            candidates: [],
            userResolution: 'auto_accepted',
          },
          {
            id: 'r2',
            bucket: 'primary',
            rawAiPath: 'Legacy',
            normalizedPath: 'Legacy',
            normalizationSteps: [],
            reason: 'Deleted later',
            status: 'exact',
            resolvedPaths: ['Proj/Legacy'],
            candidates: [],
            userResolution: 'auto_accepted',
          },
        ],
        summary: {
          totalRules: 2,
          exactCount: 2,
          normalizedCount: 0,
          alreadyIgnoredCount: 0,
          highConfidenceFixCount: 0,
          fuzzySuggestionCount: 0,
          ambiguousCount: 0,
          ghostCount: 0,
          pendingUserActionCount: 0,
        },
        groundingDurationMs: 1,
      },
      compiledRuleSet: {
        defaultVerdict: 'keep',
        ruleMap: { 'Proj/Audio': 'exclude', 'Proj/Legacy': 'exclude' },
        ruleMetadataMap: {},
        diagnostics: {
          polarity: 'exclude_list',
          defaultVerdict: 'keep',
          totalInputRules: 2,
          canonicalRuleCount: 2,
          redundantRulesPruned: 0,
          samePathConflicts: [],
          extremeExclusionWarning: false,
          resolvedCounts: { keepFiles: 0, reviewFiles: 0, excludeFiles: 2 },
        },
      },
      dispositionPolicy: {
        onExclude: 'exclude_from_selection',
        onUnresolvedReview: 'keep_full',
      },
      userOverrides: { 'Proj/Legacy/Old.cs': 'keep' },
      isWorkspaceDrifted: false,
    };

    // Simulate resync: Proj/Legacy deleted, Proj/Audio/NewClip.cs added!
    const postResyncNodes = [
      {
        id: 'r',
        name: 'Proj',
        relativePath: 'Proj',
        isDirectory: true,
        sizeBytes: 0,
        handle: null,
        depth: 0,
        parentId: null,
        isSelected: true,
        isIgnored: false,
        isGloballyIgnored: false,
        isLocallyIgnored: false,
        isExpanded: true,
        outputMode: 'full' as const,
        outputModeSource: 'default' as const,
        outputModeAnchorPath: null,
        csharpCompressionLevel: 'none' as const,
        csharpCompressionSource: 'default' as const,
        csharpCompressionAnchorPath: null,
        ...DEFAULT_FILE_NODE_AI_FIELDS,
      },
      {
        id: 'd-audio',
        name: 'Audio',
        relativePath: 'Proj/Audio',
        isDirectory: true,
        sizeBytes: 0,
        handle: null,
        depth: 1,
        parentId: 'r',
        isSelected: true,
        isIgnored: false,
        isGloballyIgnored: false,
        isLocallyIgnored: false,
        isExpanded: true,
        outputMode: 'full' as const,
        outputModeSource: 'default' as const,
        outputModeAnchorPath: null,
        csharpCompressionLevel: 'none' as const,
        csharpCompressionSource: 'default' as const,
        csharpCompressionAnchorPath: null,
        ...DEFAULT_FILE_NODE_AI_FIELDS,
      },
      {
        id: 'f-new',
        name: 'NewClip.cs',
        relativePath: 'Proj/Audio/NewClip.cs',
        isDirectory: false,
        sizeBytes: 512,
        handle: null,
        depth: 2,
        parentId: 'd-audio',
        isSelected: true,
        isIgnored: false,
        isGloballyIgnored: false,
        isLocallyIgnored: false,
        isExpanded: false,
        outputMode: 'full' as const,
        outputModeSource: 'default' as const,
        outputModeAnchorPath: null,
        csharpCompressionLevel: 'none' as const,
        csharpCompressionSource: 'default' as const,
        csharpCompressionAnchorPath: null,
        ...DEFAULT_FILE_NODE_AI_FIELDS,
      },
    ];

    useFileStore.setState({
      nodes: postResyncNodes,
      isAiFilterActive: true,
      activeAiSession: initialSession,
      aiCompiledRuleSet: initialSession.compiledRuleSet,
      aiDispositionPolicy: initialSession.dispositionPolicy,
      aiUserOverrides: initialSession.userOverrides,
    });

    const existingPaths = new Set(postResyncNodes.map((n) => n.relativePath));
    useFileStore.getState().reconcileAiFilterOnResync(existingPaths, 1, 1);
    useFileStore.setState((s) => ({ nodes: computeNodes(s) }));

    const next = useFileStore.getState();
    // Deleted Proj/Legacy & its override pruned cleanly
    expect(next.aiUserOverrides).toEqual({});
    expect(next.aiCompiledRuleSet?.ruleMap).toEqual({ 'Proj/Audio': 'exclude' });
    expect(next.activeAiSession?.isWorkspaceDrifted).toBe(true);
    expect(next.activeAiSession?.driftSummary).toEqual({
      addedFiles: 1,
      deletedFiles: 1,
    });

    // Newly added file inside excluded folder automatically inherits AI exclusion!
    const newClip = next.nodes.find((n) => n.id === 'f-new')!;
    expect(newClip.aiVerdict).toBe('exclude');
    expect(newClip.aiVerdictSource).toBe('ai_inherited');
    expect(newClip.isAiExcluded).toBe(true);
  });
});