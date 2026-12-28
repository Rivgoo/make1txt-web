import { describe, it, expect } from 'vitest';
import {
  classifyAndRankGeminiModels,
  getRecommendedFallbackModel,
  isModelFreeTierVisible,
  normalizeGeminiModelId,
} from '@/core/ai/domain/gemini/GeminiModelClassifier';
import type { RawGeminiApiModel } from '@/core/ai/domain/models/gemini.types';

const SAMPLE_V1BETA_MODELS: RawGeminiApiModel[] = [
  {
    name: 'models/gemini-embedding-001',
    displayName: 'Gemini Embedding',
    supportedGenerationMethods: ['embedContent'],
    inputTokenLimit: 2048,
  },
  {
    name: 'models/imagen-4.0-generate-001',
    displayName: 'Imagen 4',
    supportedGenerationMethods: ['generateContent', 'predict'],
  },
  {
    name: 'models/veo-3.0-generate-001',
    displayName: 'Veo 3',
    supportedGenerationMethods: ['generateContent'],
  },
  {
    name: 'models/lyria-realtime-exp',
    displayName: 'Lyria',
    supportedGenerationMethods: ['generateContent'],
  },
  {
    name: 'models/gemini-live-2.5-flash-preview',
    displayName: 'Gemini Live',
    supportedGenerationMethods: ['bidiGenerateContent'],
  },
  {
    name: 'models/gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    supportedGenerationMethods: ['generateContent', 'countTokens'],
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
  },
  {
    name: 'models/gemini-3.5-flash-lite',
    displayName: 'Gemini 3.5 Flash-Lite',
    supportedGenerationMethods: ['generateContent', 'countTokens'],
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
  },
  {
    name: 'models/gemini-3.8-flash',
    displayName: 'Gemini 3.8 Flash',
    supportedGenerationMethods: ['generateContent', 'countTokens'],
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
  },
  {
    name: 'models/gemini-3.6-flash',
    displayName: 'Gemini 3.6 Flash',
    supportedGenerationMethods: ['generateContent', 'countTokens'],
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
  },
  {
    name: 'models/gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    supportedGenerationMethods: ['generateContent', 'countTokens'],
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
  },
  {
    name: 'models/gemini-2.5-flash-lite',
    displayName: 'Gemini 2.5 Flash-Lite',
    supportedGenerationMethods: ['generateContent', 'countTokens'],
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
  },
  {
    name: 'models/gemma-4-27b-it',
    displayName: 'Gemma 4 27B',
    supportedGenerationMethods: ['generateContent'],
    inputTokenLimit: 131_072,
    outputTokenLimit: 8_192,
  },
];

describe('GeminiModelClassifier — Discovery Filtering, Capability & Ranking', () => {
  it('filters out embeddings, media, live-only, and non-generateContent models and ranks free workhorses first', () => {
    const ranked = classifyAndRankGeminiModels(SAMPLE_V1BETA_MODELS);
    const ids = ranked.map((m) => m.id);

    expect(ids).not.toContain('gemini-embedding-001');
    expect(ids).not.toContain('imagen-4.0-generate-001');
    expect(ids).not.toContain('veo-3.0-generate-001');
    expect(ids).not.toContain('lyria-realtime-exp');
    expect(ids).not.toContain('gemini-live-2.5-flash-preview');

    // Exact recommended ranking order
    expect(ids).toEqual([
      'gemini-3.8-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
      'gemini-4-hydrogen',
      'gemma-4-27b-it',
      'gemini-2.5-flash-lite',
      'gemini-4-neon',
    ]);
  });

  it('assigns accurate thinkingProtocol, structuredJsonSupport, and free-tier visibility per family', () => {
    const ranked = classifyAndRankGeminiModels(SAMPLE_V1BETA_MODELS);
    const byId = Object.fromEntries(ranked.map((m) => [m.id, m]));

    expect(byId['gemini-3.8-flash'].thinkingProtocol).toBe('thinking_level');
    expect(byId['gemini-3.8-flash'].structuredJsonSupport).toBe('response_json_schema');
    expect(isModelFreeTierVisible(byId['gemini-3.8-flash'])).toBe(true);

    expect(byId['gemini-2.5-flash-lite'].thinkingProtocol).toBe('thinking_budget');
    expect(byId['gemini-2.5-flash-lite'].eligibility).toBe('legacy_restricted');
    expect(isModelFreeTierVisible(byId['gemini-2.5-flash-lite'])).toBe(false);

    expect(byId['gemma-4-27b-it'].thinkingProtocol).toBe('none');
    expect(byId['gemma-4-27b-it'].structuredJsonSupport).toBe('prompt_only');
    expect(isModelFreeTierVisible(byId['gemma-4-27b-it'])).toBe(true);

    expect(byId['gemini-4-neon'].eligibility).toBe('paid_only_known');
    expect(isModelFreeTierVisible(byId['gemini-4-neon'])).toBe(false);
  });

  it('applies empirical limit: 0 paid_only_observed override and selects optimal free fallback', () => {
    const observedPaid = new Set(['gemini-3.8-flash']);
    const ranked = classifyAndRankGeminiModels(SAMPLE_V1BETA_MODELS, observedPaid);

    const demoted = ranked.find((m) => m.id === 'gemini-3.8-flash')!;
    expect(demoted.eligibility).toBe('paid_only_observed');
    expect(isModelFreeTierVisible(demoted)).toBe(false);
    expect(ranked[0].id).toBe('gemini-3.6-flash');

    const fallback = getRecommendedFallbackModel(ranked, 'gemini-3.6-flash');
    expect(fallback?.id).toBe('gemini-3.5-flash-lite');

    expect(normalizeGeminiModelId('models/gemini-3.8-flash')).toBe('gemini-3.8-flash');
    expect(normalizeGeminiModelId('gemini-3.8-flash')).toBe('gemini-3.8-flash');
  });
});