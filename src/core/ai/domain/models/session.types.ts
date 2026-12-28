import type {
  AiDispositionPolicy,
  AiFilterPolarity,
  AiReviewLeaning,
  AiStructuredFilterResponse,
  AiTaskBrief,
  AiVerdictTier,
  CompiledAiRuleSet,
  ResponseValidationWarning,
} from './curation.types';
import type { LlmTokenUsage } from './gemini.types';
import type { GroundingReport } from './grounding.types';
import type { CSharpMetaModeForAi, SnapshotScopeMode } from './snapshot.types';

export type AiPipelineStatus =
  | 'idle'
  | 'building_snapshot'
  | 'counting_tokens'
  | 'preflight_warning'
  | 'awaiting_gemini'
  | 'retrying'
  | 'grounding'
  | 'error';

export interface AiFilterRuntimeContext {
  isActive: boolean;
  compiledRuleSet: CompiledAiRuleSet | null;
  dispositionPolicy: AiDispositionPolicy;
  userOverrides: Record<string, AiVerdictTier>;
}

export interface AiFilterSession {
  id: string;
  workspaceRootName: string;
  createdAt: number;
  updatedAt: number;
  taskBrief: AiTaskBrief;
  /** Model & key display metadata (NEVER contains secret API key). */
  modelId: string;
  modelDisplayName: string;
  keyLabelSnapshot: string;
  snapshotMeta: {
    fingerprint: string;
    metaMode: CSharpMetaModeForAi;
    scopeMode: SnapshotScopeMode;
    activeFileCount: number;
    estimatedWireTokens: number;
  };
  promptPreview: {
    systemInstruction: string;
    userPromptByteLength: number;
    userPromptExcerpt: string;
  };
  rawResponse: {
    rawJsonText: string;
    thoughtSummary: string | null;
    finishReason: string;
    usage: LlmTokenUsage;
    latencyMs: number;
    schemaFallbackUsed: boolean;
  };
  structuredResponse: AiStructuredFilterResponse;
  validationWarnings: ResponseValidationWarning[];
  groundingReport: GroundingReport;
  compiledRuleSet: CompiledAiRuleSet;
  dispositionPolicy: AiDispositionPolicy;
  userOverrides: Record<string, AiVerdictTier>;
  isWorkspaceDrifted: boolean;
  driftSummary?: {
    addedFiles: number;
    deletedFiles: number;
  };
}

export interface AiFilterSessionSummary {
  id: string;
  workspaceRootName: string;
  updatedAt: number;
  taskSummary: string;
  modelId: string;
  polarity: AiFilterPolarity;
  excludeCount: number;
  reviewCount: number;
  pendingDiscrepancies: number;
}

/**
 * Portable, secret-free AI filter snapshot stored optionally inside SavedLocalFilters / Profiles.
 * Guaranteed zero credential fields (apiKey/keyId/maskedKey/ciphertext).
 */
export interface SavedAiFilterState {
  isActive: boolean;
  defaultVerdict: 'keep' | 'exclude';
  ruleMap: Record<string, AiVerdictTier>;
  ruleReasons: Record<string, string>;
  reviewLeanings: Record<string, AiReviewLeaning>;
  userOverrides: Record<string, AiVerdictTier>;
  dispositionPolicy: AiDispositionPolicy;
  showAiExcludedInTree: boolean;
  taskSummary?: string;
  modelId?: string;
}