import { describe, it, expect } from 'vitest';
import {
  bulkResolveReviewTier,
  clearAiUserOverride,
  isSubtreeUniformlyAtAiVerdict,
  resolveEffectiveAiVerdict,
  setAiUserOverride,
} from '@/core/ai/domain/algebra/AiOverrideAlgebra';
import type { CompiledAiRuleSet } from '@/core/ai/domain/models/curation.types';

function makeRuleSet(): CompiledAiRuleSet {
  return {
    defaultVerdict: 'keep',
    ruleMap: {
      'Rivne/World/Rendering': 'exclude',
      'Rivne/World/Rendering/Hydrology': 'keep',
      'Rivne/World/Terrain/Macro': 'review',
      'Rivne/World/Physics': 'review',
      'Rivne/Base/Audio': 'exclude',
    },
    ruleMetadataMap: {
      'Rivne/World/Terrain/Macro': {
        verdict: 'review',
        reason: 'Feeds DEM',
        leaning: 'likely_keep',
        sourceRuleId: 'r1',
      },
      'Rivne/World/Physics': {
        verdict: 'review',
        reason: 'Colliders',
        leaning: 'likely_exclude',
        sourceRuleId: 'r2',
      },
    },
    diagnostics: {
      polarity: 'exclude_list',
      defaultVerdict: 'keep',
      totalInputRules: 5,
      canonicalRuleCount: 5,
      redundantRulesPruned: 0,
      samePathConflicts: [],
      extremeExclusionWarning: false,
      resolvedCounts: { keepFiles: 10, reviewFiles: 4, excludeFiles: 20 },
    },
  };
}

describe('AiOverrideAlgebra — Context-Aware Overrides & Bulk Review Triage', () => {
  it('retains Force Keep on Rendering even though defaultVerdict is keep (SPEC-05 §4.1 counterexample)', () => {
    const ruleSet = makeRuleSet();

    // Subtree `Rivne/World/Rendering` is NOT uniformly keep (it is exclude!)
    expect(
      isSubtreeUniformlyAtAiVerdict('Rivne/World/Rendering', 'keep', ruleSet),
    ).toBe(false);

    // User clicks Force Keep on `Rivne/World/Rendering` -> MUST store override!
    const overrides1 = setAiUserOverride(
      {},
      'Rivne/World/Rendering',
      'keep',
      ruleSet,
    );
    expect(overrides1).toEqual({ 'Rivne/World/Rendering': 'keep' });

    // Entire Rendering subtree (including Environment child!) now resolves to 'keep'
    expect(
      resolveEffectiveAiVerdict(
        'Rivne/World/Rendering/Environment/Sky.cs',
        overrides1,
        ruleSet,
      ),
    ).toBe('keep');

    // Setting Force Keep on an already uniformly kept folder (`Rivne/Bootstrap`) IS pruned
    const overrides2 = setAiUserOverride(
      overrides1,
      'Rivne/Bootstrap',
      'keep',
      ruleSet,
    );
    expect(overrides2).toEqual({ 'Rivne/World/Rendering': 'keep' });

    // Setting Force Keep on parent `Rivne/World` (which contains nested excluded `Rendering`) MUST be retained!
    const overrides3 = setAiUserOverride({}, 'Rivne/World', 'keep', ruleSet);
    expect(overrides3).toEqual({ 'Rivne/World': 'keep' });
    expect(
      resolveEffectiveAiVerdict(
        'Rivne/World/Rendering/Environment/Sky.cs',
        overrides3,
        ruleSet,
      ),
    ).toBe('keep');
  });

  it('prunes redundant child overrides and restores base AI verdict on clearAiUserOverride', () => {
    const ruleSet = makeRuleSet();

    let overrides = setAiUserOverride(
      {},
      'Rivne/World/Rendering/Environment',
      'keep',
      ruleSet,
    );
    // Now override parent `Rivne/World/Rendering` to 'keep' -> child 'keep' becomes redundant & pruned
    overrides = setAiUserOverride(
      overrides,
      'Rivne/World/Rendering',
      'keep',
      ruleSet,
    );
    expect(overrides).toEqual({ 'Rivne/World/Rendering': 'keep' });

    // Clear parent override -> restores AI 'exclude' on Environment
    const cleared = clearAiUserOverride(
      overrides,
      'Rivne/World/Rendering',
      ruleSet,
    );
    expect(cleared).toEqual({});
    expect(
      resolveEffectiveAiVerdict(
        'Rivne/World/Rendering/Environment/Sky.cs',
        cleared,
        ruleSet,
      ),
    ).toBe('exclude');
  });

  it('bulk-resolves unresolved review anchors via keep_all, exclude_all, and follow_leaning without overwriting user choices', () => {
    const ruleSet = makeRuleSet();

    // User already manually set Physics to 'keep'
    const existing = setAiUserOverride(
      {},
      'Rivne/World/Physics',
      'keep',
      ruleSet,
    );

    // follow_leaning -> Terrain/Macro becomes 'keep', Physics stays user's 'keep' (NOT overwritten to exclude!)
    const followed = bulkResolveReviewTier(existing, ruleSet, 'follow_leaning');
    expect(followed['Rivne/World/Terrain/Macro']).toBe('keep');
    expect(followed['Rivne/World/Physics']).toBe('keep');

    // Fresh follow_leaning with no prior overrides -> Macro=keep, Physics=exclude
    const freshFollowed = bulkResolveReviewTier({}, ruleSet, 'follow_leaning');
    expect(freshFollowed).toEqual({
      'Rivne/World/Terrain/Macro': 'keep',
      'Rivne/World/Physics': 'exclude',
    });

    const allExcl = bulkResolveReviewTier({}, ruleSet, 'exclude_all');
    expect(allExcl).toEqual({
      'Rivne/World/Terrain/Macro': 'exclude',
      'Rivne/World/Physics': 'exclude',
    });
  });
});