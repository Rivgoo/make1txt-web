export type CurationStrictness = 'conservative' | 'balanced' | 'focused';

export type AiFilterPolarity = 'exclude_list' | 'include_list';

export type AiVerdictTier = 'keep' | 'review' | 'exclude';

export type AiReviewLeaning = 'likely_keep' | 'likely_exclude';

export type AiVerdictSource =
  | 'none'
  | 'ai_default'
  | 'ai_direct'
  | 'ai_inherited'
  | 'user_override';

export type AiExcludeDisposition =
  | 'exclude_from_selection'
  | 'demote_to_meta_only';

export type AiReviewDisposition =
  | 'keep_full'
  | 'demote_to_meta_only'
  | 'exclude_from_selection';

export interface AiDispositionPolicy {
  /** Effect applied to high-confidence Tier-2 excluded items. */
  onExclude: AiExcludeDisposition;
  /** Effect applied to unresolved Tier-1 uncertain/review items. */
  onUnresolvedReview: AiReviewDisposition;
}

export const DEFAULT_AI_DISPOSITION_POLICY: AiDispositionPolicy = {
  onExclude: 'demote_to_meta_only',
  onUnresolvedReview: 'keep_full',
};

export interface AiTaskBrief {
  rawText: string;
  strictness: CurationStrictness;
  /** Informational hint reflecting user's currently selected disposition toggle. */
  targetExcludeDisposition: AiExcludeDisposition;
}

export interface AiPathRuleEntry {
  path: string;
  reason: string;
}

export interface AiReviewRuleEntry extends AiPathRuleEntry {
  leaning: AiReviewLeaning;
}

export interface AiStructuredFilterResponse {
  strategy_summary: string;
  polarity: AiFilterPolarity;
  primary_targets: AiPathRuleEntry[];
  exceptions: AiPathRuleEntry[];
  review_candidates: AiReviewRuleEntry[];
}

export interface ComposedCurationPrompt {
  systemInstruction: string;
  userPrompt: string;
  estimatedSystemTokens: number;
  estimatedUserTokens: number;
  estimatedSchemaTokens: number;
  estimatedTotalInputTokens: number;
}

export type ResponseValidationErrorCode =
  | 'INVALID_JSON_SYNTAX'
  | 'INVALID_ROOT_SHAPE'
  | 'INVALID_POLARITY'
  | 'INVALID_RULES_ARRAY'
  | 'DEGENERATE_EMPTY_INCLUDE'
  | 'DEGENERATE_ROOT_EXCLUDE';

export interface ResponseValidationWarning {
  code:
    | 'STRIPPED_MARKDOWN_FENCE'
    | 'STRIPPED_WIRE_ANNOTATION'
    | 'DUPLICATE_PATH_DEDUPED'
    | 'INVALID_LEANING_DEFAULTED'
    | 'NO_EXCLUSIONS_PROPOSED';
  message: string;
  affectedPath?: string;
}

export interface ResponseValidationResult {
  ok: true;
  response: AiStructuredFilterResponse;
  warnings: ResponseValidationWarning[];
}

export interface ResponseValidationFailure {
  ok: false;
  code: ResponseValidationErrorCode;
  message: string;
  rawText: string;
}

export type ResponseValidationOutcome =
  | ResponseValidationResult
  | ResponseValidationFailure;

export interface CompiledRuleMeta {
  verdict: AiVerdictTier;
  reason: string;
  leaning?: AiReviewLeaning;
  sourceRuleId: string;
}

export interface SamePathConflictRecord {
  path: string;
  conflictingVerdicts: AiVerdictTier[];
  resolvedVerdict: AiVerdictTier;
}

export interface CompilationDiagnostics {
  polarity: AiFilterPolarity;
  defaultVerdict: 'keep' | 'exclude';
  totalInputRules: number;
  canonicalRuleCount: number;
  redundantRulesPruned: number;
  samePathConflicts: SamePathConflictRecord[];
  /** True if resolved excluded ratio exceeds 98% on repos with >= 20 active files. */
  extremeExclusionWarning: boolean;
  resolvedCounts: {
    keepFiles: number;
    reviewFiles: number;
    excludeFiles: number;
  };
}

export interface CompiledAiRuleSet {
  defaultVerdict: 'keep' | 'exclude';
  /** Canonical minimal path -> verdict map (keyed by FileNode.relativePath). */
  ruleMap: Record<string, AiVerdictTier>;
  /** Per-rule human-readable metadata for tooltips & Review Studio. */
  ruleMetadataMap: Record<string, CompiledRuleMeta>;
  diagnostics: CompilationDiagnostics;
}