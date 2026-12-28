import type { AiReviewLeaning } from './curation.types';

export type NormalizationStep =
  | 'trimmed_and_unquoted'
  | 'converted_backslashes'
  | 'collapsed_slashes'
  | 'stripped_leading_dot_or_slash'
  | 'stripped_trailing_slash'
  | 'stripped_wildcard_suffix'
  | 'stripped_root_prefix'
  | 'case_folded';

export interface NormalizedAiPath {
  raw: string;
  normalized: string;
  lowerPath: string;
  segments: string[];
  parentSegments: string[];
  basenameLower: string;
  stemLower: string;
  extLower: string;
  explicitDirHint: boolean;
  containsUnsupportedGlob: boolean;
  steps: NormalizationStep[];
}

export type GroundingMatchStatus =
  | 'exact'
  | 'normalized'
  | 'already_ignored'
  | 'high_confidence_fix'
  | 'fuzzy_suggestion'
  | 'ambiguous'
  | 'unresolved_ghost';

export type GroundingMatchReason =
  | 'exact_match'
  | 'syntactic_normalization'
  | 'case_mismatch'
  | 'already_ignored_in_workspace'
  | 'unique_suffix_match'
  | 'unique_basename_match'
  | 'suffix_collision'
  | 'basename_collision'
  | 'case_collision'
  | 'extension_swap'
  | 'segment_typo'
  | 'skipped_parent_segments'
  | 'sibling_folder_misplacement'
  | 'composite_fuzzy';

export interface GroundingCandidate {
  canonicalPath: string;
  /** Exact FileNode.relativePath to feed into DualPolarityCompiler / store. */
  nodeRelativePath: string;
  isDirectory: boolean;
  descendantFileCount: number;
  /** Composite similarity score in [0, 1]. */
  confidence: number;
  matchReason: GroundingMatchReason;
  signalBreakdown?: {
    termSim: number;
    dirSim: number;
    suffixSim: number;
    typeAffinity: number;
  };
}

export type DiscrepancyUserResolution =
  | 'auto_accepted'
  | 'pending'
  | 'accepted'
  | 'remapped'
  | 'dismissed';

export interface GroundedRuleItem {
  id: string;
  bucket: 'primary' | 'exception' | 'review';
  rawAiPath: string;
  normalizedPath: string;
  normalizationSteps: NormalizationStep[];
  containsUnsupportedGlob?: boolean;
  reason: string;
  leaning?: AiReviewLeaning;
  status: GroundingMatchStatus;
  /** 0, 1, or N resolved FileNode.relativePath targets (supports 1-to-many disambiguation). */
  resolvedPaths: string[];
  candidates: GroundingCandidate[];
  userResolution: DiscrepancyUserResolution;
  /** Non-null when status === 'already_ignored' (e.g., '.gitignore:3 (*~)'). */
  ignoredDiagnostic?: string;
}

export interface GroundingSummary {
  totalRules: number;
  exactCount: number;
  normalizedCount: number;
  alreadyIgnoredCount: number;
  highConfidenceFixCount: number;
  fuzzySuggestionCount: number;
  ambiguousCount: number;
  ghostCount: number;
  pendingUserActionCount: number;
}

export interface GroundingReport {
  items: GroundedRuleItem[];
  summary: GroundingSummary;
  groundingDurationMs: number;
}

export interface IndexedWorkspaceNode {
  canonicalPath: string;
  nodeRelativePath: string;
  isDirectory: boolean;
  lowerPath: string;
  segments: string[];
  parentSegments: string[];
  basenameLower: string;
  stemLower: string;
  extLower: string;
  descendantFileCount: number;
}

export interface WorkspacePathSearchHit {
  canonicalPath: string;
  nodeRelativePath: string;
  isDirectory: boolean;
  descendantFileCount: number;
  score: number;
}