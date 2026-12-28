import {
  canonicalizeOverrideMap,
  getInheritedValue,
} from '@/core/utils/hierarchical-override.utils';
import type {
  AiFilterPolarity,
  AiVerdictTier,
  CompiledAiRuleSet,
  CompiledRuleMeta,
  SamePathConflictRecord,
} from '../models/curation.types';
import type { GroundedRuleItem } from '../models/grounding.types';

const EXTREME_EXCLUSION_MIN_FILES = 20;
const EXTREME_EXCLUSION_RATIO_THRESHOLD = 0.98;

/**
 * Recall-First precedence order (Law 1): keep > review > exclude.
 */
const VERDICT_RECALL_RANK: Record<AiVerdictTier, number> = {
  keep: 3,
  review: 2,
  exclude: 1,
};

function mapBucketToVerdict(
  polarity: AiFilterPolarity,
  bucket: GroundedRuleItem['bucket'],
): AiVerdictTier {
  if (bucket === 'review') return 'review';
  if (polarity === 'exclude_list') {
    return bucket === 'primary' ? 'exclude' : 'keep';
  }
  // include_list
  return bucket === 'primary' ? 'keep' : 'exclude';
}

function isItemActiveForCompilation(item: GroundedRuleItem): boolean {
  return (
    item.resolvedPaths.length > 0 &&
    (item.userResolution === 'auto_accepted' ||
      item.userResolution === 'accepted' ||
      item.userResolution === 'remapped')
  );
}

/**
 * Resolves the effective AI verdict for any path via Longest-Prefix Inheritance (Law 2).
 */
export function resolveCompiledVerdictForPath(
  targetPath: string,
  ruleMap: Readonly<Record<string, AiVerdictTier>>,
  defaultVerdict: 'keep' | 'exclude',
): AiVerdictTier {
  const direct = ruleMap[targetPath];
  if (direct !== undefined) {
    return direct;
  }
  return getInheritedValue<AiVerdictTier>(ruleMap, targetPath, defaultVerdict);
}

export interface CompileDualPolarityInput {
  polarity: AiFilterPolarity;
  groundedItems: readonly GroundedRuleItem[];
  /**
   * Optional list of active eligible file node `relativePath`s (for computing exact
   * leaf counts & evaluating the >98% extreme exclusion wipeout guard).
   */
  activeFilePaths?: readonly string[];
}

interface CandidatePathBinding {
  verdict: AiVerdictTier;
  meta: CompiledRuleMeta;
}

/**
 * Compiles grounded `exclude_list` or `include_list` rule items into a single canonical,
 * polarity-independent Longest-Prefix Rule Map (`CompiledAiRuleSet`, SPEC-03 §3):
 *  - Law 1: Same-path conflicts resolve deterministically via Recall-First (`keep > review > exclude`).
 *  - Law 2: Ancestor-descendant overlaps resolve via Longest-Prefix Dominance.
 *  - Law 3: Redundant rules equal to their inherited verdict are pruned via `canonicalizeOverrideMap`.
 */
export function compileDualPolarityRules(
  input: CompileDualPolarityInput,
): CompiledAiRuleSet {
  const { polarity, groundedItems, activeFilePaths } = input;
  const defaultVerdict: 'keep' | 'exclude' =
    polarity === 'exclude_list' ? 'keep' : 'exclude';

  const bindingsByPath = new Map<string, CandidatePathBinding[]>();
  let totalInputRules = 0;

  for (const item of groundedItems) {
    if (!isItemActiveForCompilation(item)) continue;

    const verdict = mapBucketToVerdict(polarity, item.bucket);
    for (const resolvedPath of item.resolvedPaths) {
      if (!resolvedPath) continue;
      totalInputRules++;

      let list = bindingsByPath.get(resolvedPath);
      if (!list) {
        list = [];
        bindingsByPath.set(resolvedPath, list);
      }

      list.push({
        verdict,
        meta: {
          verdict,
          reason: item.reason,
          ...(item.leaning ? { leaning: item.leaning } : {}),
          sourceRuleId: item.id,
        },
      });
    }
  }

  // Law 1: Resolve same-path collisions deterministically by Recall-First order
  const rawRuleMap: Record<string, AiVerdictTier> = {};
  const rawMetaMap: Record<string, CompiledRuleMeta> = {};
  const samePathConflicts: SamePathConflictRecord[] = [];

  for (const [path, candidates] of bindingsByPath.entries()) {
    let winner = candidates[0];
    const distinctVerdicts = new Set<AiVerdictTier>([winner.verdict]);

    for (let i = 1; i < candidates.length; i++) {
      const next = candidates[i];
      distinctVerdicts.add(next.verdict);
      if (VERDICT_RECALL_RANK[next.verdict] > VERDICT_RECALL_RANK[winner.verdict]) {
        winner = next;
      }
    }

    if (distinctVerdicts.size > 1) {
      const sortedConflictVerdicts = Array.from(distinctVerdicts).sort(
        (a, b) => VERDICT_RECALL_RANK[b] - VERDICT_RECALL_RANK[a],
      );
      samePathConflicts.push({
        path,
        conflictingVerdicts: sortedConflictVerdicts,
        resolvedVerdict: winner.verdict,
      });
    }

    rawRuleMap[path] = winner.verdict;
    rawMetaMap[path] = winner.meta;
  }

  samePathConflicts.sort((a, b) => a.path.localeCompare(b.path));

  // Law 3: Canonical minimality pruning (reusing existing hierarchical-override algebra)
  const canonicalRuleMap = canonicalizeOverrideMap(rawRuleMap, defaultVerdict);
  const rawUniqueCount = Object.keys(rawRuleMap).length;
  const canonicalKeys = Object.keys(canonicalRuleMap);
  const redundantRulesPruned = rawUniqueCount - canonicalKeys.length;

  const ruleMetadataMap: Record<string, CompiledRuleMeta> = {};
  for (const key of canonicalKeys) {
    if (rawMetaMap[key]) {
      ruleMetadataMap[key] = rawMetaMap[key];
    }
  }

  // Compute resolved file-leaf partition counts & extreme-exclusion wipeout guard
  let keepFiles = 0;
  let reviewFiles = 0;
  let excludeFiles = 0;

  if (activeFilePaths && activeFilePaths.length > 0) {
    for (const filePath of activeFilePaths) {
      const v = resolveCompiledVerdictForPath(
        filePath,
        canonicalRuleMap,
        defaultVerdict,
      );
      if (v === 'keep') keepFiles++;
      else if (v === 'review') reviewFiles++;
      else excludeFiles++;
    }
  }

  const totalActive = activeFilePaths?.length ?? 0;
  const extremeExclusionWarning =
    totalActive >= EXTREME_EXCLUSION_MIN_FILES &&
    (keepFiles + reviewFiles === 0 ||
      excludeFiles / totalActive > EXTREME_EXCLUSION_RATIO_THRESHOLD);

  return {
    defaultVerdict,
    ruleMap: canonicalRuleMap,
    ruleMetadataMap,
    diagnostics: {
      polarity,
      defaultVerdict,
      totalInputRules,
      canonicalRuleCount: canonicalKeys.length,
      redundantRulesPruned,
      samePathConflicts,
      extremeExclusionWarning,
      resolvedCounts: {
        keepFiles,
        reviewFiles,
        excludeFiles,
      },
    },
  };
}