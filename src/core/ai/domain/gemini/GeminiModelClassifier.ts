import type {
  FreeTierEligibility,
  GeminiModelInfo,
  RawGeminiApiModel,
  StructuredJsonSupport,
  ThinkingEffortPreset,
  ThinkingProtocol,
} from '../models/gemini.types';
import type { QuotaLimits } from '../models/quota.types';

const EXCLUDED_MODEL_ID_PATTERN =
  /(?:^|[-_/])(embedding|text-embedding|imagen|veo|lyria|genie|tts|transcribe|aqa|robotics|computer-use|nano-banana|omni|live|audio|vision-only|bisociate|learnlm|attribution)(?:$|[-_/\d.])/i;

interface FamilyClassification {
  eligibility: FreeTierEligibility;
  thinkingProtocol: ThinkingProtocol;
  supportedThinkingLevels: ThinkingEffortPreset[];
  defaultThinkingEffort: ThinkingEffortPreset;
  structuredJsonSupport: StructuredJsonSupport;
  recommendedRank: number;
  defaultSoftLimits: QuotaLimits;
}

function makeHeuristicLimits(rpm: number, tpm: number, rpd: number): QuotaLimits {
  return { rpm, tpm, rpd, source: 'default_heuristic' };
}

/**
 * Strips leading `models/` resource prefix to obtain canonical Gemini model ID.
 */
export function normalizeGeminiModelId(resourceName: string): string {
  const trimmed = resourceName.trim();
  return trimmed.startsWith('models/') ? trimmed.slice('models/'.length) : trimmed;
}

/**
 * Returns true if a raw `/v1beta/models` entry is eligible as a text/JSON curation model.
 */
export function isTextGenerationCandidate(raw: RawGeminiApiModel): boolean {
  const methods = raw.supportedGenerationMethods ?? [];
  if (!methods.includes('generateContent')) {
    return false;
  }

  const id = normalizeGeminiModelId(raw.name);
  if (!id) return false;

  // Reject embedding, image/video/music generation, TTS, live-only, and specialized non-code models.
  if (EXCLUDED_MODEL_ID_PATTERN.test(id)) {
    return false;
  }

  // Reject legacy Gemini 1.0 / 1.5 families that are sunset.
  if (/^gemini-1\.[05](?:-|$)/i.test(id)) {
    return false;
  }

  return true;
}

function classifyModelFamily(id: string, raw: RawGeminiApiModel): FamilyClassification {
  const lower = id.toLowerCase();

  // 1. Flagship Gemini 3.8 Flash — Default Recommended Free-Tier Workhorse
  if (/^gemini-3\.8-flash(?:-|$)/.test(lower) && !lower.includes('lite')) {
    return {
      eligibility: 'verified_free',
      thinkingProtocol: 'thinking_level',
      supportedThinkingLevels: ['low', 'medium', 'high'],
      defaultThinkingEffort: 'medium',
      structuredJsonSupport: 'response_json_schema',
      recommendedRank: 10,
      defaultSoftLimits: makeHeuristicLimits(5, 250_000, 20),
    };
  }

  // 2. Gemini 3.6 Flash — Strong Balanced Free-Tier Fallback
  if (/^gemini-3\.6-flash(?:-|$)/.test(lower) && !lower.includes('lite')) {
    return {
      eligibility: 'verified_free',
      thinkingProtocol: 'thinking_level',
      supportedThinkingLevels: ['low', 'medium', 'high'],
      defaultThinkingEffort: 'medium',
      structuredJsonSupport: 'response_json_schema',
      recommendedRank: 20,
      defaultSoftLimits: makeHeuristicLimits(10, 250_000, 250),
    };
  }

  // 3. Gemini 3.x Flash-Lite — High-RPD Fast Free-Tier Models
  if (/^gemini-3(?:\.\d+)?-flash-lite(?:-|$)/.test(lower)) {
    return {
      eligibility: 'verified_free',
      thinkingProtocol: 'thinking_level',
      supportedThinkingLevels: ['minimal', 'low', 'medium'],
      defaultThinkingEffort: 'low',
      structuredJsonSupport: 'response_json_schema',
      recommendedRank: 30,
      defaultSoftLimits: makeHeuristicLimits(15, 250_000, 500),
    };
  }

  // 4. Gemini 4 Hydrogen — Deep Architecture Reasoning Free-Tier Model
  if (/^gemini-4(?:\.\d+)?-hydrogen(?:-|$)/.test(lower)) {
    return {
      eligibility: 'verified_free',
      thinkingProtocol: 'thinking_level',
      supportedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
      defaultThinkingEffort: 'medium',
      structuredJsonSupport: 'response_json_schema',
      recommendedRank: 35,
      defaultSoftLimits: makeHeuristicLimits(5, 125_000, 20),
    };
  }

  // 5. Gemini Helium — Experimental Free-Tier Reasoning Model
  if (/^gemini-(?:4(?:\.\d+)?-)?helium(?:-|$)/.test(lower)) {
    return {
      eligibility: 'verified_free',
      thinkingProtocol: 'thinking_level',
      supportedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
      defaultThinkingEffort: 'medium',
      structuredJsonSupport: 'response_json_schema',
      recommendedRank: 40,
      defaultSoftLimits: makeHeuristicLimits(5, 125_000, 20),
    };
  }

  // 6. Known Paid-Only Models (Gemini 4 Carbon/Neon, Gemini 3.x Pro, Gemini 4 Pro)
  if (
    /^gemini-4(?:\.\d+)?-(?:carbon|neon|pro|ultra)(?:-|$)/.test(lower) ||
    /^gemini-3(?:\.\d+)?-pro(?:-|$)/.test(lower)
  ) {
    return {
      eligibility: 'paid_only_known',
      thinkingProtocol: 'thinking_level',
      supportedThinkingLevels: ['low', 'medium', 'high'],
      defaultThinkingEffort: 'medium',
      structuredJsonSupport: 'response_json_schema',
      recommendedRank: 110,
      defaultSoftLimits: makeHeuristicLimits(5, 250_000, 20),
    };
  }

  // 7. Future Gemini 3.x / 4.x Flash / Flash-Lite releases (forward-compatible heuristic)
  if (/^gemini-[34](?:\.\d+)?-flash(?:-|$)/.test(lower)) {
    const isLite = lower.includes('lite');
    return {
      eligibility: 'likely_free',
      thinkingProtocol: 'thinking_level',
      supportedThinkingLevels: isLite ? ['minimal', 'low', 'medium'] : ['low', 'medium', 'high'],
      defaultThinkingEffort: isLite ? 'low' : 'medium',
      structuredJsonSupport: 'response_json_schema',
      recommendedRank: isLite ? 48 : 45,
      defaultSoftLimits: makeHeuristicLimits(isLite ? 15 : 10, 250_000, isLite ? 500 : 100),
    };
  }

  // 8. Legacy Gemini 2.5 Series (thinkingBudget protocol, restricted to prior active accounts)
  if (/^gemini-2\.5-(?:flash-lite|flash|pro)(?:-|$)/.test(lower)) {
    const isLite = lower.includes('lite');
    const isPro = lower.includes('-pro');
    return {
      eligibility: isPro ? 'paid_only_known' : 'legacy_restricted',
      thinkingProtocol: 'thinking_budget',
      supportedThinkingLevels: ['low', 'medium', 'high'],
      defaultThinkingEffort: isLite ? 'low' : 'medium',
      structuredJsonSupport: 'response_json_schema',
      recommendedRank: isLite ? 80 : isPro ? 120 : 85,
      defaultSoftLimits: makeHeuristicLimits(isLite ? 15 : 10, 250_000, isLite ? 1_000 : 250),
    };
  }

  // 9. Legacy Gemini 2.0 Flash
  if (/^gemini-2\.0-flash(?:-|$)/.test(lower)) {
    return {
      eligibility: 'legacy_restricted',
      thinkingProtocol: 'none',
      supportedThinkingLevels: [],
      defaultThinkingEffort: 'low',
      structuredJsonSupport: 'response_schema',
      recommendedRank: 88,
      defaultSoftLimits: makeHeuristicLimits(15, 250_000, 200),
    };
  }

  // 10. Open-Weight Gemma Models (low TPM, prompt-only JSON compatibility)
  if (/^gemma-[234](?:\.\d+)?-/.test(lower)) {
    return {
      eligibility: 'verified_free',
      thinkingProtocol: 'none',
      supportedThinkingLevels: [],
      defaultThinkingEffort: 'low',
      structuredJsonSupport: 'prompt_only',
      recommendedRank: 70,
      defaultSoftLimits: makeHeuristicLimits(30, 15_000, 14_400),
    };
  }

  // 11. Generic fallback for any future text generation model
  const supportsThinking = raw.thinking === true;
  return {
    eligibility: lower.includes('pro') || lower.includes('ultra') ? 'paid_only_known' : 'likely_free',
    thinkingProtocol: supportsThinking ? 'thinking_level' : 'none',
    supportedThinkingLevels: supportsThinking ? ['low', 'medium', 'high'] : [],
    defaultThinkingEffort: supportsThinking ? 'medium' : 'low',
    structuredJsonSupport: 'response_json_schema',
    recommendedRank: lower.includes('pro') ? 130 : 60,
    defaultSoftLimits: makeHeuristicLimits(5, 125_000, 50),
  };
}

/**
 * Classifies a single raw `/v1beta/models` entry, applying any empirically observed
 * per-project `limit: 0` paid-only override without mutating the input object.
 */
export function classifySingleModel(
  raw: RawGeminiApiModel,
  observedPaidOnlyIds?: ReadonlySet<string>,
): GeminiModelInfo | null {
  if (!isTextGenerationCandidate(raw)) {
    return null;
  }

  const id = normalizeGeminiModelId(raw.name);
  const family = classifyModelFamily(id, raw);
  const isObservedPaid = observedPaidOnlyIds?.has(id) ?? false;

  const eligibility: FreeTierEligibility = isObservedPaid
    ? 'paid_only_observed'
    : family.eligibility;

  const recommendedRank = isObservedPaid ? 200 : family.recommendedRank;

  return {
    id,
    resourceName: raw.name.startsWith('models/') ? raw.name : `models/${id}`,
    displayName: raw.displayName?.trim() || id,
    description: raw.description?.trim() || '',
    inputTokenLimit:
      typeof raw.inputTokenLimit === 'number' && raw.inputTokenLimit > 0
        ? raw.inputTokenLimit
        : 1_048_576,
    outputTokenLimit:
      typeof raw.outputTokenLimit === 'number' && raw.outputTokenLimit > 0
        ? raw.outputTokenLimit
        : 65_536,
    supportedGenerationMethods: [...(raw.supportedGenerationMethods ?? [])],
    eligibility,
    thinkingProtocol: family.thinkingProtocol,
    supportedThinkingLevels: [...family.supportedThinkingLevels],
    defaultThinkingEffort: family.defaultThinkingEffort,
    structuredJsonSupport: family.structuredJsonSupport,
    recommendedRank,
    defaultSoftLimits: { ...family.defaultSoftLimits },
  };
}

/**
 * Filters, classifies, deduplicates, and ranks all discovered Gemini models.
 */
export function classifyAndRankGeminiModels(
  rawModels: readonly RawGeminiApiModel[],
  observedPaidOnlyIds?: ReadonlySet<string>,
): GeminiModelInfo[] {
  const byId = new Map<string, GeminiModelInfo>();

  for (const raw of rawModels) {
    const classified = classifySingleModel(raw, observedPaidOnlyIds);
    if (!classified) continue;
    if (!byId.has(classified.id)) {
      byId.set(classified.id, classified);
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.recommendedRank !== b.recommendedRank) {
      return a.recommendedRank - b.recommendedRank;
    }
    return a.id.localeCompare(b.id);
  });
}

/**
 * Returns true if the model should be shown when "Free-Tier Eligible Only" filter is enabled.
 */
export function isModelFreeTierVisible(model: GeminiModelInfo): boolean {
  return (
    model.eligibility === 'verified_free' ||
    model.eligibility === 'likely_free'
  );
}

/**
 * Picks the highest-ranked remaining free-tier fallback model (excluding `excludeModelId`)
 * for 1-click recovery after `PAID_ONLY_MODEL_LIMIT_ZERO` or `QUOTA_RPD_EXHAUSTED`.
 */
export function getRecommendedFallbackModel(
  models: readonly GeminiModelInfo[],
  excludeModelId?: string | null,
): GeminiModelInfo | null {
  const candidates = models
    .filter(
      (m) =>
        isModelFreeTierVisible(m) &&
        m.structuredJsonSupport !== 'prompt_only' &&
        m.id !== excludeModelId,
    )
    .sort((a, b) => a.recommendedRank - b.recommendedRank || a.id.localeCompare(b.id));

  if (candidates.length > 0) {
    return candidates[0];
  }

  const anyFree = models
    .filter((m) => isModelFreeTierVisible(m) && m.id !== excludeModelId)
    .sort((a, b) => a.recommendedRank - b.recommendedRank || a.id.localeCompare(b.id));

  return anyFree[0] ?? null;
}