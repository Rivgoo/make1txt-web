import { describe, it, expect, vi } from 'vitest';
import {
  GeminiRestClient,
  convertJsonSchemaToLegacyOpenApi,
} from '@/core/ai/infrastructure/gemini/GeminiRestClient';
import { isAiProviderException } from '@/core/ai/domain/gemini/GeminiErrorClassifier';
import { classifySingleModel } from '@/core/ai/domain/gemini/GeminiModelClassifier';
import { MockGeminiTransport } from '../fixtures/mock-gemini-transport';
import {
  COUNT_TOKENS_SUCCESS,
  ERROR_400_SCHEMA_REJECTED,
  ERROR_429_LIMIT_ZERO,
  ERROR_429_RPD,
  ERROR_429_RPM_SHORT,
  ERROR_429_TPM,
  ERROR_503_UNAVAILABLE,
  GENERATE_FINISH_MAX_TOKENS,
  GENERATE_FINISH_SAFETY,
  GENERATE_SUCCESS_WITH_THOUGHTS,
  LIST_MODELS_PAGE_1,
  LIST_MODELS_PAGE_2,
  SAMPLE_CURATION_JSON,
} from '../fixtures/gemini-api-fixtures';

const TEST_API_KEY = 'AIzaSyTestFakeKey1234567890ABCDEFGHIJ';

const FLASH_38_MODEL = classifySingleModel({
  name: 'models/gemini-3.8-flash',
  displayName: 'Gemini 3.8 Flash',
  supportedGenerationMethods: ['generateContent', 'countTokens'],
  inputTokenLimit: 1_048_576,
  outputTokenLimit: 65_536,
})!;

const TEST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['polarity'],
  properties: {
    polarity: { type: 'string', enum: ['exclude_list', 'include_list'] },
    primary_targets: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { path: { type: 'string' } },
      },
    },
  },
};

describe('GeminiRestClient — Transport Security, Thought Isolation & Retry FSM', () => {
  it('sends API key strictly in x-goog-api-key header (never in URL) and paginates listModels up to cap', async () => {
    const transport = new MockGeminiTransport();
    transport.enqueue(
      { status: 200, json: LIST_MODELS_PAGE_1 },
      { status: 200, json: LIST_MODELS_PAGE_2 },
    );

    const client = new GeminiRestClient({ fetchImpl: transport.fetchImpl });
    const models = await client.listModels(TEST_API_KEY);

    expect(transport.requests).toHaveLength(2);
    for (const req of transport.requests) {
      expect(req.headers['x-goog-api-key']).toBe(TEST_API_KEY);
      expect(req.url).not.toContain('key=');
      expect(req.url).not.toContain(TEST_API_KEY);
    }
    expect(transport.requests[1].url).toContain('pageToken=page-2-token');
    expect(models.map((m) => m.id)).toEqual([
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
      'gemma-4-27b-it',
      'gemini-4-neon',
    ]);
  });

  it('wraps countTokens inside generateContentRequest with models/{id}', async () => {
    const transport = new MockGeminiTransport();
    transport.enqueue({ status: 200, json: COUNT_TOKENS_SUCCESS });

    const client = new GeminiRestClient({ fetchImpl: transport.fetchImpl });
    const res = await client.countTokens(
      TEST_API_KEY,
      'gemini-3.8-flash',
      'SYS_INST',
      'USER_PROMPT',
    );

    expect(res.totalTokens).toBe(10_412);
    expect(transport.requests[0].url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:countTokens',
    );
    expect(transport.requests[0].bodyJson).toEqual({
      generateContentRequest: {
        model: 'models/gemini-3.8-flash',
        systemInstruction: { parts: [{ text: 'SYS_INST' }] },
        contents: [{ role: 'user', parts: [{ text: 'USER_PROMPT' }] }],
      },
    });
  });

  it('isolates part.thought === true from JSON payload and sends thinkingLevel without temperature on Gemini 3.8', async () => {
    const transport = new MockGeminiTransport();
    transport.enqueue({ status: 200, json: GENERATE_SUCCESS_WITH_THOUGHTS });

    const client = new GeminiRestClient({ fetchImpl: transport.fetchImpl });
    const res = await client.generateStructuredJson(TEST_API_KEY, {
      model: FLASH_38_MODEL,
      systemInstruction: 'SYS',
      userPrompt: 'PROMPT',
      responseJsonSchema: TEST_SCHEMA,
      thinkingEffort: 'medium',
      includeThoughtSummary: true,
    });

    expect(res.rawJsonText).toBe(SAMPLE_CURATION_JSON);
    expect(res.thoughtSummary).toContain('Hydrology lives under World');
    expect(res.usage).toEqual({
      promptTokenCount: 10_822,
      candidatesTokenCount: 210,
      thoughtsTokenCount: 840,
      totalTokenCount: 11_872,
    });
    expect(res.schemaCompatibilityFallbackUsed).toBe(false);

    const sentBody = transport.requests[0].bodyJson as {
      generationConfig: Record<string, unknown>;
    };
    expect(sentBody.generationConfig.temperature).toBeUndefined();
    expect(sentBody.generationConfig.thinkingConfig).toEqual({
      thinkingLevel: 'medium',
      includeThoughts: true,
    });
    expect(sentBody.generationConfig.responseJsonSchema).toEqual(TEST_SCHEMA);
  });

  it('performs ZERO retries on 429 limit:0, RPD, and TPM violations', async () => {
    for (const [payload, expectedCode] of [
      [ERROR_429_LIMIT_ZERO, 'PAID_ONLY_MODEL_LIMIT_ZERO'],
      [ERROR_429_RPD, 'QUOTA_RPD_EXHAUSTED'],
      [ERROR_429_TPM, 'QUOTA_TPM_EXCEEDED'],
    ] as const) {
      const transport = new MockGeminiTransport();
      transport.enqueue({ status: 429, json: payload });
      const client = new GeminiRestClient({
        fetchImpl: transport.fetchImpl,
        sleepImpl: async () => {},
      });

      let caught: unknown;
      try {
        await client.generateStructuredJson(TEST_API_KEY, {
          model: FLASH_38_MODEL,
          systemInstruction: 'SYS',
          userPrompt: 'PROMPT',
          responseJsonSchema: TEST_SCHEMA,
        });
      } catch (err) {
        caught = err;
      }

      expect(isAiProviderException(caught)).toBe(true);
      if (isAiProviderException(caught)) {
        expect(caught.details.code).toBe(expectedCode);
      }
      expect(transport.requests).toHaveLength(1);
    }
  });

  it('retries once on short RPM 429 (<=15s) and up to twice on 503 with AbortSignal cancellation', async () => {
    const sleepWaits: number[] = [];
    const onRetryWait = vi.fn();

    const transport = new MockGeminiTransport();
    transport.enqueue(
      { status: 429, json: ERROR_429_RPM_SHORT },
      { status: 503, json: ERROR_503_UNAVAILABLE },
      { status: 200, json: GENERATE_SUCCESS_WITH_THOUGHTS },
    );

    const client = new GeminiRestClient({
      fetchImpl: transport.fetchImpl,
      sleepImpl: async (ms) => {
        sleepWaits.push(ms);
      },
      randomImpl: () => 0,
    });

    const res = await client.generateStructuredJson(TEST_API_KEY, {
      model: FLASH_38_MODEL,
      systemInstruction: 'SYS',
      userPrompt: 'PROMPT',
      responseJsonSchema: TEST_SCHEMA,
      onRetryWait,
    });

    expect(res.rawJsonText).toBe(SAMPLE_CURATION_JSON);
    expect(transport.requests).toHaveLength(3);
    expect(sleepWaits).toEqual([4_750, 1_500]);
    expect(onRetryWait).toHaveBeenCalledTimes(2);

    // Abort mid-sleep cancels immediately
    const abortCtrl = new AbortController();
    const transport2 = new MockGeminiTransport();
    transport2.enqueue({ status: 503, json: ERROR_503_UNAVAILABLE });

    const client2 = new GeminiRestClient({
      fetchImpl: transport2.fetchImpl,
      sleepImpl: (_ms, sig) =>
        new Promise((_res, rej) => {
          abortCtrl.abort();
          if (sig?.aborted) rej(new DOMException('Aborted', 'AbortError'));
        }),
    });

    await expect(
      client2.generateStructuredJson(TEST_API_KEY, {
        model: FLASH_38_MODEL,
        systemInstruction: 'SYS',
        userPrompt: 'PROMPT',
        responseJsonSchema: TEST_SCHEMA,
        signal: abortCtrl.signal,
      }),
    ).rejects.toMatchObject({
      details: { code: 'USER_ABORTED' },
    });
  });

  it('falls back from responseJsonSchema to legacy OpenAPI responseSchema on 400 SCHEMA_REJECTED', async () => {
    const transport = new MockGeminiTransport();
    transport.enqueue(
      { status: 400, json: ERROR_400_SCHEMA_REJECTED },
      { status: 200, json: GENERATE_SUCCESS_WITH_THOUGHTS },
    );

    const client = new GeminiRestClient({ fetchImpl: transport.fetchImpl });
    const res = await client.generateStructuredJson(TEST_API_KEY, {
      model: FLASH_38_MODEL,
      systemInstruction: 'SYS',
      userPrompt: 'PROMPT',
      responseJsonSchema: TEST_SCHEMA,
    });

    expect(res.schemaCompatibilityFallbackUsed).toBe(true);
    expect(transport.requests).toHaveLength(2);

    const secondGenCfg = (
      transport.requests[1].bodyJson as { generationConfig: Record<string, unknown> }
    ).generationConfig;
    expect(secondGenCfg.responseJsonSchema).toBeUndefined();
    expect(secondGenCfg.responseSchema).toEqual(convertJsonSchemaToLegacyOpenApi(TEST_SCHEMA));
    expect((secondGenCfg.responseSchema as Record<string, unknown>).type).toBe('OBJECT');
    expect((secondGenCfg.responseSchema as Record<string, unknown>).additionalProperties).toBeUndefined();
  });

  it('throws typed TRUNCATED_MAX_TOKENS and SAFETY_OR_POLICY_BLOCK on logical HTTP 200 failures', async () => {
    const transport = new MockGeminiTransport();
    transport.enqueue(
      { status: 200, json: GENERATE_FINISH_MAX_TOKENS },
      { status: 200, json: GENERATE_FINISH_SAFETY },
    );

    const client = new GeminiRestClient({ fetchImpl: transport.fetchImpl });

    await expect(
      client.generateStructuredJson(TEST_API_KEY, {
        model: FLASH_38_MODEL,
        systemInstruction: 'SYS',
        userPrompt: 'PROMPT',
        responseJsonSchema: TEST_SCHEMA,
      }),
    ).rejects.toMatchObject({ details: { code: 'TRUNCATED_MAX_TOKENS' } });

    await expect(
      client.generateStructuredJson(TEST_API_KEY, {
        model: FLASH_38_MODEL,
        systemInstruction: 'SYS',
        userPrompt: 'PROMPT',
        responseJsonSchema: TEST_SCHEMA,
      }),
    ).rejects.toMatchObject({ details: { code: 'SAFETY_OR_POLICY_BLOCK' } });
  });
});