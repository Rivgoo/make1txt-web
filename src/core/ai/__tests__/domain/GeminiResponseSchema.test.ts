import { describe, it, expect } from 'vitest';
import {
  AI_FILTER_RESPONSE_JSON_SCHEMA,
  PROMPT_ONLY_JSON_CONTRACT_SNIPPET,
  estimateSchemaOverheadTokens,
  toLegacyOpenApiSchema,
} from '@/core/ai/domain/prompting/GeminiResponseSchema';

function measureSchemaDepth(node: unknown, currentDepth = 0): number {
  if (typeof node !== 'object' || node === null) return currentDepth;
  const obj = node as Record<string, unknown>;
  let maxDepth = currentDepth;

  if (obj.type === 'object' && obj.properties && typeof obj.properties === 'object') {
    for (const propVal of Object.values(obj.properties as Record<string, unknown>)) {
      maxDepth = Math.max(maxDepth, measureSchemaDepth(propVal, currentDepth + 1));
    }
  } else if (obj.type === 'array' && obj.items) {
    maxDepth = Math.max(maxDepth, measureSchemaDepth(obj.items, currentDepth + 1));
  }

  return maxDepth;
}

function collectAllKeys(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) collectAllKeys(item, out);
    return out;
  }
  if (typeof node !== 'object' || node === null) return out;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    out.add(k);
    collectAllKeys(v, out);
  }
  return out;
}

describe('GeminiResponseSchema — FSM Grammar Safety & Compatibility Fallbacks', () => {
  it('maintains flat nesting depth <= 3, zero union/ref/regex keys, and strict propertyOrdering', () => {
    const depth = measureSchemaDepth(AI_FILTER_RESPONSE_JSON_SCHEMA);
    expect(depth).toBeLessThanOrEqual(3);

    const allKeys = collectAllKeys(AI_FILTER_RESPONSE_JSON_SCHEMA);
    expect(allKeys.has('oneOf')).toBe(false);
    expect(allKeys.has('anyOf')).toBe(false);
    expect(allKeys.has('$ref')).toBe(false);
    expect(allKeys.has('pattern')).toBe(false);
    expect(allKeys.has('minLength')).toBe(false);
    expect(allKeys.has('maxLength')).toBe(false);

    // Autoregressive Chain-of-Thought-in-Schema ordering
    expect(AI_FILTER_RESPONSE_JSON_SCHEMA.propertyOrdering).toEqual([
      'strategy_summary',
      'polarity',
      'primary_targets',
      'exceptions',
      'review_candidates',
    ]);
    expect(AI_FILTER_RESPONSE_JSON_SCHEMA.required).toEqual(
      AI_FILTER_RESPONSE_JSON_SCHEMA.propertyOrdering,
    );
    expect(AI_FILTER_RESPONSE_JSON_SCHEMA.additionalProperties).toBe(false);
  });

  it('converts cleanly to legacy OpenAPI responseSchema (uppercase types, no additionalProperties)', () => {
    const legacy = toLegacyOpenApiSchema();
    const keys = collectAllKeys(legacy);
    expect(keys.has('additionalProperties')).toBe(false);
    expect(legacy.type).toBe('OBJECT');

    const props = legacy.properties as Record<string, Record<string, unknown>>;
    expect(props.strategy_summary.type).toBe('STRING');
    expect(props.primary_targets.type).toBe('ARRAY');
    expect((props.primary_targets.items as Record<string, unknown>).type).toBe('OBJECT');
    expect(legacy.propertyOrdering).toEqual(
      AI_FILTER_RESPONSE_JSON_SCHEMA.propertyOrdering,
    );
  });

  it('estimates schema token overhead accurately across schema modes', () => {
    const primaryTok = estimateSchemaOverheadTokens('response_json_schema');
    const legacyTok = estimateSchemaOverheadTokens('response_schema');
    const promptOnlyTok = estimateSchemaOverheadTokens('prompt_only');

    expect(primaryTok).toBeGreaterThan(250);
    expect(primaryTok).toBeLessThan(800);
    expect(legacyTok).toBeGreaterThan(200);
    expect(promptOnlyTok).toBe(0);
    expect(PROMPT_ONLY_JSON_CONTRACT_SNIPPET).toContain('"strategy_summary"');
    expect(PROMPT_ONLY_JSON_CONTRACT_SNIPPET).toContain('"review_candidates"');
  });
});