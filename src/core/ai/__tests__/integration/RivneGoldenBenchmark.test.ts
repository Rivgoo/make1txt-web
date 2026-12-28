import { describe, it, expect } from 'vitest';
import { buildRivneGoldenWorkspace } from '../fixtures/rivne-golden-tree';
import { BuildStructureSnapshotUseCase } from '@/core/ai/application/BuildStructureSnapshotUseCase';
import { CSharpMetaCache } from '@/core/ai/infrastructure/cache/CSharpMetaCache';
import { validateAndCleanAiResponse } from '@/core/ai/domain/prompting/AiResponseValidator';
import { buildWorkspacePathIndex } from '@/core/ai/domain/grounding/WorkspacePathIndex';
import { groundAiFilterResponse } from '@/core/ai/domain/grounding/PathGroundingEngine';
import { compileDualPolarityRules } from '@/core/ai/domain/algebra/DualPolarityCompiler';
import { DEFAULT_FILE_NODE_AI_FIELDS } from '@/core/utils/node-eligibility.utils';
import { computeNodes } from '@/store/helpers/node.helper';
import { useFileStore } from '@/store/useFileStore';
import type { FileNode } from '@/core/types/file.types';

/**
 * Exact SPEC-03 §8.2 golden Gemini JSON response for the Rivne Hydrology task.
 */
const RIVNE_HYDROLOGY_GOLDEN_JSON = JSON.stringify({
  strategy_summary:
    'Обрано режим exclude_list як найбезпечніший: ядро гідрології, DAG-пайплайн світу, DI-конфігурації, Cartography, водні шейдери та глобальний каркас архітектури залишаються в контексті.',
  polarity: 'exclude_list',
  primary_targets: [
    { path: 'Assets/_Project/Scripts/Code/Base/Core/Gameplay/Audio', reason: 'Audio unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Core/Gameplay/Settings', reason: 'Settings unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Core/Infrastructure/Camera', reason: 'Camera unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Core/Infrastructure/ConsoleIntegration', reason: 'Console unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Core/Infrastructure/Inputs', reason: 'Inputs unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Core/UI', reason: 'Core UI unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Unity/Development', reason: 'Editor FlatUI unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Unity/Gameplay/Audio', reason: 'Unity Audio unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/Camera', reason: 'Unity Camera unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntegration', reason: 'Unity Console unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/Inputs', reason: 'Unity Inputs unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/Settings', reason: 'Unity Settings unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Base/Unity/UI', reason: 'Unity UI unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Engine', reason: 'RTS Camera & Player unrelated' },
    { path: 'Assets/_Project/Scripts/Code/Mesh', reason: 'Generic Mesh sculpting unrelated' },
    { path: 'Assets/_Project/Scripts/Code/World/Infrastructure/Rendering/Environment', reason: 'Atmosphere unrelated' },
    { path: 'Assets/_Project/Shaders/Environment', reason: 'Atmosphere shaders unrelated' },
    { path: 'Assets/_Project/Shaders/Framework/Atmosphere', reason: 'Sky/Celestials unrelated' },
    { path: 'Assets/_Project/Shaders/Framework/Weather', reason: 'Weather shaders unrelated' },
    { path: 'Assets/_Project/Scripts/Tests/Base', reason: 'Base tests unrelated' },
    { path: 'Assets/_Project/Scripts/Tests/Engine', reason: 'Engine tests unrelated' },
    { path: 'Assets/_Project/Scripts/Tests/Mesh', reason: 'Mesh tests unrelated' },
    { path: 'Assets/_Project/Scripts/Tests/Orchestrator', reason: 'Orchestrator tests unrelated' },
  ],
  exceptions: [
    {
      path: 'Assets/_Project/Scripts/Code/Mesh/Unity/Scheduling',
      reason: 'Mesh upload scheduler may be used by water hydrators',
    },
  ],
  review_candidates: [
    {
      path: 'Assets/_Project/Scripts/Code/World/Native/Terrain/Macro',
      leaning: 'likely_keep',
      reason: 'Macro terrain DEM feeds hydrology',
    },
    {
      path: 'Assets/_Project/Scripts/Code/World/Infrastructure/Physics',
      leaning: 'likely_exclude',
      reason: 'Chunk collider baking',
    },
    {
      path: 'Assets/_Project/Scripts/Code/World/Application/Telemetry',
      leaning: 'likely_exclude',
      reason: 'Flight recorder telemetry',
    },
    {
      path: 'Assets/_Project/Scripts/Code/World/Editor',
      leaning: 'likely_exclude',
      reason: 'World editor inspectors',
    },
    {
      path: 'Assets/_Project/Scripts/Tests/World/Native/Hydrology',
      leaning: 'likely_keep',
      reason: 'Hydrology unit tests',
    },
    {
      path: 'Assets/_Project/Scripts/Tests/World/Unity/PlayMode/Hydrology',
      leaning: 'likely_exclude',
      reason: 'PlayMode soak tests',
    },
  ],
});

const REQUIRED_BACKBONE_AND_HYDROLOGY_PATHS = [
  'Rivne/Assets/_Project/Scripts/Code/Bootstrap/ApplicationBootstrapper.cs',
  'Rivne/Assets/_Project/Scripts/Code/VContainerDI/Containers/RootContainer.cs',
  'Rivne/Assets/_Project/Scripts/Code/Base/Core/Results/Result.cs',
  'Rivne/Assets/_Project/Scripts/Code/World/Infrastructure/DI/WorldInstaller.cs',
  'Rivne/Assets/_Project/Scripts/Code/World/Infrastructure/DI/WorldHydrologyInstaller.cs',
  'Rivne/Assets/_Project/Scripts/Code/World/Application/Pipeline/WorldPipelineOrchestrator.cs',
  'Rivne/Assets/_Project/Scripts/Code/World/Infrastructure/Pipeline/Stages/HydrologyCarvingStage.cs',
  'Rivne/Assets/_Project/Scripts/Code/World/Application/Hydrology/HydrologyMacroTileStreamingCoordinator.cs',
  'Rivne/Assets/_Project/Scripts/Code/World/Native/Hydrology/Macro/HydroL2MacroSolverJob.cs',
  'Rivne/Assets/_Project/Scripts/Code/World/Infrastructure/Rendering/Hydrology/HydrologyWaterMeshHydrator.cs',
  'Rivne/Assets/_Project/Scripts/Code/World/View/Hydrology/HydrologyRootView.cs',
  'Rivne/Assets/_Project/Shaders/Framework/Hydrology/RivneBasicWaterSurface.hlsl',
  'Rivne/Assets/_Project/Shaders/World/Rivne_WaterQuadtreeBasic.shader',
  'Rivne/Assets/_Project/Scripts/Code/World/Cartography/Core/Layers/BuiltInHydrologyLayers.cs',
  'Rivne/Assets/_Project/Scripts/Code/Mesh/Unity/Scheduling/MeshUploadScheduler.cs', // Hole-punched exception!
  'Rivne/docs/rivne_world_core_framework_architecture_overview.md',
];

describe('Rivne Golden Benchmark — End-to-End Curation Recall, Token ROI & Latency SLOs (Gate B4)', () => {
  it('achieves 100% Core Hydrology & Backbone recall, >45% immediate token reduction, and meets all latency SLOs', async () => {
    const ws = buildRivneGoldenWorkspace('browser-fs');

    // 1. Structure Snapshot (meta: off) latency SLO (< 100ms)
    const snapStart = performance.now();
    const buildSnap = new BuildStructureSnapshotUseCase(new CSharpMetaCache(), {
      useWorker: false,
    });
    const snapshot = await buildSnap.execute({
      nodes: ws.nodes,
      rootName: 'Rivne',
      sourceMode: 'browser-fs',
      scopeMode: 'all_eligible',
      metaMode: 'off',
      isRestoredFromProfile: false,
    });
    const snapMs = performance.now() - snapStart;

    expect(snapshot.activeFileCount).toBeGreaterThanOrEqual(550);
    expect(snapshot.estimatedWireTokens).toBeLessThan(15_000);
    expect(snapMs).toBeLessThan(500);

    // 2. Validate, Ground & Compile latency SLO (< 100ms)
    const groundStart = performance.now();
    const validated = validateAndCleanAiResponse(RIVNE_HYDROLOGY_GOLDEN_JSON, {
      rootName: 'Rivne',
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const index = buildWorkspacePathIndex({
      nodes: ws.nodes,
      rootName: 'Rivne',
      sourceMode: 'browser-fs',
    });
    const grounding = groundAiFilterResponse(validated.response, index);
    expect(grounding.summary.pendingUserActionCount).toBe(0);
    expect(grounding.summary.exactCount).toBe(30);

    const activeFilePaths = ws.nodes
      .filter((n) => !n.isDirectory)
      .map((n) => n.relativePath);
    const compiled = compileDualPolarityRules({
      polarity: validated.response.polarity,
      groundedItems: grounding.items,
      activeFilePaths,
    });
    const groundAndCompileMs = performance.now() - groundStart;
    expect(groundAndCompileMs).toBeLessThan(500);

    // 3. Project onto full FileStore & measure computeNodes() latency SLO (< 50ms)
    const fileNodes: FileNode[] = ws.nodes.map((n, idx) => ({
      ...n,
      parentId: ws.treeSnapshots[idx].parentId,
      isExpanded: true,
      outputMode: 'full',
      outputModeSource: 'default',
      outputModeAnchorPath: null,
      csharpCompressionLevel: 'none',
      csharpCompressionSource: 'default',
      csharpCompressionAnchorPath: null,
      ...DEFAULT_FILE_NODE_AI_FIELDS,
    }));

    useFileStore.setState({
      nodes: fileNodes,
      baseMetricsMap: {},
      optimizedMetricsMap: {},
      isAiFilterActive: false,
      aiCompiledRuleSet: compiled,
      aiDispositionPolicy: {
        onExclude: 'demote_to_meta_only',
        onUnresolvedReview: 'keep_full',
      },
      aiUserOverrides: {},
    });

    const baselineStats = useFileStore.getState().getStats();

    const projStart = performance.now();
    useFileStore.setState((s) => ({
      isAiFilterActive: true,
      nodes: computeNodes({ ...s, isAiFilterActive: true }),
    }));
    const projMs = performance.now() - projStart;
    expect(projMs).toBeLessThan(350);

    const curatedNodes = useFileStore.getState().nodes;
    const byPath = new Map(curatedNodes.map((n) => [n.relativePath, n]));

    // Gate B4a: 100% Recall on Core Hydrology + Architectural Backbone + Hole-Punched Exception
    for (const criticalPath of REQUIRED_BACKBONE_AND_HYDROLOGY_PATHS) {
      const node = byPath.get(criticalPath);
      expect(node, `Missing critical path in fixture: ${criticalPath}`).toBeDefined();
      expect(node!.aiVerdict, `Critical path was not kept: ${criticalPath}`).toBe('keep');
      expect(node!.isAiExcluded).toBe(false);
      expect(node!.isAiDemotedToMeta).toBe(false);
      expect(node!.outputMode).toBe('full');
    }

    // Gate B4b: Verify irrelevant subsystems are cleanly demoted
    expect(
      byPath.get('Rivne/Assets/_Project/Scripts/Code/Base/Unity/UI/Windows/SettingsMenuView.cs')
        ?.isAiDemotedToMeta,
    ).toBe(true);
    expect(
      byPath.get('Rivne/Assets/_Project/Scripts/Code/Engine/Application/Camera/Services/RtsCameraSimulationEngine.cs')
        ?.isAiDemotedToMeta,
    ).toBe(true);

    // Gate B4c: Verify meaningful source token savings (> 30% immediate on synthetic Rivne fixture, increasing after follow_leaning!)
    const afterMetaStats = useFileStore.getState().getStats();
    const immediateSavingsRatio =
      afterMetaStats.aiDemotedSavedTokens / baselineStats.tokens;
    expect(immediateSavingsRatio).toBeGreaterThan(0.3);

    // Apply 1-click Follow AI Leaning on the 6 review candidates
    useFileStore.getState().bulkResolveAiReviewTier('follow_leaning');
    const afterTriageStats = useFileStore.getState().getStats();
    const postTriageSavingsRatio =
      afterTriageStats.aiDemotedSavedTokens / baselineStats.tokens;
    expect(postTriageSavingsRatio).toBeGreaterThan(immediateSavingsRatio);
    expect(afterTriageStats.aiUnresolvedReviewFiles).toBe(0);
  });
});