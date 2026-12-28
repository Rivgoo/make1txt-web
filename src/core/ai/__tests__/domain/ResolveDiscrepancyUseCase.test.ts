import { describe, it, expect } from 'vitest';
import { ResolveDiscrepancyUseCase } from '@/core/ai/application/ResolveDiscrepancyUseCase';
import { buildWorkspacePathIndex } from '@/core/ai/domain/grounding/WorkspacePathIndex';
import { groundAiFilterResponse } from '@/core/ai/domain/grounding/PathGroundingEngine';
import { buildRivneGoldenWorkspace } from '../fixtures/rivne-golden-tree';

describe('ResolveDiscrepancyUseCase — 1-to-Many Disambiguation, Batch High-Conf & Revert', () => {
  it('supports 1-to-many ambiguity selection, selective acceptAllHighConfidenceFixes, manual remap, dismiss & revert', () => {
    const ws = buildRivneGoldenWorkspace('browser-fs');
    const index = buildWorkspacePathIndex({
      nodes: ws.nodes,
      rootName: 'Rivne',
      sourceMode: 'browser-fs',
    });
    const allLivePaths = new Set(ws.nodes.map((n) => n.relativePath));
    const activeFilePaths = ws.nodes
      .filter((n) => !n.isDirectory)
      .map((n) => n.relativePath);

    const initialReport = groundAiFilterResponse(
      {
        strategy_summary: 'Test discrepancy workflow',
        polarity: 'exclude_list',
        primary_targets: [
          // High confidence typo fix
          {
            path: 'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntergation',
            reason: 'Typo fix',
          },
          // Ambiguous bare name (matches 4 Audio dirs!)
          {
            path: 'Audio',
            reason: 'Ambiguous audio',
          },
          // Ghost path
          {
            path: 'Assets/_Project/Scripts/Code/World/Hydrology/WaterPhysicsManager.cs',
            reason: 'Ghost',
          },
        ],
        exceptions: [],
        review_candidates: [],
      },
      index,
    );

    expect(initialReport.summary.highConfidenceFixCount).toBe(1);
    expect(initialReport.summary.ambiguousCount).toBe(1);
    expect(initialReport.summary.ghostCount).toBe(1);
    expect(initialReport.summary.pendingUserActionCount).toBe(3);

    const useCase = new ResolveDiscrepancyUseCase();

    // 1. Batch approve ONLY high-confidence fixes -> ambiguous & ghost remain pending!
    const step1 = useCase.acceptAllHighConfidenceFixes({
      polarity: 'exclude_list',
      groundingReport: initialReport,
      activeFilePaths,
      liveWorkspacePaths: allLivePaths,
    });
    expect(step1.changedCount).toBe(1);
    expect(step1.groundingReport.summary.pendingUserActionCount).toBe(2);
    expect(
      step1.compiledRuleSet.ruleMap[
        'Rivne/Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntegration'
      ],
    ).toBe('exclude');

    // 2. 1-to-many disambiguation on "Audio": select 2 of the matching directories (+ 1 stale deleted path filtered out by G8!)
    const audioItem = step1.groundingReport.items.find(
      (i) => i.rawAiPath === 'Audio',
    )!;
    const chosenAudio = [
      audioItem.candidates[0].nodeRelativePath,
      audioItem.candidates[1].nodeRelativePath,
      'Rivne/Deleted/Stale/Folder', // Should be filtered out by liveWorkspacePaths (G8)
    ];

    const step2 = useCase.acceptSuggestion(
      {
        polarity: 'exclude_list',
        groundingReport: step1.groundingReport,
        activeFilePaths,
        liveWorkspacePaths: allLivePaths,
      },
      audioItem.id,
      chosenAudio,
    );
    expect(step2.changedCount).toBe(1);
    expect(step2.groundingReport.summary.pendingUserActionCount).toBe(1);
    expect(
      step2.compiledRuleSet.ruleMap[audioItem.candidates[0].nodeRelativePath],
    ).toBe('exclude');
    expect(
      step2.compiledRuleSet.ruleMap[audioItem.candidates[1].nodeRelativePath],
    ).toBe('exclude');
    expect(
      step2.compiledRuleSet.ruleMap['Rivne/Deleted/Stale/Folder'],
    ).toBeUndefined();

    // 3. Manual remap of ghost item -> then revert back to pending -> then dismiss
    const ghostItem = step2.groundingReport.items.find(
      (i) => i.status === 'unresolved_ghost',
    )!;
    const manualTarget =
      'Rivne/Assets/_Project/Scripts/Code/World/Infrastructure/Physics';

    const step3 = useCase.remapManualPaths(
      {
        polarity: 'exclude_list',
        groundingReport: step2.groundingReport,
        activeFilePaths,
        liveWorkspacePaths: allLivePaths,
      },
      ghostItem.id,
      [manualTarget],
    );
    expect(step3.groundingReport.summary.pendingUserActionCount).toBe(0);
    expect(step3.compiledRuleSet.ruleMap[manualTarget]).toBe('exclude');

    const step4 = useCase.revertResolution(
      {
        polarity: 'exclude_list',
        groundingReport: step3.groundingReport,
        activeFilePaths,
        liveWorkspacePaths: allLivePaths,
      },
      ghostItem.id,
    );
    expect(step4.groundingReport.summary.pendingUserActionCount).toBe(1);
    expect(step4.compiledRuleSet.ruleMap[manualTarget]).toBeUndefined();

    const step5 = useCase.dismissItem(
      {
        polarity: 'exclude_list',
        groundingReport: step4.groundingReport,
        activeFilePaths,
        liveWorkspacePaths: allLivePaths,
      },
      ghostItem.id,
    );
    expect(step5.groundingReport.summary.pendingUserActionCount).toBe(0);
    expect(
      step5.groundingReport.items.find((i) => i.id === ghostItem.id)
        ?.userResolution,
    ).toBe('dismissed');
  });
});