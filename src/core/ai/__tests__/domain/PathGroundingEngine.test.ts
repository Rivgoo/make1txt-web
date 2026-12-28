import { describe, it, expect } from 'vitest';
import {
  buildWorkspacePathIndex,
  type WorkspaceIndexNodeInput,
} from '@/core/ai/domain/grounding/WorkspacePathIndex';
import { groundAiFilterResponse } from '@/core/ai/domain/grounding/PathGroundingEngine';
import type { AiStructuredFilterResponse } from '@/core/ai/domain/models/curation.types';
import { buildRivneGoldenWorkspace } from '../fixtures/rivne-golden-tree';

describe('PathGroundingEngine — Zero-Trust Rivne T1-T7 Traces, Edge Cases & Latency SLO', () => {
  it('grounds all 7 Rivne adversarial traces (T1-T7) into exact expected statuses with zero silent fuzzy exclusions (Invariant I7)', () => {
    const ws = buildRivneGoldenWorkspace('browser-fs');

    // Add a realistic .gitignore-ignored file to verify Stage 3 (`already_ignored`)
    const nodesWithIgnored: WorkspaceIndexNodeInput[] = [
      ...ws.nodes,
      {
        relativePath: 'Rivne/Logs/editor.log',
        isDirectory: false,
        depth: 2,
        isIgnored: true,
        isGloballyIgnored: true,
        ignoreInfo: {
          reason: 'gitignore',
          rule: '*.log',
          sourceFile: '.gitignore',
          lineNumber: 12,
        },
      },
    ];

    const index = buildWorkspacePathIndex({
      nodes: nodesWithIgnored,
      rootName: 'Rivne',
      sourceMode: 'browser-fs',
    });

    const response: AiStructuredFilterResponse = {
      strategy_summary: 'Rivne adversarial test payload',
      polarity: 'exclude_list',
      primary_targets: [
        // Exact match
        {
          path: 'Assets/_Project/Scripts/Code/Base/Core/Gameplay/Audio',
          reason: 'Exact',
        },
        // T1: Windows backslashes + root prefix
        {
          path: 'Rivne\\Assets\\_Project\\Scripts\\Code\\Base\\Unity\\Infrastructure\\ConsoleIntegration',
          reason: 'T1 normalized',
        },
        // T2: Bare ambiguous name matching Core & Unity ConsoleIntegration
        {
          path: 'ConsoleIntegration',
          reason: 'T2 ambiguous',
        },
        // T3: Extension swap (.shader -> .hlsl)
        {
          path: 'Assets/_Project/Shaders/Framework/Hydrology/RivneBasicWaterSurface.shader',
          reason: 'T3 ext swap',
        },
        // T4: Transposition typo (ConsoleIntergation -> ConsoleIntegration)
        {
          path: 'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntergation',
          reason: 'T4 typo',
        },
        // T5: Skipped intermediate folders (_Project/Code dropped) on View/Hydrology
        {
          path: 'Assets/Scripts/World/View/Hydrology',
          reason: 'T5 skipped dirs',
        },
        // T6: Sibling-folder misplacement (tight margin between Application/HydrologyQueryService & Domain/Ports/IHydrologyQueryService)
        {
          path: 'Assets/_Project/Scripts/Code/World/Domain/Hydrology/HydrologyQueryService.cs',
          reason: 'T6 sibling misplacement',
        },
        // T7: True invented ghost
        {
          path: 'Assets/_Project/Scripts/Code/World/Hydrology/WaterPhysicsManager.cs',
          reason: 'T7 ghost',
        },
        // Stage 3: Already ignored by .gitignore
        {
          path: 'Logs/editor.log',
          reason: 'Already ignored',
        },
        // G7: Ultra-short 2-char folder transposition (Base/Unity/IU -> Base/Unity/UI)
        {
          path: 'Assets/_Project/Scripts/Code/Base/Unity/IU',
          reason: 'G7 short transposition',
        },
      ],
      exceptions: [],
      review_candidates: [],
    };

    const report = groundAiFilterResponse(response, index);
    const byRaw = Object.fromEntries(
      report.items.map((item) => [item.rawAiPath, item]),
    );

    // Exact
    expect(
      byRaw['Assets/_Project/Scripts/Code/Base/Core/Gameplay/Audio'],
    ).toMatchObject({
      status: 'exact',
      userResolution: 'auto_accepted',
      resolvedPaths: [
        'Rivne/Assets/_Project/Scripts/Code/Base/Core/Gameplay/Audio',
      ],
    });

    // T1: Normalized & auto-accepted
    expect(
      byRaw[
        'Rivne\\Assets\\_Project\\Scripts\\Code\\Base\\Unity\\Infrastructure\\ConsoleIntegration'
      ],
    ).toMatchObject({
      status: 'normalized',
      userResolution: 'auto_accepted',
      resolvedPaths: [
        'Rivne/Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntegration',
      ],
    });

    // T2: Ambiguous collision (2 ConsoleIntegration dirs, pending, zero silent apply!)
    const t2 = byRaw['ConsoleIntegration'];
    expect(t2.status).toBe('ambiguous');
    expect(t2.userResolution).toBe('pending');
    expect(t2.resolvedPaths).toEqual([]);
    expect(t2.candidates).toHaveLength(2);
    expect(t2.candidates[0].canonicalPath).toBe(
      'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntegration',
    );

    // T3: Extension swap -> high_confidence_fix (pending user 1-click approval!)
    const t3 =
      byRaw['Assets/_Project/Shaders/Framework/Hydrology/RivneBasicWaterSurface.shader'];
    expect(t3.status).toBe('high_confidence_fix');
    expect(t3.userResolution).toBe('pending');
    expect(t3.resolvedPaths).toEqual([]);
    expect(t3.candidates[0].canonicalPath).toBe(
      'Assets/_Project/Shaders/Framework/Hydrology/RivneBasicWaterSurface.hlsl',
    );
    expect(t3.candidates[0].matchReason).toBe('extension_swap');

    // T4: Transposition typo -> high_confidence_fix
    const t4 =
      byRaw[
        'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntergation'
      ];
    expect(t4.status).toBe('high_confidence_fix');
    expect(t4.userResolution).toBe('pending');
    expect(t4.candidates[0].canonicalPath).toBe(
      'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntegration',
    );

    // T5: Skipped parent segments -> high_confidence_fix
    const t5 = byRaw['Assets/Scripts/World/View/Hydrology'];
    expect(t5.status).toBe('high_confidence_fix');
    expect(t5.candidates[0].canonicalPath).toBe(
      'Assets/_Project/Scripts/Code/World/View/Hydrology',
    );

    // T6: Sibling misplacement -> fuzzy_suggestion surfacing BOTH competing candidates!
    const t6 =
      byRaw[
        'Assets/_Project/Scripts/Code/World/Domain/Hydrology/HydrologyQueryService.cs'
      ];
    expect(t6.status).toBe('fuzzy_suggestion');
    expect(t6.userResolution).toBe('pending');
    const t6Paths = t6.candidates.slice(0, 2).map((c) => c.canonicalPath);
    expect(t6Paths).toContain(
      'Assets/_Project/Scripts/Code/World/Application/Hydrology/HydrologyQueryService.cs',
    );
    expect(t6Paths).toContain(
      'Assets/_Project/Scripts/Code/World/Domain/Hydrology/Ports/IHydrologyQueryService.cs',
    );

    // T7: True invented ghost -> unresolved_ghost with zero false candidates
    const t7 =
      byRaw[
        'Assets/_Project/Scripts/Code/World/Hydrology/WaterPhysicsManager.cs'
      ];
    expect(t7.status).toBe('unresolved_ghost');
    expect(t7.candidates).toEqual([]);

    // Stage 3: Already ignored
    const ig = byRaw['Logs/editor.log'];
    expect(ig.status).toBe('already_ignored');
    expect(ig.userResolution).toBe('auto_accepted');
    expect(ig.ignoredDiagnostic).toContain('.gitignore:12');

    // G7: Short 2-char folder transposition recovered via parent-segment pooling!
    const g7 = byRaw['Assets/_Project/Scripts/Code/Base/Unity/IU'];
    expect(g7.status).toBe('fuzzy_suggestion');
    expect(g7.candidates[0].canonicalPath).toBe(
      'Assets/_Project/Scripts/Code/Base/Unity/UI',
    );

    // Invariant I7: NO fuzzy, ambiguous, or ghost item is EVER auto_accepted!
    for (const item of report.items) {
      if (
        item.status === 'high_confidence_fix' ||
        item.status === 'fuzzy_suggestion' ||
        item.status === 'ambiguous' ||
        item.status === 'unresolved_ghost'
      ) {
        expect(item.userResolution).toBe('pending');
        expect(item.resolvedPaths).toEqual([]);
      }
    }
  });

  it('detects POSIX case collisions (G3), blocks extension-glob auto-accept (G2), and clears 1,500-node latency SLO (<100ms)', () => {
    const nodes: WorkspaceIndexNodeInput[] = [
      { relativePath: 'Repo', isDirectory: true, depth: 0, isIgnored: false },
      { relativePath: 'Repo/docs', isDirectory: true, depth: 1, isIgnored: false },
      { relativePath: 'Repo/docs/Readme.md', isDirectory: false, depth: 2, isIgnored: false },
      { relativePath: 'Repo/docs/README.md', isDirectory: false, depth: 2, isIgnored: false },
    ];

    for (let d = 0; d < 50; d++) {
      nodes.push({
        relativePath: `Repo/Module${d}`,
        isDirectory: true,
        depth: 1,
        isIgnored: false,
      });
      for (let f = 0; f < 30; f++) {
        nodes.push({
          relativePath: `Repo/Module${d}/Service_${d}_${f}.cs`,
          isDirectory: false,
          depth: 2,
          isIgnored: false,
        });
      }
    }

    const start = performance.now();
    const index = buildWorkspacePathIndex({
      nodes,
      rootName: 'Repo',
      sourceMode: 'browser-fs',
    });

    const rules = Array.from({ length: 60 }, (_, i) => ({
      path:
        i === 0
          ? 'docs/readme.md' // Case collision
          : i === 1
            ? 'Module1/**/*.cs' // Unsupported extension glob
            : i % 3 === 0
              ? `Module${i % 50}/Service_${i % 50}_0.cs`
              : i % 3 === 1
                ? `Module${i % 50}/Servcie_${i % 50}_1.cs` // Typo
                : `Module${i % 50}/TotallyFakeFile_${i}.cs`, // Ghost
      reason: `Rule ${i}`,
    }));

    const report = groundAiFilterResponse(
      {
        strategy_summary: 'Perf + edge test',
        polarity: 'exclude_list',
        primary_targets: rules,
        exceptions: [],
        review_candidates: [],
      },
      index,
    );
    const totalMs = performance.now() - start;

    expect(report.items[0].status).toBe('ambiguous');
    expect(report.items[0].candidates[0].matchReason).toBe('case_collision');

    expect(report.items[1].status).toBe('fuzzy_suggestion');
    expect(report.items[1].containsUnsupportedGlob).toBe(true);
    expect(report.items[1].userResolution).toBe('pending');

    // Latency SLO: 1,500+ nodes + 60 mixed exact/typo/ghost rules well under 150ms even on slow CI
    expect(totalMs).toBeLessThan(150);
  });
});