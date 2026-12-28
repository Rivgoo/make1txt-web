import { describe, it, expect } from 'vitest';
import {
  classifyFinishReasonError,
  classifyGeminiHttpError,
  parseProtoDurationMs,
  scrubApiSecrets,
} from '@/core/ai/domain/gemini/GeminiErrorClassifier';

describe('GeminiErrorClassifier — RPC 429 Decoding, FinishReason & Secret Scrubbing', () => {
  it('decodes 429 PAID_ONLY_MODEL_LIMIT_ZERO (quotaValue === "0") as non-retryable', () => {
    const body = JSON.stringify({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [
              {
                quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
                quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
                quotaDimensions: { model: 'gemini-4-neon' },
                quotaValue: '0',
              },
            ],
          },
        ],
      },
    });

    const err = classifyGeminiHttpError({ httpStatus: 429, bodyText: body });
    expect(err.code).toBe('PAID_ONLY_MODEL_LIMIT_ZERO');
    expect(err.retryable).toBe(false);
    expect(err.violation?.quotaValue).toBe(0);
    expect(err.violation?.model).toBe('gemini-4-neon');
  });

  it('decodes 429 QUOTA_RPD_EXHAUSTED with authoritative daily limit', () => {
    const body = JSON.stringify({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'You exceeded your current quota.',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [
              {
                quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
                quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
                quotaDimensions: { model: 'gemini-3.8-flash' },
                quotaValue: '20',
              },
            ],
          },
          {
            '@type': 'type.googleapis.com/google.rpc.RetryInfo',
            retryDelay: '27.966937085s',
          },
        ],
      },
    });

    const err = classifyGeminiHttpError({ httpStatus: 429, bodyText: body });
    expect(err.code).toBe('QUOTA_RPD_EXHAUSTED');
    expect(err.retryable).toBe(false);
    expect(err.violation?.quotaValue).toBe(20);
    expect(err.retryAfterMs).toBe(27_967);
  });

  it('decodes 429 QUOTA_TPM_EXCEEDED and QUOTA_RPM_EXCEEDED with retry window threshold', () => {
    const tpmBody = JSON.stringify({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'Input tokens per minute exceeded.',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [
              {
                quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_input_token_count',
                quotaId: 'GenerateContentInputTokensPerModelPerMinute-FreeTier',
                quotaValue: '125000',
              },
            ],
          },
          {
            '@type': 'type.googleapis.com/google.rpc.RetryInfo',
            retryDelay: '8.2s',
          },
        ],
      },
    });

    const tpmErr = classifyGeminiHttpError({ httpStatus: 429, bodyText: tpmBody });
    expect(tpmErr.code).toBe('QUOTA_TPM_EXCEEDED');
    expect(tpmErr.retryable).toBe(false);
    expect(tpmErr.violation?.quotaValue).toBe(125_000);

    const shortRpmBody = JSON.stringify({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'Requests per minute limit reached.',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [
              {
                quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
                quotaValue: '5',
              },
            ],
          },
          {
            '@type': 'type.googleapis.com/google.rpc.RetryInfo',
            retryDelay: '12.4s',
          },
        ],
      },
    });

    const rpmShort = classifyGeminiHttpError({ httpStatus: 429, bodyText: shortRpmBody });
    expect(rpmShort.code).toBe('QUOTA_RPM_EXCEEDED');
    expect(rpmShort.retryable).toBe(true);
    expect(rpmShort.retryAfterMs).toBe(12_400);

    const rpmLong = classifyGeminiHttpError({
      httpStatus: 429,
      bodyText: shortRpmBody.replace('12.4s', '42s'),
    });
    expect(rpmLong.code).toBe('QUOTA_RPM_EXCEEDED');
    expect(rpmLong.retryable).toBe(false);
    expect(rpmLong.retryAfterMs).toBe(42_000);
  });

  it('classifies auth, geo, schema, context, 503, and finishReason errors cleanly', () => {
    expect(
      classifyGeminiHttpError({
        httpStatus: 400,
        bodyText: JSON.stringify({
          error: {
            status: 'INVALID_ARGUMENT',
            message: 'API key not valid. Please pass a valid API key.',
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }],
          },
        }),
      }).code,
    ).toBe('INVALID_API_KEY');

    expect(
      classifyGeminiHttpError({
        httpStatus: 400,
        bodyText: JSON.stringify({
          error: {
            status: 'FAILED_PRECONDITION',
            message: 'User location is not supported for the API use.',
          },
        }),
      }).code,
    ).toBe('GEO_UNAVAILABLE');

    expect(
      classifyGeminiHttpError({
        httpStatus: 400,
        bodyText: JSON.stringify({
          error: {
            status: 'INVALID_ARGUMENT',
            message: 'The specified responseJsonSchema produces too many states for serving.',
          },
        }),
      }),
    ).toMatchObject({ code: 'SCHEMA_REJECTED', retryable: true });

    expect(
      classifyGeminiHttpError({ httpStatus: 503, bodyText: '{"error":{"status":"UNAVAILABLE"}}' }),
    ).toMatchObject({ code: 'TRANSIENT_SERVER_ERROR', retryable: true });

    expect(classifyFinishReasonError('STOP')).toBeNull();
    expect(classifyFinishReasonError('MAX_TOKENS')?.code).toBe('TRUNCATED_MAX_TOKENS');
    expect(classifyFinishReasonError('SAFETY')?.code).toBe('SAFETY_OR_POLICY_BLOCK');
    expect(classifyFinishReasonError('STOP', 'PROHIBITED_CONTENT')?.code).toBe(
      'SAFETY_OR_POLICY_BLOCK',
    );
  });

  it('scrubs Google API keys and arbitrary active secrets from error diagnostics', () => {
    const fakeKey = 'AIzaSyD9876543210abcdefghijklmnopQRSTUV';
    const raw = `Request failed with key=${fakeKey} and custom_secret_token_xyz`;
    const scrubbed = scrubApiSecrets(raw, 'custom_secret_token_xyz');

    expect(scrubbed).not.toContain(fakeKey);
    expect(scrubbed).not.toContain('custom_secret_token_xyz');
    expect(scrubbed).toContain('AIza••••[REDACTED]');
    expect(scrubbed).toContain('[REDACTED_KEY]');

    expect(parseProtoDurationMs('500ms')).toBe(500);
    expect(parseProtoDurationMs('12.4s')).toBe(12_400);
    expect(parseProtoDurationMs('15')).toBe(15_000);
    expect(parseProtoDurationMs('invalid')).toBeUndefined();
  });
});