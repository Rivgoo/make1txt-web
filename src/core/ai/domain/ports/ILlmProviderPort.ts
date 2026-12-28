import type {
  GeminiModelInfo,
  LlmGenerateRequest,
  LlmGenerateResponse,
} from '../models/gemini.types';

export interface ILlmProviderPort {
  listModels(apiKey: string, signal?: AbortSignal): Promise<GeminiModelInfo[]>;
  countTokens(
    apiKey: string,
    modelId: string,
    systemInstruction: string,
    userPrompt: string,
    signal?: AbortSignal,
  ): Promise<{ totalTokens: number }>;
  generateStructuredJson(
    apiKey: string,
    request: LlmGenerateRequest,
  ): Promise<LlmGenerateResponse>;
}