import type {
  AiReviewLeaning,
  AiStructuredFilterResponse,
} from '../models/curation.types';
import type {
  GroundedRuleItem,
  GroundingCandidate,
  GroundingMatchReason,
  GroundingReport,
  GroundingSummary,
  IndexedWorkspaceNode,
} from '../models/grounding.types';
import {
  FUZZY_SUGGESTION_THRESHOLD,
  HIGH_CONFIDENCE_THRESHOLD,
  MARGIN_SEPARATION_THRESHOLD,
  scoreCandidatePath,
} from './FuzzySimilarity';
import { normalizeRawAiPath } from './PathNormalizer';
import type { WorkspacePathIndex } from './WorkspacePathIndex';

const MAX_FUZZY_CANDIDATES = 5;
const MAX_AMBIGUOUS_CANDIDATES = 20;

interface RawRuleInput {
  id: string;
  bucket: 'primary' | 'exception' | 'review';
  path: string;
  reason: string;
  leaning?: AiReviewLeaning;
}

function toCandidate(
  node: IndexedWorkspaceNode,
  confidence: number,
  matchReason: GroundingMatchReason,
  signalBreakdown?: GroundingCandidate['signalBreakdown'],
): GroundingCandidate {
  return {
    canonicalPath: node.canonicalPath,
    nodeRelativePath: node.nodeRelativePath,
    isDirectory: node.isDirectory,
    descendantFileCount: node.descendantFileCount,
    confidence,
    matchReason,
    ...(signalBreakdown ? { signalBreakdown } : {}),
  };
}

function sortNodesForCollisionDisplay(
  nodes: readonly IndexedWorkspaceNode[],
): IndexedWorkspaceNode[] {
  return [...nodes].sort((a, b) => {
    if (b.descendantFileCount !== a.descendantFileCount) {
      return b.descendantFileCount - a.descendantFileCount;
    }
    return a.canonicalPath.localeCompare(b.canonicalPath);
  });
}

/**
 * Recomputes deterministic summary counts from any `GroundedRuleItem[]` list.
 */
export function computeGroundingSummary(
  items: readonly GroundedRuleItem[],
): GroundingSummary {
  let exactCount = 0;
  let normalizedCount = 0;
  let alreadyIgnoredCount = 0;
  let highConfidenceFixCount = 0;
  let fuzzySuggestionCount = 0;
  let ambiguousCount = 0;
  let ghostCount = 0;
  let pendingUserActionCount = 0;

  for (const item of items) {
    switch (item.status) {
      case 'exact':
        exactCount++;
        break;
      case 'normalized':
        normalizedCount++;
        break;
      case 'already_ignored':
        alreadyIgnoredCount++;
        break;
      case 'high_confidence_fix':
        highConfidenceFixCount++;
        break;
      case 'fuzzy_suggestion':
        fuzzySuggestionCount++;
        break;
      case 'ambiguous':
        ambiguousCount++;
        break;
      case 'unresolved_ghost':
        ghostCount++;
        break;
    }

    if (item.userResolution === 'pending') {
      pendingUserActionCount++;
    }
  }

  return {
    totalRules: items.length,
    exactCount,
    normalizedCount,
    alreadyIgnoredCount,
    highConfidenceFixCount,
    fuzzySuggestionCount,
    ambiguousCount,
    ghostCount,
    pendingUserActionCount,
  };
}

function groundSingleRule(
  rawRule: RawRuleInput,
  index: WorkspacePathIndex,
): GroundedRuleItem {
  // Stage 1: Syntactic Normalization & Wildcard Hygiene
  const norm = normalizeRawAiPath(rawRule.path, {
    rootName: index.rootName,
    hasExactCanonicalPath: (candidate) => index.hasExact(candidate),
  });

  const baseFields = {
    id: rawRule.id,
    bucket: rawRule.bucket,
    rawAiPath: rawRule.path,
    normalizedPath: norm.normalized,
    normalizationSteps: [...norm.steps],
    ...(norm.containsUnsupportedGlob ? { containsUnsupportedGlob: true } : {}),
    reason: rawRule.reason,
    ...(rawRule.leaning ? { leaning: rawRule.leaning } : {}),
  };

  // Edge Case G6: Empty or root-only paths never match root node (depth === 0)
  if (!norm.normalized || norm.segments.length === 0) {
    return {
      ...baseFields,
      status: 'unresolved_ghost',
      resolvedPaths: [],
      candidates: [],
      userResolution: 'pending',
    };
  }

  // Unsupported extension-glob guard (G2): NEVER auto-accept even if parent folder exists!
  if (norm.containsUnsupportedGlob) {
    const exactParent =
      index.getExact(norm.normalized) ?? index.getByLowerPath(norm.lowerPath)[0];
    if (exactParent) {
      return {
        ...baseFields,
        status: 'fuzzy_suggestion',
        resolvedPaths: [],
        candidates: [toCandidate(exactParent, 0.80, 'syntactic_normalization')],
        userResolution: 'pending',
      };
    }
  }

  // Stage 2A: Exact Canonical Match
  const exactHit = index.getExact(norm.normalized);
  if (exactHit && !norm.containsUnsupportedGlob) {
    const isPureExact = norm.steps.length === 0;
    return {
      ...baseFields,
      status: isPureExact ? 'exact' : 'normalized',
      resolvedPaths: [exactHit.nodeRelativePath],
      candidates: [
        toCandidate(
          exactHit,
          1.0,
          isPureExact ? 'exact_match' : 'syntactic_normalization',
        ),
      ],
      userResolution: 'auto_accepted',
    };
  }

  // Stage 2B: Case-Folded Active Match
  const lowerHits = index.getByLowerPath(norm.lowerPath);
  if (lowerHits.length === 1 && !norm.containsUnsupportedGlob) {
    return {
      ...baseFields,
      normalizationSteps: [...norm.steps, 'case_folded'],
      status: 'normalized',
      resolvedPaths: [lowerHits[0].nodeRelativePath],
      candidates: [toCandidate(lowerHits[0], 1.0, 'case_mismatch')],
      userResolution: 'auto_accepted',
    };
  }
  if (lowerHits.length >= 2) {
    const sorted = sortNodesForCollisionDisplay(lowerHits).slice(
      0,
      MAX_AMBIGUOUS_CANDIDATES,
    );
    return {
      ...baseFields,
      status: 'ambiguous',
      resolvedPaths: [],
      candidates: sorted.map((n) => toCandidate(n, 0.99, 'case_collision')),
      userResolution: 'pending',
    };
  }

  // Stage 3: Ignored-Universe Secondary Check
  const ignoredHit = index.getIgnoredByLowerPath(norm.lowerPath);
  if (ignoredHit) {
    return {
      ...baseFields,
      status: 'already_ignored',
      resolvedPaths: [],
      candidates: [],
      userResolution: 'auto_accepted',
      ignoredDiagnostic: ignoredHit.diagnostic,
    };
  }

  // Stage 4A: Multi-Segment Exact Suffix Match
  if (norm.segments.length >= 2) {
    const suffixHits = index.findExactSuffixMatches(
      norm.basenameLower,
      norm.lowerPath,
    );
    if (suffixHits.length === 1) {
      return {
        ...baseFields,
        status: norm.containsUnsupportedGlob
          ? 'fuzzy_suggestion'
          : 'high_confidence_fix',
        resolvedPaths: [],
        candidates: [toCandidate(suffixHits[0], 0.96, 'unique_suffix_match')],
        userResolution: 'pending',
      };
    }
    if (suffixHits.length >= 2) {
      const sorted = sortNodesForCollisionDisplay(suffixHits).slice(
        0,
        MAX_AMBIGUOUS_CANDIDATES,
      );
      return {
        ...baseFields,
        status: 'ambiguous',
        resolvedPaths: [],
        candidates: sorted.map((n) => toCandidate(n, 0.95, 'suffix_collision')),
        userResolution: 'pending',
      };
    }
  }

  // Stage 4B: Bare Name Exact Basename Match (1 segment)
  if (norm.segments.length === 1) {
    const baseHits = index.getByBasename(norm.basenameLower);
    if (baseHits.length === 1) {
      return {
        ...baseFields,
        status: norm.containsUnsupportedGlob
          ? 'fuzzy_suggestion'
          : 'high_confidence_fix',
        resolvedPaths: [],
        candidates: [toCandidate(baseHits[0], 0.93, 'unique_basename_match')],
        userResolution: 'pending',
      };
    }
    if (baseHits.length >= 2) {
      const sorted = sortNodesForCollisionDisplay(baseHits).slice(
        0,
        MAX_AMBIGUOUS_CANDIDATES,
      );
      return {
        ...baseFields,
        status: 'ambiguous',
        resolvedPaths: [],
        candidates: sorted.map((n) =>
          toCandidate(n, 0.92, 'basename_collision'),
        ),
        userResolution: 'pending',
      };
    }
  }

  // Stage 5: Multi-Signal Fuzzy Candidate Retrieval & Scoring
  const pool = index.retrieveFuzzyCandidatePool(
    norm.stemLower,
    norm.parentSegments,
  );
  const scoredCandidates: GroundingCandidate[] = [];

  for (const candNode of pool) {
    const scored = scoreCandidatePath(norm, candNode);
    if (!scored) continue; // Failed Mandatory Gate 1 (Terminal Floor)
    if (scored.score < FUZZY_SUGGESTION_THRESHOLD) continue;

    scoredCandidates.push(
      toCandidate(candNode, Number(scored.score.toFixed(4)), scored.matchReason, {
        termSim: Number(scored.termSim.toFixed(4)),
        dirSim: Number(scored.dirSim.toFixed(4)),
        suffixSim: Number(scored.suffixSim.toFixed(4)),
        typeAffinity: Number(scored.typeAffinity.toFixed(4)),
      }),
    );
  }

  scoredCandidates.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    if (b.descendantFileCount !== a.descendantFileCount) {
      return b.descendantFileCount - a.descendantFileCount;
    }
    return a.canonicalPath.localeCompare(b.canonicalPath);
  });

  const topCandidates = scoredCandidates.slice(0, MAX_FUZZY_CANDIDATES);

  // Stage 6: Confidence-Band & Margin Separation Gate (Gate 2)
  if (topCandidates.length === 0) {
    return {
      ...baseFields,
      status: 'unresolved_ghost',
      resolvedPaths: [],
      candidates: [],
      userResolution: 'pending',
    };
  }

  const s1 = topCandidates[0].confidence;
  const s2 = topCandidates.length >= 2 ? topCandidates[1].confidence : 0;
  const margin = s1 - s2;

  const isHighConfidenceFix =
    !norm.containsUnsupportedGlob &&
    s1 >= HIGH_CONFIDENCE_THRESHOLD &&
    margin >= MARGIN_SEPARATION_THRESHOLD;

  return {
    ...baseFields,
    status: isHighConfidenceFix ? 'high_confidence_fix' : 'fuzzy_suggestion',
    resolvedPaths: [],
    candidates: topCandidates,
    userResolution: 'pending',
  };
}

export interface GroundAiFilterResponseOptions {
  nowImpl?: () => number;
}

/**
 * Executes the complete 6-stage Zero-Trust Path Grounding pipeline over a validated
 * `AiStructuredFilterResponse` against the live `WorkspacePathIndex` (SPEC-04 §3).
 */
export function groundAiFilterResponse(
  response: AiStructuredFilterResponse,
  index: WorkspacePathIndex,
  options: GroundAiFilterResponseOptions = {},
): GroundingReport {
  const now = options.nowImpl ?? (() => performance.now());
  const startedAt = now();

  const rawRules: RawRuleInput[] = [];
  let seq = 1;

  for (const entry of response.primary_targets) {
    rawRules.push({
      id: `rule-p-${seq++}`,
      bucket: 'primary',
      path: entry.path,
      reason: entry.reason,
    });
  }
  for (const entry of response.exceptions) {
    rawRules.push({
      id: `rule-x-${seq++}`,
      bucket: 'exception',
      path: entry.path,
      reason: entry.reason,
    });
  }
  for (const entry of response.review_candidates) {
    rawRules.push({
      id: `rule-r-${seq++}`,
      bucket: 'review',
      path: entry.path,
      reason: entry.reason,
      leaning: entry.leaning,
    });
  }

  const items = rawRules.map((rule) => groundSingleRule(rule, index));
  const summary = computeGroundingSummary(items);
  const groundingDurationMs = Math.max(0, Number((now() - startedAt).toFixed(2)));

  return {
    items,
    summary,
    groundingDurationMs,
  };
}