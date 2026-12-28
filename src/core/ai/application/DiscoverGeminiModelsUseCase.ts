import type { GeminiModelInfo } from '../domain/models/gemini.types';
import type { IKeyVaultPort } from '../domain/ports/IKeyVaultPort';
import type { ILlmProviderPort } from '../domain/ports/ILlmProviderPort';
import type { IQuotaLedgerPort } from '../domain/ports/IQuotaLedgerPort';

const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

interface CachedCatalogEntry {
  models: GeminiModelInfo[];
  fetchedAt: number;
}

export interface DiscoverModelsParams {
  keyId: string;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export interface DiscoverModelsResult {
  models: GeminiModelInfo[];
  fromCache: boolean;
  fetchedAt: number;
}

export interface DiscoverGeminiModelsOptions {
  cacheTtlMs?: number;
  nowImpl?: () => number;
}

function applyObservedPaidOnlyOverlay(
  models: readonly GeminiModelInfo[],
  observedPaidIds: ReadonlySet<string>,
): GeminiModelInfo[] {
  if (observedPaidIds.size === 0) {
    return models.map((m) => ({ ...m }));
  }

  return models
    .map((m): GeminiModelInfo =>
      observedPaidIds.has(m.id)
        ? {
            ...m,
            eligibility: 'paid_only_observed',
            recommendedRank: 200,
          }
        : { ...m },
    )
    .sort((a, b) => a.recommendedRank - b.recommendedRank || a.id.localeCompare(b.id));
}

/**
 * Discovers Gemini models via `GET /v1beta/models` with a 6-hour per-key in-memory cache,
 * dynamically overlaying empirical `limit: 0` observations persisted in `IQuotaLedgerPort`.
 */
export class DiscoverGeminiModelsUseCase {
  private readonly keyVault: IKeyVaultPort;
  private readonly llmProvider: ILlmProviderPort;
  private readonly quotaLedgerRepo: IQuotaLedgerPort;
  private readonly cacheTtlMs: number;
  private readonly nowImpl: () => number;
  private readonly cache = new Map<string, CachedCatalogEntry>();

  constructor(
    keyVault: IKeyVaultPort,
    llmProvider: ILlmProviderPort,
    quotaLedgerRepo: IQuotaLedgerPort,
    options: DiscoverGeminiModelsOptions = {},
  ) {
    this.keyVault = keyVault;
    this.llmProvider = llmProvider;
    this.quotaLedgerRepo = quotaLedgerRepo;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.nowImpl = options.nowImpl ?? (() => Date.now());
  }

  async execute(params: DiscoverModelsParams): Promise<DiscoverModelsResult> {
    const { keyId, forceRefresh = false, signal } = params;
    const keys = await this.keyVault.listKeys();
    const keyMeta = keys.find((k) => k.id === keyId);
    const projectGroupId = keyMeta?.projectGroupId ?? keyId;

    const observedPaidIds =
      await this.quotaLedgerRepo.getObservedPaidOnlyModelIds(projectGroupId);

    const now = this.nowImpl();
    const cached = this.cache.get(keyId);

    if (!forceRefresh && cached && now - cached.fetchedAt < this.cacheTtlMs) {
      return {
        models: applyObservedPaidOnlyOverlay(cached.models, observedPaidIds),
        fromCache: true,
        fetchedAt: cached.fetchedAt,
      };
    }

    const secret = await this.keyVault.resolveSecretForExecution(keyId);
    const liveModels = await this.llmProvider.listModels(secret, signal);
    const fetchedAt = this.nowImpl();

    this.cache.set(keyId, { models: liveModels, fetchedAt });

    return {
      models: applyObservedPaidOnlyOverlay(liveModels, observedPaidIds),
      fromCache: false,
      fetchedAt,
    };
  }

  /**
   * Seeds cache directly (e.g., immediately after `ManageKeyVaultUseCase.testKey()` succeeds)
   * to avoid a redundant second `GET /v1beta/models` round-trip.
   */
  seedCache(keyId: string, models: GeminiModelInfo[]): void {
    this.cache.set(keyId, { models: [...models], fetchedAt: this.nowImpl() });
  }

  invalidateCache(keyId?: string): void {
    if (keyId) {
      this.cache.delete(keyId);
    } else {
      this.cache.clear();
    }
  }
}