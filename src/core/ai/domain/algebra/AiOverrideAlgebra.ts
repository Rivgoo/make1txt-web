import type {
  AiVerdictTier,
  CompiledAiRuleSet,
} from '../models/curation.types';
import { resolveCompiledVerdictForPath } from './DualPolarityCompiler';

export type BulkReviewResolveStrategy =
  | 'keep_all'
  | 'exclude_all'
  | 'follow_leaning';

/**
 * Resolves the underlying L4 AI verdict for `targetPath` (ignoring L3 user overrides).
 */
export function resolveBaseAiVerdict(
  targetPath: string,
  aiRuleSet: CompiledAiRuleSet,
): AiVerdictTier {
  return resolveCompiledVerdictForPath(
    targetPath,
    aiRuleSet.ruleMap,
    aiRuleSet.defaultVerdict,
  );
}

/**
 * Returns the deepest proper ancestor override in `overrides` for `targetPath`, or `undefined`.
 */
export function hasAncestorOverride(
  overrides: Readonly<Record<string, AiVerdictTier>>,
  targetPath: string,
): AiVerdictTier | undefined {
  const parts = targetPath.split('/');
  parts.pop();
  while (parts.length > 0) {
    const ancestor = parts.join('/');
    const val = overrides[ancestor];
    if (val !== undefined) {
      return val;
    }
    parts.pop();
  }
  return undefined;
}

/**
 * Returns true iff `targetPath` AND every nested rule strictly beneath it in `aiRuleSet.ruleMap`
 * already resolve to `desiredVerdict`.
 *
 * Prevents the uniform-default pruning bug (SPEC-05 §4.1):
 * If `Rendering` is `'exclude'` (or has a nested `'exclude'` child) and user clicks Force Keep,
 * the subtree is NOT uniformly `'keep'`, so the L3 `'keep'` override MUST be retained!
 */
export function isSubtreeUniformlyAtAiVerdict(
  targetPath: string,
  desiredVerdict: AiVerdictTier,
  aiRuleSet: CompiledAiRuleSet,
): boolean {
  if (resolveBaseAiVerdict(targetPath, aiRuleSet) !== desiredVerdict) {
    return false;
  }

  const prefix = `${targetPath}/`;
  for (const [rulePath, ruleVerdict] of Object.entries(aiRuleSet.ruleMap)) {
    if (rulePath.startsWith(prefix) && ruleVerdict !== desiredVerdict) {
      return false;
    }
  }

  return true;
}

/**
 * Resolves the effective L3 > L4 verdict for `targetPath`.
 */
export function resolveEffectiveAiVerdict(
  targetPath: string,
  userOverrides: Readonly<Record<string, AiVerdictTier>>,
  aiRuleSet: CompiledAiRuleSet,
): AiVerdictTier {
  const direct = userOverrides[targetPath];
  if (direct !== undefined) return direct;
  const ancestor = hasAncestorOverride(userOverrides, targetPath);
  if (ancestor !== undefined) return ancestor;
  return resolveBaseAiVerdict(targetPath, aiRuleSet);
}

function cleanupDescendantOverrides(
  overrides: Record<string, AiVerdictTier>,
  anchorPath: string,
  aiRuleSet: CompiledAiRuleSet,
): Record<string, AiVerdictTier> {
  const prefix = `${anchorPath}/`;
  const descendantKeys = Object.keys(overrides)
    .filter((k) => k.startsWith(prefix))
    .sort((a, b) => a.length - b.length);

  for (const descPath of descendantKeys) {
    const descVal = overrides[descPath];
    const effParent = hasAncestorOverride(overrides, descPath);
    if (effParent !== undefined) {
      if (descVal === effParent) {
        delete overrides[descPath];
      }
    } else if (isSubtreeUniformlyAtAiVerdict(descPath, descVal, aiRuleSet)) {
      delete overrides[descPath];
    }
  }

  return overrides;
}

/**
 * Context-aware L3 user AI override setter (SPEC-05 §4.2).
 * Handles spatially varying L4 base verdicts while keeping `userOverrides` canonically minimal.
 */
export function setAiUserOverride(
  currentOverrides: Readonly<Record<string, AiVerdictTier>>,
  targetPath: string,
  desiredVerdict: AiVerdictTier,
  aiRuleSet: CompiledAiRuleSet,
): Record<string, AiVerdictTier> {
  const next: Record<string, AiVerdictTier> = { ...currentOverrides };
  const parentOverride = hasAncestorOverride(next, targetPath);

  if (parentOverride !== undefined) {
    if (desiredVerdict === parentOverride) {
      delete next[targetPath];
    } else {
      next[targetPath] = desiredVerdict;
    }
  } else if (
    isSubtreeUniformlyAtAiVerdict(targetPath, desiredVerdict, aiRuleSet)
  ) {
    delete next[targetPath];
  } else {
    next[targetPath] = desiredVerdict;
  }

  return cleanupDescendantOverrides(next, targetPath, aiRuleSet);
}

/**
 * Removes a direct L3 user AI override at `targetPath` and cleans up any redundant descendants.
 */
export function clearAiUserOverride(
  currentOverrides: Readonly<Record<string, AiVerdictTier>>,
  targetPath: string,
  aiRuleSet: CompiledAiRuleSet,
): Record<string, AiVerdictTier> {
  if (currentOverrides[targetPath] === undefined) {
    return { ...currentOverrides };
  }

  const next: Record<string, AiVerdictTier> = { ...currentOverrides };
  delete next[targetPath];
  return cleanupDescendantOverrides(next, targetPath, aiRuleSet);
}

/**
 * Bulk-resolves all currently unresolved Tier-1 `'review'` anchors in `aiRuleSet.ruleMap`
 * without clobbering any review anchor the user already manually overrode.
 */
export function bulkResolveReviewTier(
  currentOverrides: Readonly<Record<string, AiVerdictTier>>,
  aiRuleSet: CompiledAiRuleSet,
  strategy: BulkReviewResolveStrategy,
): Record<string, AiVerdictTier> {
  const reviewPaths = Object.entries(aiRuleSet.ruleMap)
    .filter(([, verdict]) => verdict === 'review')
    .map(([p]) => p)
    .sort((a, b) => a.length - b.length || a.localeCompare(b));

  let next: Record<string, AiVerdictTier> = { ...currentOverrides };

  for (const reviewPath of reviewPaths) {
    // Preserve explicit prior user decisions on this review anchor or its ancestor
    if (
      next[reviewPath] !== undefined ||
      hasAncestorOverride(next, reviewPath) !== undefined
    ) {
      continue;
    }

    let desired: AiVerdictTier;
    if (strategy === 'keep_all') {
      desired = 'keep';
    } else if (strategy === 'exclude_all') {
      desired = 'exclude';
    } else {
      const leaning = aiRuleSet.ruleMetadataMap[reviewPath]?.leaning;
      desired = leaning === 'likely_exclude' ? 'exclude' : 'keep';
    }

    next = setAiUserOverride(next, reviewPath, desired, aiRuleSet);
  }

  return next;
}