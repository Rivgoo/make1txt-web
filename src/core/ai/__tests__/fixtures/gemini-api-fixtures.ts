export const LIST_MODELS_PAGE_1 = {
  models: [
    {
      name: 'models/gemini-embedding-001',
      displayName: 'Gemini Embedding 001',
      supportedGenerationMethods: ['embedContent'],
      inputTokenLimit: 2048,
    },
    {
      name: 'models/gemini-3.8-flash',
      displayName: 'Gemini 3.8 Flash',
      description: 'Fast, balanced free-tier workhorse.',
      supportedGenerationMethods: ['generateContent', 'countTokens'],
      inputTokenLimit: 1_048_576,
      outputTokenLimit: 65_536,
    },
    {
      name: 'models/gemini-4-neon',
      displayName: 'Gemini 4 Neon',
      description: 'Paid-tier frontier model.',
      supportedGenerationMethods: ['generateContent', 'countTokens'],
      inputTokenLimit: 1_048_576,
      outputTokenLimit: 65_536,
    },
  ],
  nextPageToken: 'page-2-token',
};

export const LIST_MODELS_PAGE_2 = {
  models: [
    {
      name: 'models/gemini-3.5-flash-lite',
      displayName: 'Gemini 3.5 Flash-Lite',
      description: 'High-RPD free-tier model.',
      supportedGenerationMethods: ['generateContent', 'countTokens'],
      inputTokenLimit: 1_048_576,
      outputTokenLimit: 65_536,
    },
    {
      name: 'models/gemma-4-27b-it',
      displayName: 'Gemma 4 27B IT',
      description: 'Open-weight model.',
      supportedGenerationMethods: ['generateContent'],
      inputTokenLimit: 131_072,
      outputTokenLimit: 8_192,
    },
  ],
};

export const COUNT_TOKENS_SUCCESS = {
  totalTokens: 10_412,
};

export const SAMPLE_CURATION_JSON = JSON.stringify({
  strategy_summary: 'Excluded unrelated Audio and UI modules.',
  polarity: 'exclude_list',
  primary_targets: [
    {
      path: 'Assets/_Project/Scripts/Code/Base/Core/Gameplay/Audio',
      reason: 'Audio unrelated to hydrology',
    },
  ],
  exceptions: [],
  review_candidates: [
    {
      path: 'Assets/_Project/Scripts/Code/World/Native/Terrain/Macro',
      leaning: 'likely_keep',
      reason: 'Macro terrain feeds hydrology DEM',
    },
  ],
});

export const GENERATE_SUCCESS_WITH_THOUGHTS = {
  candidates: [
    {
      content: {
        role: 'model',
        parts: [
          {
            text: 'Analyzing repository layers: Hydrology lives under World/*/Hydrology...',
            thought: true,
          },
          {
            text: SAMPLE_CURATION_JSON,
          },
        ],
      },
      finishReason: 'STOP',
    },
  ],
  usageMetadata: {
    promptTokenCount: 10_822,
    candidatesTokenCount: 210,
    thoughtsTokenCount: 840,
    totalTokenCount: 11_872,
  },
};

export const GENERATE_FINISH_MAX_TOKENS = {
  candidates: [
    {
      content: {
        role: 'model',
        parts: [{ text: '{"strategy_summary":"trunc' }],
      },
      finishReason: 'MAX_TOKENS',
    },
  ],
  usageMetadata: {
    promptTokenCount: 12_000,
    candidatesTokenCount: 20,
    thoughtsTokenCount: 16_364,
    totalTokenCount: 28_384,
  },
};

export const GENERATE_FINISH_SAFETY = {
  candidates: [
    {
      finishReason: 'SAFETY',
    },
  ],
};

export const ERROR_429_LIMIT_ZERO = {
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
};

export const ERROR_429_RPD = {
  error: {
    code: 429,
    status: 'RESOURCE_EXHAUSTED',
    message: 'Daily free tier quota exhausted.',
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
    ],
  },
};

export const ERROR_429_TPM = {
  error: {
    code: 429,
    status: 'RESOURCE_EXHAUSTED',
    message: 'Input tokens per minute limit exceeded.',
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
    ],
  },
};

export const ERROR_429_RPM_SHORT = {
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
        retryDelay: '4.5s',
      },
    ],
  },
};

export const ERROR_400_SCHEMA_REJECTED = {
  error: {
    code: 400,
    status: 'INVALID_ARGUMENT',
    message: 'Invalid JSON payload: unknown field responseJsonSchema.',
  },
};

export const ERROR_401_INVALID_KEY = {
  error: {
    code: 401,
    status: 'UNAUTHENTICATED',
    message: 'API key not valid. Please pass a valid API key.',
    details: [
      {
        '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
        reason: 'API_KEY_INVALID',
      },
    ],
  },
};

export const ERROR_503_UNAVAILABLE = {
  error: {
    code: 503,
    status: 'UNAVAILABLE',
    message: 'The service is currently unavailable.',
  },
};