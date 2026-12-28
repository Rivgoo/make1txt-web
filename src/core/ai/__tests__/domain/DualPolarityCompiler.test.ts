import { describe, it, expect } from 'vitest';
import {
  compileDualPolarityRules,
  resolveCompiledVerdictForPath,
} from '@/core/ai/domain/algebra/DualPolarityCompiler';
import type { GroundedRuleItem } from '@/core/ai/domain/models/grounding.types';

function makeGrounded(
  id: string,
  bucket: GroundedRuleItem['bucket'],
  resolvedPaths: string[],
  opts: Partial<GroundedRuleItem> = {},
): GroundedRuleItem {
  return {
    id,
    bucket,
    rawAiPath: resolvedPaths[0] ?? '',
    normalizedPath: resolvedPaths[0] ?? '',
    normalizationSteps: [],
    reason: opts.reason ?? `Reason ${id}`,
    leaning: opts.leaning,
    status: opts.status ?? 'exact',
    resolvedPaths,
    candidates: [],
    userResolution: opts.userResolution ?? 'auto_accepted',
  };
}

describe('DualPolarityCompiler — Polarity Equivalence, Hole-Punching & Recall-First Laws', () => {
  it('satisfies the Polarity Equivalence Theorem (Invariant I2) across exclude_list vs include_list', () => {
    // Synthetic Rivne-shaped tree leaves
    const allFiles = [
      'Rivne/Bootstrap/AppBoot.cs',
      'Rivne/World/Hydrology/Solver.cs',
      'Rivne/World/Hydrology/Router.cs',
      'Rivne/World/Rendering/Hydrology/WaterMesh.cs',
      'Rivne/World/Rendering/Environment/Sky.cs',
      'Rivne/World/Rendering/WorldShaderGlobals.cs',
      'Rivne/World/Terrain/Macro/FastScape.cs',
      'Rivne/Base/Audio/AudioService.cs',
      'Rivne/Base/UI/MainMenu.cs',
    ];

    // Target Partition:
    //   KEEP:    AppBoot, Hydrology/*, Rendering/Hydrology/*
    //   REVIEW:  Rendering/WorldShaderGlobals.cs, Terrain/Macro/*
    //   EXCLUDE: Rendering/Environment/*, Base/Audio/*, Base/UI/*

    // Encoding 1: exclude_list (default keep)
    const excludeCompiled = compileDualPolarityRules({
      polarity: 'exclude_list',
      activeFilePaths: allFiles,
      groundedItems: [
        makeGrounded('e1', 'primary', ['Rivne/Base']),
        makeGrounded('e2', 'primary', ['Rivne/World/Rendering']),
        makeGrounded('x1', 'exception', ['Rivne/World/Rendering/Hydrology']),
        makeGrounded('r1', 'review', ['Rivne/World/Rendering/WorldShaderGlobals.cs'], {
          leaning: 'likely_keep',
        }),
        makeGrounded('r2', 'review', ['Rivne/World/Terrain/Macro'], {
          leaning: 'likely_keep',
        }),
      ],
    });

    // Encoding 2: include_list (default exclude)
    const includeCompiled = compileDualPolarityRules({
      polarity: 'include_list',
      activeFilePaths: allFiles,
      groundedItems: [
        makeGrounded('i1', 'primary', ['Rivne/Bootstrap']),
        makeGrounded('i2', 'primary', ['Rivne/World/Hydrology']),
        makeGrounded('i3', 'primary', ['Rivne/World/Rendering/Hydrology']),
        makeGrounded('r1', 'review', ['Rivne/World/Rendering/WorldShaderGlobals.cs'], {
          leaning: 'likely_keep',
        }),
        makeGrounded('r2', 'review', ['Rivne/World/Terrain/Macro'], {
          leaning: 'likely_keep',
        }),
      ],
    });

    // Assert BIT-IDENTICAL verdict on every single file leaf!
    for (const file of allFiles) {
      const vExcl = resolveCompiledVerdictForPath(
        file,
        excludeCompiled.ruleMap,
        excludeCompiled.defaultVerdict,
      );
      const vIncl = resolveCompiledVerdictForPath(
        file,
        includeCompiled.ruleMap,
        includeCompiled.defaultVerdict,
      );
      expect(vExcl).toBe(vIncl);
    }

    expect(excludeCompiled.diagnostics.resolvedCounts).toEqual({
      keepFiles: 4,
      reviewFiles: 2,
      excludeFiles: 3,
    });
    expect(includeCompiled.diagnostics.resolvedCounts).toEqual(
      excludeCompiled.diagnostics.resolvedCounts,
    );
  });

  it('enforces Law 1 Recall-First tie-breaking (keep > review > exclude) regardless of rule ordering (Invariant I3)', () => {
    const pathA = 'Rivne/World/Pipeline';
    const pathB = 'Rivne/World/Rendering/Hydrology';

    const compiledForward = compileDualPolarityRules({
      polarity: 'exclude_list',
      groundedItems: [
        makeGrounded('1', 'primary', [pathA]), // exclude
        makeGrounded('2', 'review', [pathA], { leaning: 'likely_exclude' }), // review -> WINS over exclude
        makeGrounded('3', 'primary', [pathB]), // exclude
        makeGrounded('4', 'review', [pathB]), // review
        makeGrounded('5', 'exception', [pathB]), // keep -> WINS over both (and gets pruned vs default keep!)
      ],
    });

    const compiledReverse = compileDualPolarityRules({
      polarity: 'exclude_list',
      groundedItems: [
        makeGrounded('5', 'exception', [pathB]),
        makeGrounded('4', 'review', [pathB]),
        makeGrounded('3', 'primary', [pathB]),
        makeGrounded('2', 'review', [pathA], { leaning: 'likely_exclude' }),
        makeGrounded('1', 'primary', [pathA]),
      ],
    });

    expect(
      resolveCompiledVerdictForPath(
        pathA,
        compiledForward.ruleMap,
        compiledForward.defaultVerdict,
      ),
    ).toBe('review');
    expect(
      resolveCompiledVerdictForPath(
        pathB,
        compiledForward.ruleMap,
        compiledForward.defaultVerdict,
      ),
    ).toBe('keep');

    // Order-independence proof
    expect(compiledForward.ruleMap).toEqual(compiledReverse.ruleMap);
    expect(compiledForward.diagnostics.samePathConflicts).toHaveLength(2);
    expect(compiledForward.diagnostics.samePathConflicts[0]).toEqual({
      path: pathA,
      conflictingVerdicts: ['review', 'exclude'],
      resolvedVerdict: 'review',
    });
    expect(compiledForward.diagnostics.samePathConflicts[1]).toEqual({
      path: pathB,
      conflictingVerdicts: ['keep', 'review', 'exclude'],
      resolvedVerdict: 'keep',
    });
  });

  it('enforces Law 3 canonical minimality, ignores pending/dismissed items, and triggers extremeExclusionWarning', () => {
    const manyFiles = Array.from({ length: 100 }, (_, i) => `Rivne/Mod/File${i}.cs`);

    const compiled = compileDualPolarityRules({
      polarity: 'exclude_list',
      activeFilePaths: manyFiles,
      groundedItems: [
        makeGrounded('p1', 'primary', ['Rivne/Mod']), // excludes all 100
        makeGrounded('p2', 'primary', ['Rivne/Mod/File0.cs']), // redundant child exclude -> pruned!
        makeGrounded('x1', 'exception', ['Rivne/Unrelated']), // redundant keep outside excluded parent -> pruned!
        makeGrounded('pending-1', 'exception', ['Rivne/Mod/File1.cs'], {
          status: 'fuzzy_suggestion',
          userResolution: 'pending', // MUST NOT apply until user approves!
        }),
        makeGrounded('dismissed-1', 'exception', ['Rivne/Mod/File2.cs'], {
          userResolution: 'dismissed',
        }),
      ],
    });

    expect(compiled.ruleMap).toEqual({ 'Rivne/Mod': 'exclude' });
    expect(compiled.diagnostics.redundantRulesPruned).toBe(2);
    expect(compiled.diagnostics.resolvedCounts).toEqual({
      keepFiles: 0,
      reviewFiles: 0,
      excludeFiles: 100,
    });
    expect(compiled.diagnostics.extremeExclusionWarning).toBe(true);
  });
});