import type {
  GeminiModelInfo,
  LlmGenerateRequest,
  LlmGenerateResponse,
  LlmTokenUsage,
  RawGeminiApiModel,
  StructuredJsonSupport,
  ThinkingEffortPreset,
} from '../../domain/models/gemini.types';
import type { ILlmProviderPort } from '../../domain/ports/ILlmProviderPort';
import {
  classifyAndRankGeminiModels,
  normalizeGeminiModelId,
} from '../../domain/gemini/GeminiModelClassifier';
import {
  AiProviderException,
  classifyFinishReasonError,
  classifyGeminiHttpError,
  createTransportProviderError,
  isAiProviderException,
} from '../../domain/gemini/GeminiErrorClassifier';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_LIST_MODELS_PAGES = 5;
const LIST_MODELS_TIMEOUT_MS = 15_000;
const COUNT_TOKENS_TIMEOUT_MS = 15_000;
const GENERATE_TIMEOUT_MS = 120_000;
const MAX_TRANSIENT_RETRIES = 2;
const MAX_RPM_RETRIES = 1;
const PRINTABLE_ASCII_REGEX = /^[\x21-\x7E]+$/;

export interface GeminiRestClientOptions {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowImpl?: () => number;
  randomImpl?: () => number;
  listTimeoutMs?: number;
  countTimeoutMs?: number;
  generateTimeoutMs?: number;
}

interface RawGeminiPart {
  text?: string;
  thought?: boolean;
}

interface RawGeminiCandidate {
  content?: {
    role?: string;
    parts?: RawGeminiPart[];
  };
  finishReason?: string;
}

interface RawGenerateContentResponse {
  candidates?: RawGeminiCandidate[];
  promptFeedback?: {
    blockReason?: string;
  };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
}

interface RawListModelsResponse {
  models?: RawGeminiApiModel[];
  nextPageToken?: string;
}

interface RawCountTokensResponse {
  totalTokens?: number;
}

function defaultAbortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createTimedAbortController(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void; wasTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timed out', 'TimeoutError'));
  }, timeoutMs);

  const cleanup = () => {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
  };

  return {
    signal: controller.signal,
    cleanup,
    wasTimeout: () => timedOut,
  };
}

/**
 * Converts a standard JSON Schema (`responseJsonSchema`) into Gemini's legacy OpenAPI 3.0
 * subset (`responseSchema`): uppercases `type`, strips `additionalProperties`.
 */
export function convertJsonSchemaToLegacyOpenApi(
  node: unknown,
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => convertJsonSchemaToLegacyOpenApi(item));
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
        propsOut[pKey] = convertJsonSchemaToLegacyOpenApi(pVal);
      }
      out.properties = propsOut;
    } else if (key === 'items') {
      out.items = convertJsonSchemaToLegacyOpenApi(val);
    } else {
      out[key] = val;
    }
  }

  return out;
}

function assertValidHeaderKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed || !PRINTABLE_ASCII_REGEX.test(trimmed)) {
    throw new AiProviderException({
      code: 'INVALID_API_KEY',
      httpStatus: null,
      apiStatus: 'INVALID_API_KEY_FORMAT',
      message: 'Gemini API key contains invalid whitespace or non-ASCII characters.',
      retryable: false,
    });
  }
  return trimmed;
}

function resolveThinkingEffort(
  model: GeminiModelInfo,
  requested?: ThinkingEffortPreset,
): ThinkingEffortPreset {
  if (
    requested &&
    model.supportedThinkingLevels.includes(requested)
  ) {
    return requested;
  }
  return model.defaultThinkingEffort;
}

function mapEffortToLegacyBudget(effort: ThinkingEffortPreset): number {
  switch (effort) {
    case 'minimal':
      return 0;
    case 'low':
      return 1_024;
    case 'medium':
      return 2_048;
    case 'high':
      return 8_192;
  }
}

function nextFallbackSchemaMode(
  current: StructuredJsonSupport,
): StructuredJsonSupport | null {
  if (current === 'response_json_schema') return 'response_schema';
  if (current === 'response_schema') return 'prompt_only';
  return null;
}

/**
 * Direct-browser REST adapter for Google Gemini Developer API (`v1beta`).
 * Transmits API key strictly in the `x-goog-api-key` header (never in URL query parameters).
 */
export class GeminiRestClient implements ILlmProviderPort {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly nowImpl: () => number;
  private readonly randomImpl: () => number;
  private readonly listTimeoutMs: number;
  private readonly countTimeoutMs: number;
  private readonly generateTimeoutMs: number;

  constructor(options: GeminiRestClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.sleepImpl = options.sleepImpl ?? defaultAbortableSleep;
    this.nowImpl = options.nowImpl ?? (() => Date.now());
    this.randomImpl = options.randomImpl ?? (() => Math.random());
    this.listTimeoutMs = options.listTimeoutMs ?? LIST_MODELS_TIMEOUT_MS;
    this.countTimeoutMs = options.countTimeoutMs ?? COUNT_TOKENS_TIMEOUT_MS;
    this.generateTimeoutMs = options.generateTimeoutMs ?? GENERATE_TIMEOUT_MS;
  }

  async listModels(apiKey: string, signal?: AbortSignal): Promise<GeminiModelInfo[]> {
    const cleanKey = assertValidHeaderKey(apiKey);
    const allRawModels: RawGeminiApiModel[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_LIST_MODELS_PAGES; page++) {
      const params = new URLSearchParams({ pageSize: '100' });
      if (pageToken) {
        params.set('pageToken', pageToken);
      }

      const url = `${this.baseUrl}/models?${params.toString()}`;
      const data = await this.executeJsonFetch<RawListModelsResponse>(
        url,
        {
          method: 'GET',
          headers: {
            'x-goog-api-key': cleanKey,
          },
        },
        this.listTimeoutMs,
        cleanKey,
        signal,
      );

      if (Array.isArray(data.models)) {
        allRawModels.push(...data.models);
      }

      if (!data.nextPageToken) {
        break;
      }
      pageToken = data.nextPageToken;
    }

    return classifyAndRankGeminiModels(allRawModels);
  }

  async countTokens(
    apiKey: string,
    modelId: string,
    systemInstruction: string,
    userPrompt: string,
    signal?: AbortSignal,
  ): Promise<{ totalTokens: number }> {
    const cleanKey = assertValidHeaderKey(apiKey);
    const normId = normalizeGeminiModelId(modelId);
    const url = `${this.baseUrl}/models/${encodeURIComponent(normId)}:countTokens`;

    const payload = {
      generateContentRequest: {
        model: `models/${normId}`,
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
      },
    };

    const data = await this.executeJsonFetch<RawCountTokensResponse>(
      url,
      {
        method: 'POST',
        headers: {
          'x-goog-api-key': cleanKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
      this.countTimeoutMs,
      cleanKey,
      signal,
    );

    const totalTokens =
      typeof data.totalTokens === 'number' && Number.isFinite(data.totalTokens)
        ? Math.max(0, Math.ceil(data.totalTokens))
        : 0;

    return { totalTokens };
  }

  async generateStructuredJson(
    apiKey: string,
    request: LlmGenerateRequest,
  ): Promise<LlmGenerateResponse> {
    const cleanKey = assertValidHeaderKey(apiKey);
    const normId = normalizeGeminiModelId(request.model.id);
    const url = `${this.baseUrl}/models/${encodeURIComponent(normId)}:generateContent`;

    let activeSchemaMode: StructuredJsonSupport = request.model.structuredJsonSupport;
    let schemaFallbackUsed = false;
    let transientRetries = 0;
    let rpmRetries = 0;
    const startedAt = this.nowImpl();

    while (true) {
      const body = this.buildGeneratePayload(request, activeSchemaMode);

      try {
        const raw = await this.executeJsonFetch<RawGenerateContentResponse>(
          url,
          {
            method: 'POST',
            headers: {
              'x-goog-api-key': cleanKey,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
          },
          this.generateTimeoutMs,
          cleanKey,
          request.signal,
        );

        return this.parseGenerateResponse(
          raw,
          normId,
          this.nowImpl() - startedAt,
          schemaFallbackUsed,
        );
      } catch (err) {
        if (!isAiProviderException(err)) {
          throw err;
        }

        const details = err.details;

        // 1. User abort: propagate immediately
        if (details.code === 'USER_ABORTED') {
          throw err;
        }

        // 2. Schema rejected: degrade compatibility mode once (response_json_schema -> response_schema -> prompt_only)
        if (details.code === 'SCHEMA_REJECTED' && !schemaFallbackUsed) {
          const fallback = nextFallbackSchemaMode(activeSchemaMode);
          if (fallback) {
            activeSchemaMode = fallback;
            schemaFallbackUsed = true;
            continue;
          }
        }

        // 3. Short RPM cooldown (<= 15s): max 1 retry after server-specified retryAfterMs + jitter
        if (
          details.code === 'QUOTA_RPM_EXCEEDED' &&
          details.retryable &&
          details.retryAfterMs !== undefined &&
          rpmRetries < MAX_RPM_RETRIES
        ) {
          rpmRetries++;
          const jitterMs = 250 + Math.floor(this.randomImpl() * 500);
          const waitMs = details.retryAfterMs + jitterMs;
          request.onRetryWait?.({
            attempt: rpmRetries,
            waitMs,
            reason: 'QUOTA_RPM_EXCEEDED',
          });
          await this.sleepOrThrowAbort(waitMs, request.signal, cleanKey);
          continue;
        }

        // 4. Transient 5xx or network error: up to 2 decorrelated exponential backoff retries
        if (
          (details.code === 'TRANSIENT_SERVER_ERROR' || details.code === 'NETWORK_ERROR') &&
          transientRetries < MAX_TRANSIENT_RETRIES
        ) {
          const baseBackoff = Math.min(12_000, 1_500 * 2 ** transientRetries);
          const jitterMs = Math.floor(this.randomImpl() * 600);
          const waitMs = baseBackoff + jitterMs;
          transientRetries++;
          request.onRetryWait?.({
            attempt: transientRetries,
            waitMs,
            reason: details.code,
          });
          await this.sleepOrThrowAbort(waitMs, request.signal, cleanKey);
          continue;
        }

        // 5. All non-retryable errors (limit:0, RPD, TPM, auth, geo, MAX_TOKENS, safety) propagate directly
        throw err;
      }
    }
  }

  private buildGeneratePayload(
    request: LlmGenerateRequest,
    schemaMode: StructuredJsonSupport,
  ): Record<string, unknown> {
    const { model } = request;
    const defaultCap = model.thinkingProtocol === 'none' ? 8_192 : 16_384;
    const maxOutputTokens = Math.min(
      model.outputTokenLimit,
      request.maxOutputTokens ?? defaultCap,
    );

    const generationConfig: Record<string, unknown> = {
      maxOutputTokens,
    };

    if (schemaMode === 'response_json_schema') {
      generationConfig.responseMimeType = 'application/json';
      generationConfig.responseJsonSchema = request.responseJsonSchema;
    } else if (schemaMode === 'response_schema') {
      generationConfig.responseMimeType = 'application/json';
      generationConfig.responseSchema = convertJsonSchemaToLegacyOpenApi(
        request.responseJsonSchema,
      );
    }

    if (model.thinkingProtocol === 'thinking_level') {
      const effort = resolveThinkingEffort(model, request.thinkingEffort);
      generationConfig.thinkingConfig = {
        thinkingLevel: effort,
        ...(request.includeThoughtSummary ? { includeThoughts: true } : {}),
      };
      // Omit temperature on Gemini 3/4 thinking models per Google recommendations.
    } else if (model.thinkingProtocol === 'thinking_budget') {
      const effort = resolveThinkingEffort(model, request.thinkingEffort);
      generationConfig.temperature = 0.1;
      generationConfig.thinkingConfig = {
        thinkingBudget: mapEffortToLegacyBudget(effort),
        ...(request.includeThoughtSummary ? { includeThoughts: true } : {}),
      };
    } else {
      generationConfig.temperature = 0.1;
    }

    return {
      systemInstruction: {
        parts: [{ text: request.systemInstruction }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: request.userPrompt }],
        },
      ],
      generationConfig,
    };
  }

  private parseGenerateResponse(
    raw: RawGenerateContentResponse,
    modelId: string,
    latencyMs: number,
    schemaFallbackUsed: boolean,
  ): LlmGenerateResponse {
    const blockReason = raw.promptFeedback?.blockReason ?? null;
    const candidate = raw.candidates?.[0];
    const finishReason = candidate?.finishReason ?? 'STOP';

    const finishErr = classifyFinishReasonError(finishReason, blockReason);
    if (finishErr) {
      throw new AiProviderException(finishErr);
    }

    const parts = candidate?.content?.parts ?? [];
    const thoughtChunks: string[] = [];
    const outputChunks: string[] = [];

    for (const part of parts) {
      if (typeof part.text !== 'string') continue;
      if (part.thought === true) {
        thoughtChunks.push(part.text);
      } else {
        outputChunks.push(part.text);
      }
    }

    const rawJsonText = outputChunks.join('');
    const thoughtSummary = thoughtChunks.length > 0 ? thoughtChunks.join('\n').trim() : null;

    const usageMeta = raw.usageMetadata;
    const usage: LlmTokenUsage = {
      promptTokenCount: usageMeta?.promptTokenCount ?? 0,
      candidatesTokenCount: usageMeta?.candidatesTokenCount ?? 0,
      thoughtsTokenCount: usageMeta?.thoughtsTokenCount ?? 0,
      totalTokenCount: usageMeta?.totalTokenCount ?? 0,
    };

    return {
      rawJsonText,
      thoughtSummary,
      finishReason,
      usage,
      latencyMs: Math.max(0, latencyMs),
      modelId,
      schemaCompatibilityFallbackUsed: schemaFallbackUsed,
    };
  }

  private async sleepOrThrowAbort(
    ms: number,
    signal: AbortSignal | undefined,
    activeSecret: string,
  ): Promise<void> {
    try {
      await this.sleepImpl(ms, signal);
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw new AiProviderException(
          createTransportProviderError('USER_ABORTED', 'Request cancelled by user.', activeSecret),
        );
      }
      throw err;
    }
  }

  private async executeJsonFetch<T>(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    activeSecret: string,
    userSignal?: AbortSignal,
  ): Promise<T> {
    if (userSignal?.aborted) {
      throw new AiProviderException(
        createTransportProviderError('USER_ABORTED', 'Request cancelled by user.', activeSecret),
      );
    }

    const timed = createTimedAbortController(timeoutMs, userSignal);

    try {
      const response = await this.fetchImpl(url, {
        ...init,
        signal: timed.signal,
      });

      const bodyText = await response.text();

      if (!response.ok) {
        const retryAfterHeader = response.headers?.get?.('Retry-After') ?? null;
        const classified = classifyGeminiHttpError({
          httpStatus: response.status,
          bodyText,
          retryAfterHeader,
          activeSecret,
        });
        throw new AiProviderException(classified);
      }

      try {
        return JSON.parse(bodyText) as T;
      } catch {
        throw new AiProviderException({
          code: 'UNKNOWN_PROVIDER_ERROR',
          httpStatus: response.status,
          apiStatus: 'INVALID_RESPONSE_ENVELOPE',
          message: 'Gemini API returned a non-JSON response envelope.',
          retryable: false,
        });
      }
    } catch (err) {
      if (isAiProviderException(err)) {
        throw err;
      }

      if (userSignal?.aborted) {
        throw new AiProviderException(
          createTransportProviderError('USER_ABORTED', 'Request cancelled by user.', activeSecret),
        );
      }

      if (timed.wasTimeout()) {
        throw new AiProviderException(
          createTransportProviderError(
            'NETWORK_ERROR',
            `Request to Gemini API timed out after ${Math.round(timeoutMs / 1000)}s.`,
            activeSecret,
          ),
        );
      }

      const rawMsg = err instanceof Error ? err.message : 'Network error communicating with Gemini API.';
      throw new AiProviderException(
        createTransportProviderError('NETWORK_ERROR', rawMsg, activeSecret),
      );
    } finally {
      timed.cleanup();
    }
  }
}