import type {
  AiProviderError,
  AiProviderErrorCode,
  QuotaViolationInfo,
} from '../models/gemini.types';

/**
 * Typed Error wrapper carrying a secret-scrubbed `AiProviderError` payload.
 */
export class AiProviderException extends Error {
  readonly details: AiProviderError;

  constructor(details: AiProviderError) {
    super(details.message);
    this.name = 'AiProviderException';
    this.details = details;
  }
}

export function isAiProviderException(err: unknown): err is AiProviderException {
  return err instanceof AiProviderException;
}

/**
 * Redacts Google API key patterns (`AIza...`) and any exact active secret string
 * before diagnostic text reaches React state, console warnings, or Inspector logs.
 */
export function scrubApiSecrets(input: string, activeSecret?: string): string {
  let out = input.replace(/AIza[0-9A-Za-z\-_]{16,80}/g, 'AIza••••[REDACTED]');
  if (activeSecret && activeSecret.length >= 8) {
    out = out.split(activeSecret).join('[REDACTED_KEY]');
  }
  return out;
}

/**
 * Parses Google Protobuf JSON Duration strings (e.g. "27.966937085s", "12s", "500ms")
 * or HTTP numeric Retry-After headers into milliseconds.
 */
export function parseProtoDurationMs(raw?: string | null): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const msMatch = trimmed.match(/^(\d+(?:\.\d+)?)ms$/i);
  if (msMatch) {
    const val = Number(msMatch[1]);
    return Number.isFinite(val) && val >= 0 ? Math.ceil(val) : undefined;
  }

  const secMatch = trimmed.match(/^(\d+(?:\.\d+)?)s$/i);
  if (secMatch) {
    const val = Number(secMatch[1]);
    return Number.isFinite(val) && val >= 0 ? Math.ceil(val * 1000) : undefined;
  }

  const plainSeconds = Number(trimmed);
  if (Number.isFinite(plainSeconds) && plainSeconds >= 0) {
    return Math.ceil(plainSeconds * 1000);
  }

  return undefined;
}

interface RawGoogleRpcDetail {
  '@type'?: string;
  reason?: string;
  retryDelay?: string;
  violations?: Array<{
    quotaMetric?: string;
    quotaId?: string;
    quotaValue?: string | number;
    quotaDimensions?: Record<string, string>;
  }>;
}

interface RawGoogleErrorEnvelope {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: RawGoogleRpcDetail[];
  };
}

function parseGoogleErrorBody(bodyText: string): {
  apiStatus: string | null;
  message: string;
  details: RawGoogleRpcDetail[];
} {
  if (!bodyText.trim()) {
    return { apiStatus: null, message: '', details: [] };
  }

  try {
    const parsed = JSON.parse(bodyText) as RawGoogleErrorEnvelope;
    if (parsed && typeof parsed === 'object' && parsed.error) {
      return {
        apiStatus: typeof parsed.error.status === 'string' ? parsed.error.status : null,
        message: typeof parsed.error.message === 'string' ? parsed.error.message : bodyText,
        details: Array.isArray(parsed.error.details) ? parsed.error.details : [],
      };
    }
  } catch {
    // Non-JSON proxy/HTML error body
  }

  return { apiStatus: null, message: bodyText.slice(0, 400), details: [] };
}

function extractQuotaViolation(
  details: readonly RawGoogleRpcDetail[],
  retryAfterHeader?: string | null,
): QuotaViolationInfo | undefined {
  let retryDelayMs: number | undefined;
  let primaryViolation: QuotaViolationInfo | undefined;

  for (const detail of details) {
    const typeStr = detail['@type'] ?? '';
    if (typeStr.includes('RetryInfo') && detail.retryDelay) {
      retryDelayMs = parseProtoDurationMs(detail.retryDelay);
    }

    if (typeStr.includes('QuotaFailure') && Array.isArray(detail.violations)) {
      for (const v of detail.violations) {
        const parsedQuotaValue =
          typeof v.quotaValue === 'number'
            ? v.quotaValue
            : typeof v.quotaValue === 'string' && v.quotaValue.trim() !== ''
              ? Number(v.quotaValue)
              : undefined;

        const candidate: QuotaViolationInfo = {
          quotaMetric: v.quotaMetric,
          quotaId: v.quotaId,
          quotaValue:
            parsedQuotaValue !== undefined && Number.isFinite(parsedQuotaValue)
              ? parsedQuotaValue
              : undefined,
          model: v.quotaDimensions?.model,
        };

        // Prioritize limit: 0 (paid-only) > PerDay > Token > first violation
        if (candidate.quotaValue === 0) {
          primaryViolation = candidate;
          break;
        }
        if (!primaryViolation) {
          primaryViolation = candidate;
        } else if (
          candidate.quotaId &&
          /PerDay|Daily/i.test(candidate.quotaId) &&
          !(primaryViolation.quotaId && /PerDay|Daily/i.test(primaryViolation.quotaId))
        ) {
          primaryViolation = candidate;
        }
      }
    }
  }

  if (retryDelayMs === undefined && retryAfterHeader) {
    retryDelayMs = parseProtoDurationMs(retryAfterHeader);
  }

  if (!primaryViolation && retryDelayMs === undefined) {
    return undefined;
  }

  return {
    ...(primaryViolation ?? {}),
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
  };
}

function hasErrorInfoReason(details: readonly RawGoogleRpcDetail[], reason: string): boolean {
  return details.some(
    (d) => (d['@type'] ?? '').includes('ErrorInfo') && d.reason === reason,
  );
}

export interface ClassifyHttpErrorInput {
  httpStatus: number;
  bodyText: string;
  retryAfterHeader?: string | null;
  activeSecret?: string;
}

/**
 * Deterministically maps a non-2xx Gemini Developer API HTTP response into a
 * typed, secret-scrubbed `AiProviderError`.
 */
export function classifyGeminiHttpError(input: ClassifyHttpErrorInput): AiProviderError {
  const { httpStatus, bodyText, retryAfterHeader, activeSecret } = input;
  const parsed = parseGoogleErrorBody(bodyText);
  const safeMessage = scrubApiSecrets(
    parsed.message || `Gemini API returned HTTP ${httpStatus}.`,
    activeSecret,
  );
  const apiStatus = parsed.apiStatus;
  const details = parsed.details;

  // 1. Authentication / Key Invalid
  if (
    httpStatus === 401 ||
    apiStatus === 'UNAUTHENTICATED' ||
    hasErrorInfoReason(details, 'API_KEY_INVALID') ||
    /api key not valid|invalid api key|api_key_invalid/i.test(safeMessage)
  ) {
    return {
      code: 'INVALID_API_KEY',
      httpStatus,
      apiStatus,
      message: safeMessage,
      retryable: false,
    };
  }

  // 2. Permission Denied (referrer restriction / API disabled)
  if (httpStatus === 403 || apiStatus === 'PERMISSION_DENIED') {
    return {
      code: 'PERMISSION_DENIED',
      httpStatus,
      apiStatus,
      message: safeMessage,
      retryable: false,
    };
  }

  // 3. Regional / Geo Unavailability
  if (
    (httpStatus === 400 || apiStatus === 'FAILED_PRECONDITION') &&
    /user location is not supported|not available in your country|region/i.test(safeMessage)
  ) {
    return {
      code: 'GEO_UNAVAILABLE',
      httpStatus,
      apiStatus,
      message: safeMessage,
      retryable: false,
    };
  }

  // 4. HTTP 429 RESOURCE_EXHAUSTED — Sub-classify Paid-Only (limit: 0) / RPD / TPM / RPM
  if (httpStatus === 429 || apiStatus === 'RESOURCE_EXHAUSTED') {
    const violation = extractQuotaViolation(details, retryAfterHeader);
    const retryAfterMs = violation?.retryDelayMs;

    if (
      violation?.quotaValue === 0 ||
      /\blimit\s*:\s*0\b/i.test(safeMessage)
    ) {
      return {
        code: 'PAID_ONLY_MODEL_LIMIT_ZERO',
        httpStatus,
        apiStatus,
        message: safeMessage,
        retryable: false,
        violation,
      };
    }

    const metricAndId = `${violation?.quotaId ?? ''} ${violation?.quotaMetric ?? ''}`;

    if (/PerDay|Daily/i.test(metricAndId) || /\bper\s+day\b/i.test(safeMessage)) {
      return {
        code: 'QUOTA_RPD_EXHAUSTED',
        httpStatus,
        apiStatus,
        message: safeMessage,
        retryable: false,
        retryAfterMs,
        violation,
      };
    }

    if (
      /Token|InputTokens|TokensPerMinute/i.test(metricAndId) ||
      /\btokens?\s+per\s+minute\b/i.test(safeMessage)
    ) {
      return {
        code: 'QUOTA_TPM_EXCEEDED',
        httpStatus,
        apiStatus,
        message: safeMessage,
        retryable: false,
        retryAfterMs,
        violation,
      };
    }

    const canAutoRetryRpm = retryAfterMs !== undefined && retryAfterMs <= 15_000;
    return {
      code: 'QUOTA_RPM_EXCEEDED',
      httpStatus,
      apiStatus,
      message: safeMessage,
      retryable: canAutoRetryRpm,
      retryAfterMs,
      violation,
    };
  }

  // 5. HTTP 400 INVALID_ARGUMENT — Context Window vs. Schema Rejection
  if (httpStatus === 400 || apiStatus === 'INVALID_ARGUMENT') {
    if (/token count|context length|exceeds the maximum number of tokens|input token limit/i.test(safeMessage)) {
      return {
        code: 'CONTEXT_LENGTH_EXCEEDED',
        httpStatus,
        apiStatus,
        message: safeMessage,
        retryable: false,
      };
    }

    if (
      /responseJsonSchema|response_json_schema|responseSchema|response_schema|schema|too many states|nesting depth|json mode is not enabled/i.test(
        safeMessage,
      )
    ) {
      return {
        code: 'SCHEMA_REJECTED',
        httpStatus,
        apiStatus,
        message: safeMessage,
        retryable: true,
      };
    }
  }

  // 6. Transient Server Errors (500, 502, 503, 504)
  if (
    httpStatus === 500 ||
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504 ||
    apiStatus === 'UNAVAILABLE' ||
    apiStatus === 'INTERNAL' ||
    apiStatus === 'DEADLINE_EXCEEDED'
  ) {
    return {
      code: 'TRANSIENT_SERVER_ERROR',
      httpStatus,
      apiStatus,
      message: safeMessage,
      retryable: true,
    };
  }

  return {
    code: 'UNKNOWN_PROVIDER_ERROR',
    httpStatus,
    apiStatus,
    message: safeMessage,
    retryable: false,
  };
}

const SAFETY_BLOCK_FINISH_REASONS = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'RECITATION',
  'BLOCKLIST',
  'SPII',
  'IMAGE_SAFETY',
  'IMAGE_PROHIBITED_CONTENT',
  'MALFORMED_FUNCTION_CALL',
]);

/**
 * Classifies logical HTTP 200 failures based on Gemini `finishReason` and `promptFeedback.blockReason`.
 * Returns `null` when generation finished normally (`STOP`).
 */
export function classifyFinishReasonError(
  finishReason?: string | null,
  promptBlockReason?: string | null,
): AiProviderError | null {
  if (promptBlockReason) {
    return {
      code: 'SAFETY_OR_POLICY_BLOCK',
      httpStatus: 200,
      apiStatus: promptBlockReason,
      message: `Request blocked by Gemini safety policy (${promptBlockReason}).`,
      retryable: false,
      finishReason: promptBlockReason,
    };
  }

  if (!finishReason || finishReason === 'STOP') {
    return null;
  }

  if (finishReason === 'MAX_TOKENS') {
    return {
      code: 'TRUNCATED_MAX_TOKENS',
      httpStatus: 200,
      apiStatus: 'MAX_TOKENS',
      message:
        'Model output hit the maxOutputTokens ceiling before completing JSON (often caused by high thinking effort).',
      retryable: false,
      finishReason,
    };
  }

  if (SAFETY_BLOCK_FINISH_REASONS.has(finishReason)) {
    return {
      code: 'SAFETY_OR_POLICY_BLOCK',
      httpStatus: 200,
      apiStatus: finishReason,
      message: `Response stopped by provider policy (${finishReason}).`,
      retryable: false,
      finishReason,
    };
  }

  return {
    code: 'UNKNOWN_PROVIDER_ERROR',
    httpStatus: 200,
    apiStatus: finishReason,
    message: `Unexpected Gemini finishReason: ${finishReason}.`,
    retryable: false,
    finishReason,
  };
}

/**
 * Helper to construct a scrubbed network or abort `AiProviderError`.
 */
export function createTransportProviderError(
  code: Extract<AiProviderErrorCode, 'USER_ABORTED' | 'NETWORK_ERROR'>,
  rawMessage: string,
  activeSecret?: string,
): AiProviderError {
  return {
    code,
    httpStatus: null,
    apiStatus: null,
    message: scrubApiSecrets(rawMessage, activeSecret),
    retryable: code === 'NETWORK_ERROR',
  };
}