import type {
  AiDispositionPolicy,
  AiVerdictSource,
  AiVerdictTier,
} from '../models/curation.types';
import type { AiFilterRuntimeContext } from '../models/session.types';

export type LatticeOutputMode = 'full' | 'structure-only';

export type LatticeOutputModeSource =
  | 'default'
  | 'direct'
  | 'inherited'
  | 'ai-direct'
  | 'ai-inherited';

export type MappedAiDisposition =
  | 'pass'
  | 'demote_to_meta_only'
  | 'exclude_from_selection';

export interface ParentAiLatticeState {
  userOverrideVerdict: AiVerdictTier | null;
  userOverrideAnchorPath: string | null;
  aiRuleVerdict: AiVerdictTier | null;
  aiRuleAnchorPath: string | null;
  wasParentAiDemotedToMeta: boolean;
  parentAiDemoteAnchorPath: string | null;
}

export const EMPTY_PARENT_AI_LATTICE_STATE: ParentAiLatticeState = {
  userOverrideVerdict: null,
  userOverrideAnchorPath: null,
  aiRuleVerdict: null,
  aiRuleAnchorPath: null,
  wasParentAiDemotedToMeta: false,
  parentAiDemoteAnchorPath: null,
};

export interface ResolveNodeAiInput {
  relativePath: string;
  depth: number;
  /** True if node is already ignored by L1 Global Ignore or L2 Local Ignore. */
  isIgnored: boolean;
  manualOutputMode: LatticeOutputMode;
  manualOutputModeSource: 'default' | 'direct' | 'inherited';
  manualOutputModeAnchorPath: string | null;
  aiContext?: AiFilterRuntimeContext | null;
  parentState?: ParentAiLatticeState | null;
}

export interface ResolveNodeAiOutput {
  aiVerdict: AiVerdictTier | null;
  aiVerdictSource: AiVerdictSource;
  aiAnchorPath: string | null;
  isAiExcluded: boolean;
  isAiDemotedToMeta: boolean;
  outputMode: LatticeOutputMode;
  outputModeSource: LatticeOutputModeSource;
  outputModeAnchorPath: string | null;
  nextParentState: ParentAiLatticeState;
}

/**
 * Maps a resolved 3-tier AI verdict through the user's active `AiDispositionPolicy`.
 */
export function mapVerdictToDisposition(
  verdict: AiVerdictTier,
  policy: AiDispositionPolicy,
): MappedAiDisposition {
  if (verdict === 'keep') {
    return 'pass';
  }
  if (verdict === 'review') {
    return policy.onUnresolvedReview === 'keep_full'
      ? 'pass'
      : policy.onUnresolvedReview;
  }
  return policy.onExclude;
}

/**
 * Pure O(1) per-node evaluator for the 5-Level Filter Precedence Lattice (SPEC-05 §3):
 *   L1 Global Ignore > L2 Local Ignore > L3 User AI Override > L4 AI Rule Set > L5 Manual OutputMode.
 *
 * Designed to execute inside `computeNodes()`'s single-pass DFS pre-order traversal
 * without ever mutating `node.isSelected` or manual `outputModeOverrides`.
 */
export function resolveNodeAiProjection(
  input: ResolveNodeAiInput,
): ResolveNodeAiOutput {
  const {
    relativePath,
    depth,
    isIgnored,
    manualOutputMode,
    manualOutputModeSource,
    manualOutputModeAnchorPath,
    aiContext,
    parentState,
  } = input;

  // L1 / L2 ignored, root node (depth === 0), or inactive AI filter -> pass through L5 untouched
  if (
    depth === 0 ||
    isIgnored ||
    !aiContext ||
    !aiContext.isActive ||
    !aiContext.compiledRuleSet
  ) {
    return {
      aiVerdict: null,
      aiVerdictSource: 'none',
      aiAnchorPath: null,
      isAiExcluded: false,
      isAiDemotedToMeta: false,
      outputMode: manualOutputMode,
      outputModeSource: manualOutputModeSource,
      outputModeAnchorPath: manualOutputModeAnchorPath,
      nextParentState: EMPTY_PARENT_AI_LATTICE_STATE,
    };
  }

  const { compiledRuleSet, dispositionPolicy, userOverrides } = aiContext;
  const pState = parentState ?? EMPTY_PARENT_AI_LATTICE_STATE;

  // Step A1: L3 User AI Override top-down propagation
  const directUserOverride = userOverrides[relativePath];
  const userOverrideVerdict =
    directUserOverride !== undefined
      ? directUserOverride
      : pState.userOverrideVerdict;
  const userOverrideAnchorPath =
    directUserOverride !== undefined
      ? relativePath
      : pState.userOverrideAnchorPath;

  // Step A2: L4 Compiled AI Rule Set top-down propagation
  const directAiRule = compiledRuleSet.ruleMap[relativePath];
  const aiRuleVerdict =
    directAiRule !== undefined ? directAiRule : pState.aiRuleVerdict;
  const aiRuleAnchorPath =
    directAiRule !== undefined ? relativePath : pState.aiRuleAnchorPath;

  // Step A3: Effective verdict (L3 strictly dominates L4)
  let aiVerdict: AiVerdictTier;
  let aiVerdictSource: AiVerdictSource;
  let aiAnchorPath: string | null;

  if (userOverrideVerdict !== null) {
    aiVerdict = userOverrideVerdict;
    aiVerdictSource = 'user_override';
    aiAnchorPath = userOverrideAnchorPath;
  } else if (aiRuleVerdict !== null) {
    aiVerdict = aiRuleVerdict;
    aiVerdictSource = directAiRule !== undefined ? 'ai_direct' : 'ai_inherited';
    aiAnchorPath = aiRuleAnchorPath;
  } else {
    aiVerdict = compiledRuleSet.defaultVerdict;
    aiVerdictSource = 'ai_default';
    aiAnchorPath = null;
  }

  // Step B: Map verdict through active disposition policy
  const mapped = mapVerdictToDisposition(aiVerdict, dispositionPolicy);

  // Step C: Compose with L5 manual outputMode without double-counting
  if (mapped === 'exclude_from_selection') {
    return {
      aiVerdict,
      aiVerdictSource,
      aiAnchorPath,
      isAiExcluded: true,
      isAiDemotedToMeta: false,
      outputMode: manualOutputMode,
      outputModeSource: manualOutputModeSource,
      outputModeAnchorPath: manualOutputModeAnchorPath,
      nextParentState: {
        userOverrideVerdict,
        userOverrideAnchorPath,
        aiRuleVerdict,
        aiRuleAnchorPath,
        wasParentAiDemotedToMeta: false,
        parentAiDemoteAnchorPath: null,
      },
    };
  }

  if (mapped === 'demote_to_meta_only') {
    // Zero double-counting: if user already manually set structure-only (L5), keep L5 attribution
    if (manualOutputMode === 'structure-only') {
      return {
        aiVerdict,
        aiVerdictSource,
        aiAnchorPath,
        isAiExcluded: false,
        isAiDemotedToMeta: false,
        outputMode: 'structure-only',
        outputModeSource: manualOutputModeSource,
        outputModeAnchorPath: manualOutputModeAnchorPath,
        nextParentState: {
          userOverrideVerdict,
          userOverrideAnchorPath,
          aiRuleVerdict,
          aiRuleAnchorPath,
          wasParentAiDemotedToMeta: false,
          parentAiDemoteAnchorPath: null,
        },
      };
    }

    const inheritedFromAiDemotedParent = pState.wasParentAiDemotedToMeta;
    const demoteAnchor = inheritedFromAiDemotedParent
      ? pState.parentAiDemoteAnchorPath
      : relativePath;

    return {
      aiVerdict,
      aiVerdictSource,
      aiAnchorPath,
      isAiExcluded: false,
      isAiDemotedToMeta: true,
      outputMode: 'structure-only',
      outputModeSource: inheritedFromAiDemotedParent
        ? 'ai-inherited'
        : 'ai-direct',
      outputModeAnchorPath: demoteAnchor,
      nextParentState: {
        userOverrideVerdict,
        userOverrideAnchorPath,
        aiRuleVerdict,
        aiRuleAnchorPath,
        wasParentAiDemotedToMeta: true,
        parentAiDemoteAnchorPath: demoteAnchor,
      },
    };
  }

  // mapped === 'pass'
  return {
    aiVerdict,
    aiVerdictSource,
    aiAnchorPath,
    isAiExcluded: false,
    isAiDemotedToMeta: false,
    outputMode: manualOutputMode,
    outputModeSource: manualOutputModeSource,
    outputModeAnchorPath: manualOutputModeAnchorPath,
    nextParentState: {
      userOverrideVerdict,
      userOverrideAnchorPath,
      aiRuleVerdict,
      aiRuleAnchorPath,
      wasParentAiDemotedToMeta: false,
      parentAiDemoteAnchorPath: null,
    },
  };
}