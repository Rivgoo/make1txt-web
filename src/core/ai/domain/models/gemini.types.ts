import type { QuotaLimits } from './quota.types';

export interface RawGeminiApiModel {
  name: string;
  version?: string;
  displayName?: string;
  description?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods?: string[];
  temperature?: number;
  topP?: number;
  topK?: number;
  thinking?: boolean;
}

export type FreeTierEligibility =
  | 'verified_free'
  | 'likely_free'
  | 'legacy_restricted'
  | 'paid_only_known'
  | 'paid_only_observed';

export type ThinkingProtocol = 'thinking_level' | 'thinking_budget' | 'none';

export type ThinkingEffortPreset = 'minimal' | 'low' | 'medium' | 'high';

export type StructuredJsonSupport =
  | 'response_json_schema'
  | 'response_schema'
  | 'prompt_only';

export interface GeminiModelInfo {
  /** Normalized model ID without 'models/' prefix, e.g. 'gemini-3.8-flash'. */
  id: string;
  /** Full resource name from API, e.g. 'models/gemini-3.8-flash'. */
  resourceName: string;
  displayName: string;
  description: string;
  inputTokenLimit: number;
  outputTokenLimit: number;
  supportedGenerationMethods: string[];
  eligibility: FreeTierEligibility;
  thinkingProtocol: ThinkingProtocol;
  supportedThinkingLevels: ThinkingEffortPreset[];
  defaultThinkingEffort: ThinkingEffortPreset;
  structuredJsonSupport: StructuredJsonSupport;
  /** Lower is better (10 = top recommended free workhorse). */
  recommendedRank: number;
  defaultSoftLimits: QuotaLimits;
}

export interface LlmGenerateRequest {
  model: GeminiModelInfo;
  systemInstruction: string;
  userPrompt: string;
  responseJsonSchema: Record<string, unknown>;
  thinkingEffort?: ThinkingEffortPreset;
  includeThoughtSummary?: boolean;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  onRetryWait?: (info: { attempt: number; waitMs: number; reason: string }) => void;
}

export interface LlmTokenUsage {
  promptTokenCount: number;
  candidatesTokenCount: number;
  thoughtsTokenCount: number;
  totalTokenCount: number;
}

export interface LlmGenerateResponse {
  /** Extracted non-thought text payload (strictly isolated from part.thought === true). */
  rawJsonText: string;
  /** Optional model thought summary when includeThoughtSummary === true. */
  thoughtSummary: string | null;
  finishReason: string;
  usage: LlmTokenUsage;
  latencyMs: number;
  modelId: string;
  schemaCompatibilityFallbackUsed: boolean;
}

export type AiProviderErrorCode =
  | 'INVALID_API_KEY'
  | 'PERMISSION_DENIED'
  | 'GEO_UNAVAILABLE'
  | 'PAID_ONLY_MODEL_LIMIT_ZERO'
  | 'QUOTA_RPD_EXHAUSTED'
  | 'QUOTA_TPM_EXCEEDED'
  | 'QUOTA_RPM_EXCEEDED'
  | 'CONTEXT_LENGTH_EXCEEDED'
  | 'SCHEMA_REJECTED'
  | 'TRUNCATED_MAX_TOKENS'
  | 'SAFETY_OR_POLICY_BLOCK'
  | 'TRANSIENT_SERVER_ERROR'
  | 'NETWORK_ERROR'
  | 'USER_ABORTED'
  | 'UNKNOWN_PROVIDER_ERROR';

export interface QuotaViolationInfo {
  quotaMetric?: string;
  quotaId?: string;
  /** Parsed numeric limit (0 => paid-only model on free tier). */
  quotaValue?: number;
  model?: string;
  retryDelayMs?: number;
}

export interface AiProviderError {
  code: AiProviderErrorCode;
  httpStatus: number | null;
  apiStatus: string | null;
  /** Secret-scrubbed human-readable diagnostic message. */
  message: string;
  retryable: boolean;
  retryAfterMs?: number;
  violation?: QuotaViolationInfo;
  finishReason?: string;
}