import type { StructuredJsonSupport } from '../models/gemini.types';

const textEncoder = new TextEncoder();

/**
 * Canonical flat (depth <= 3) Gemini Structured Outputs JSON Schema (SPEC-03 §4.3).
 *
 * Engineered to avoid Gemini FSM state-explosion rejections (HTTP 400 InvalidArgument):
 *  - Zero `oneOf` / `anyOf` / `$ref` / regex `pattern` constraints
 *  - Explicit `additionalProperties: false` on every object
 *  - Explicit autoregressive `propertyOrdering`: `strategy_summary` -> `polarity` ->
 *    `primary_targets` -> `exceptions` -> `review_candidates`
 */
export const AI_FILTER_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  propertyOrdering: [
    'strategy_summary',
    'polarity',
    'primary_targets',
    'exceptions',
    'review_candidates',
  ],
  required: [
    'strategy_summary',
    'polarity',
    'primary_targets',
    'exceptions',
    'review_candidates',
  ],
  properties: {
    strategy_summary: {
      type: 'string',
      description: '2-4 sentence rationale in the user task language.',
    },
    polarity: {
      type: 'string',
      enum: ['exclude_list', 'include_list'],
      description: 'Default exclude_list; use include_list only for <=20% focused scope.',
    },
    primary_targets: {
      type: 'array',
      description: 'Canonical POSIX dir/file paths (excluded if exclude_list; kept if include_list).',
      items: {
        type: 'object',
        additionalProperties: false,
        propertyOrdering: ['path', 'reason'],
        required: ['path', 'reason'],
        properties: {
          path: {
            type: 'string',
            description: 'POSIX path without root prefix or trailing slash.',
          },
          reason: {
            type: 'string',
            description: 'Short rationale (<=12 words).',
          },
        },
      },
    },
    exceptions: {
      type: 'array',
      description: 'Optional nested overrides inside primary_targets ([] if none).',
      items: {
        type: 'object',
        additionalProperties: false,
        propertyOrdering: ['path', 'reason'],
        required: ['path', 'reason'],
        properties: {
          path: {
            type: 'string',
            description: 'Canonical POSIX path under primary_targets.',
          },
          reason: {
            type: 'string',
            description: 'Short rationale (<=12 words).',
          },
        },
      },
    },
    review_candidates: {
      type: 'array',
      description: 'Borderline paths needing human triage.',
      items: {
        type: 'object',
        additionalProperties: false,
        propertyOrdering: ['path', 'leaning', 'reason'],
        required: ['path', 'leaning', 'reason'],
        properties: {
          path: {
            type: 'string',
            description: 'Canonical POSIX path.',
          },
          leaning: {
            type: 'string',
            enum: ['likely_keep', 'likely_exclude'],
            description: 'Suggested triage hint.',
          },
          reason: {
            type: 'string',
            description: 'Trade-off summary (<=14 words).',
          },
        },
      },
    },
  },
} as const;

/**
 * Compact literal JSON contract appended to the System Instruction ONLY for
 * `prompt_only` compatibility models (e.g., open-weight Gemma 4).
 */
export const PROMPT_ONLY_JSON_CONTRACT_SNIPPET = `
## 5. STRICT RAW JSON OUTPUT FORMAT (NO MARKDOWN, NO PROSE)
Return ONLY a single valid JSON object matching this exact structure (no prose before or after, no markdown fences):
{
  "strategy_summary": "2-4 sentence architectural rationale in the language of <task_brief>",
  "polarity": "exclude_list" | "include_list",
  "primary_targets": [
    { "path": "exact/canonical/posix/path", "reason": "short rationale" }
  ],
  "exceptions": [
    { "path": "exact/nested/posix/path", "reason": "short rationale" }
  ],
  "review_candidates": [
    { "path": "exact/borderline/posix/path", "leaning": "likely_keep" | "likely_exclude", "reason": "short trade-off" }
  ]
}`.trim();

function transformToLegacyOpenApiNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => transformToLegacyOpenApiNode(item));
  }
  if (typeof node !== 'object' || node === null) {
    return node;
  }

  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(src)) {
    if (key === 'additionalProperties') continue;

    if (key === 'type' && typeof val === 'string') {
      out.type = val.toUpperCase();
    } else if (key === 'properties' && typeof val === 'object' && val !== null) {
      const propsOut: Record<string, unknown> = {};
      for (const [pKey, pVal] of Object.entries(val as Record<string, unknown>)) {
        propsOut[pKey] = transformToLegacyOpenApiNode(pVal);
      }
      out.properties = propsOut;
    } else if (key === 'items') {
      out.items = transformToLegacyOpenApiNode(val);
    } else {
      out[key] = val;
    }
  }

  return out;
}

/**
 * Produces a Gemini legacy OpenAPI 3.0 `responseSchema` equivalent
 * (uppercases `type` literals and strips `additionalProperties`).
 */
export function toLegacyOpenApiSchema(
  schema: Record<string, unknown> = AI_FILTER_RESPONSE_JSON_SCHEMA as unknown as Record<string, unknown>,
): Record<string, unknown> {
  return transformToLegacyOpenApiNode(schema) as Record<string, unknown>;
}

const CACHED_JSON_SCHEMA_TOKENS = Math.ceil(
  textEncoder.encode(JSON.stringify(AI_FILTER_RESPONSE_JSON_SCHEMA)).byteLength / 3.2,
);

const CACHED_LEGACY_SCHEMA_TOKENS = Math.ceil(
  textEncoder.encode(JSON.stringify(toLegacyOpenApiSchema())).byteLength / 3.2,
);

/**
 * Returns the calibrated input token overhead added by `generationConfig.responseJsonSchema`
 * (excluded by Gemini's `:countTokens` endpoint; see SPEC-01 §5.2).
 */
export function estimateSchemaOverheadTokens(
  schemaMode: StructuredJsonSupport = 'response_json_schema',
): number {
  if (schemaMode === 'prompt_only') return 0;
  if (schemaMode === 'response_schema') return CACHED_LEGACY_SCHEMA_TOKENS;
  return CACHED_JSON_SCHEMA_TOKENS;
}