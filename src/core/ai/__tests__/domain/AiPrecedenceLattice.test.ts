import { describe, it, expect } from 'vitest';
import {
  EMPTY_PARENT_AI_LATTICE_STATE,
  resolveNodeAiProjection,
  type ParentAiLatticeState,
} from '@/core/ai/domain/algebra/AiPrecedenceLattice';
import type { CompiledAiRuleSet } from '@/core/ai/domain/models/curation.types';
import type { AiFilterRuntimeContext } from '@/core/ai/domain/models/session.types';

function makeRuleSet(
  defaultVerdict: 'keep' | 'exclude' = 'keep',
): CompiledAiRuleSet {
  return {
    defaultVerdict,
    ruleMap: {
      'Rivne/Base': 'exclude',
      'Rivne/Base/Audio': 'exclude',
      'Rivne/World/Terrain': 'review',
      'Rivne/World/Hydrology': 'keep',
    },
    ruleMetadataMap: {},
    diagnostics: {
      polarity: defaultVerdict === 'keep' ? 'exclude_list' : 'include_list',
      defaultVerdict,
      totalInputRules: 4,
      canonicalRuleCount: 4,
      redundantRulesPruned: 0,
      samePathConflicts: [],
      extremeExclusionWarning: false,
      resolvedCounts: { keepFiles: 1, reviewFiles: 1, excludeFiles: 2 },
    },
  };
}

describe('AiPrecedenceLattice — 5-Level Truth Table, Anchor Tagging & Non-Destructive Involution', () => {
  it('enforces L1/L2 > L3 User Override > L4 AI Rules > L5 Manual OutputMode across all dispositions', () => {
    const ruleSet = makeRuleSet('keep');

    // 1. L1/L2 ignored node -> AI never touches it
    const ignoredOut = resolveNodeAiProjection({
      relativePath: 'Rivne/Base/Audio/Clip.cs',
      depth: 3,
      isIgnored: true,
      manualOutputMode: 'full',
      manualOutputModeSource: 'default',
      manualOutputModeAnchorPath: null,
      aiContext: {
        isActive: true,
        compiledRuleSet: ruleSet,
        dispositionPolicy: {
          onExclude: 'exclude_from_selection',
          onUnresolvedReview: 'keep_full',
        },
        userOverrides: {},
      },
    });
    expect(ignoredOut.aiVerdict).toBeNull();
    expect(ignoredOut.isAiExcluded).toBe(false);
    expect(ignoredOut.isAiDemotedToMeta).toBe(false);

    // 2. AI Exclude + onExclude = 'demote_to_meta_only' -> parent gets 'ai-direct', child gets 'ai-inherited'
    const ctxMeta: AiFilterRuntimeContext = {
      isActive: true,
      compiledRuleSet: ruleSet,
      dispositionPolicy: {
        onExclude: 'demote_to_meta_only',
        onUnresolvedReview: 'keep_full',
      },
      userOverrides: {},
    };

    const dirOut = resolveNodeAiProjection({
      relativePath: 'Rivne/Base',
      depth: 1,
      isIgnored: false,
      manualOutputMode: 'full',
      manualOutputModeSource: 'default',
      manualOutputModeAnchorPath: null,
      aiContext: ctxMeta,
      parentState: EMPTY_PARENT_AI_LATTICE_STATE,
    });
    expect(dirOut.isAiExcluded).toBe(false);
    expect(dirOut.isAiDemotedToMeta).toBe(true);
    expect(dirOut.outputMode).toBe('structure-only');
    expect(dirOut.outputModeSource).toBe('ai-direct');
    expect(dirOut.outputModeAnchorPath).toBe('Rivne/Base');

    const childOut = resolveNodeAiProjection({
      relativePath: 'Rivne/Base/Audio',
      depth: 2,
      isIgnored: false,
      manualOutputMode: 'full',
      manualOutputModeSource: 'default',
      manualOutputModeAnchorPath: null,
      aiContext: ctxMeta,
      parentState: dirOut.nextParentState,
    });
    expect(childOut.isAiDemotedToMeta).toBe(true);
    expect(childOut.outputMode).toBe('structure-only');
    expect(childOut.outputModeSource).toBe('ai-inherited');
    expect(childOut.outputModeAnchorPath).toBe('Rivne/Base');

    // 3. Zero double-counting: node ALREADY manually marked structure-only stays manual (isAiDemotedToMeta === false)
    const manualMetaChild = resolveNodeAiProjection({
      relativePath: 'Rivne/Base/Audio/Clip.cs',
      depth: 3,
      isIgnored: false,
      manualOutputMode: 'structure-only',
      manualOutputModeSource: 'direct',
      manualOutputModeAnchorPath: 'Rivne/Base/Audio/Clip.cs',
      aiContext: ctxMeta,
      parentState: childOut.nextParentState,
    });
    expect(manualMetaChild.isAiDemotedToMeta).toBe(false);
    expect(manualMetaChild.outputMode).toBe('structure-only');
    expect(manualMetaChild.outputModeSource).toBe('direct');

    // 4. L3 User AI Override ('keep') strictly dominates L4 AI Exclude!
    const ctxOverride: AiFilterRuntimeContext = {
      ...ctxMeta,
      userOverrides: { 'Rivne/Base/Audio': 'keep' },
    };
    const rescued = resolveNodeAiProjection({
      relativePath: 'Rivne/Base/Audio',
      depth: 2,
      isIgnored: false,
      manualOutputMode: 'full',
      manualOutputModeSource: 'default',
      manualOutputModeAnchorPath: null,
      aiContext: ctxOverride,
      parentState: dirOut.nextParentState,
    });
    expect(rescued.aiVerdict).toBe('keep');
    expect(rescued.aiVerdictSource).toBe('user_override');
    expect(rescued.isAiExcluded).toBe(false);
    expect(rescued.isAiDemotedToMeta).toBe(false);
    expect(rescued.outputMode).toBe('full');

    // 5. Switch onExclude -> 'exclude_from_selection' preserves L5 manual outputMode untouched
    const hardExcl = resolveNodeAiProjection({
      relativePath: 'Rivne/Base',
      depth: 1,
      isIgnored: false,
      manualOutputMode: 'full',
      manualOutputModeSource: 'default',
      manualOutputModeAnchorPath: null,
      aiContext: {
        ...ctxMeta,
        dispositionPolicy: {
          onExclude: 'exclude_from_selection',
          onUnresolvedReview: 'demote_to_meta_only',
        },
      },
    });
    expect(hardExcl.isAiExcluded).toBe(true);
    expect(hardExcl.isAiDemotedToMeta).toBe(false);
    expect(hardExcl.outputMode).toBe('full');

    // 6. Tier-1 review follows onUnresolvedReview independently
    const reviewDemoted = resolveNodeAiProjection({
      relativePath: 'Rivne/World/Terrain',
      depth: 2,
      isIgnored: false,
      manualOutputMode: 'full',
      manualOutputModeSource: 'default',
      manualOutputModeAnchorPath: null,
      aiContext: {
        ...ctxMeta,
        dispositionPolicy: {
          onExclude: 'exclude_from_selection',
          onUnresolvedReview: 'demote_to_meta_only',
        },
      },
    });
    expect(reviewDemoted.aiVerdict).toBe('review');
    expect(reviewDemoted.isAiExcluded).toBe(false);
    expect(reviewDemoted.isAiDemotedToMeta).toBe(true);
    expect(reviewDemoted.outputModeSource).toBe('ai-direct');
  });

  it('satisfies strict Non-Destructive Involution (false -> true -> false restores exact manual state)', () => {
    const nodes = [
      { path: 'Rivne', depth: 0, manual: 'full' as const, src: 'default' as const, anchor: null },
      { path: 'Rivne/Base', depth: 1, manual: 'full' as const, src: 'default' as const, anchor: null },
      { path: 'Rivne/Base/Audio.cs', depth: 2, manual: 'full' as const, src: 'default' as const, anchor: null },
      { path: 'Rivne/Vendor', depth: 1, manual: 'structure-only' as const, src: 'direct' as const, anchor: 'Rivne/Vendor' },
    ];

    const runPass = (ctx: AiFilterRuntimeContext | null) => {
      const parentStates = new Map<number, ParentAiLatticeState>();
      return nodes.map((n) => {
        const res = resolveNodeAiProjection({
          relativePath: n.path,
          depth: n.depth,
          isIgnored: false,
          manualOutputMode: n.manual,
          manualOutputModeSource: n.src,
          manualOutputModeAnchorPath: n.anchor,
          aiContext: ctx,
          parentState: parentStates.get(n.depth - 1) ?? EMPTY_PARENT_AI_LATTICE_STATE,
        });
        parentStates.set(n.depth, res.nextParentState);
        return {
          path: n.path,
          outputMode: res.outputMode,
          outputModeSource: res.outputModeSource,
          outputModeAnchorPath: res.outputModeAnchorPath,
          isAiExcluded: res.isAiExcluded,
          isAiDemotedToMeta: res.isAiDemotedToMeta,
        };
      });
    };

    const before = runPass(null);
    const active = runPass({
      isActive: true,
      compiledRuleSet: makeRuleSet('keep'),
      dispositionPolicy: {
        onExclude: 'demote_to_meta_only',
        onUnresolvedReview: 'keep_full',
      },
      userOverrides: {},
    });
    const afterOff = runPass({
      isActive: false,
      compiledRuleSet: makeRuleSet('keep'),
      dispositionPolicy: {
        onExclude: 'demote_to_meta_only',
        onUnresolvedReview: 'keep_full',
      },
      userOverrides: {},
    });

    expect(active[1].outputMode).toBe('structure-only');
    expect(afterOff).toEqual(before);
  });
});