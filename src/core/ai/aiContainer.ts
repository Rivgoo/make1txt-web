import { dbService } from '@/core/services/DatabaseService';
import type { IAiSessionRepoPort } from './domain/ports/IAiSessionRepoPort';
import type { IKeyVaultPort } from './domain/ports/IKeyVaultPort';
import type { ILlmProviderPort } from './domain/ports/ILlmProviderPort';
import type { IQuotaLedgerPort } from './domain/ports/IQuotaLedgerPort';
import { BuildStructureSnapshotUseCase } from './application/BuildStructureSnapshotUseCase';
import { DiscoverGeminiModelsUseCase } from './application/DiscoverGeminiModelsUseCase';
import { ManageKeyVaultUseCase } from './application/ManageKeyVaultUseCase';
import { ResolveDiscrepancyUseCase } from './application/ResolveDiscrepancyUseCase';
import { RunAiContextFilterUseCase } from './application/RunAiContextFilterUseCase';
import { CSharpMetaCache } from './infrastructure/cache/CSharpMetaCache';
import { WebCryptoKeyVault } from './infrastructure/crypto/WebCryptoKeyVault';
import { GeminiRestClient } from './infrastructure/gemini/GeminiRestClient';
import { IndexedDbAiSessionRepo } from './infrastructure/storage/IndexedDbAiSessionRepo';
import { IndexedDbQuotaLedgerRepo } from './infrastructure/storage/IndexedDbQuotaLedgerRepo';

/**
 * Clean Architecture Composition Root contract wiring all Layer 1 Ports,
 * Layer 2 Application Use Cases, and Layer 3B Infrastructure Adapters.
 */
export interface AiSubsystemContainer {
  readonly keyVault: IKeyVaultPort;
  readonly llmProvider: ILlmProviderPort;
  readonly quotaLedgerRepo: IQuotaLedgerPort;
  readonly sessionRepo: IAiSessionRepoPort;
  readonly csharpMetaCache: CSharpMetaCache;
  readonly manageKeyVault: ManageKeyVaultUseCase;
  readonly discoverModels: DiscoverGeminiModelsUseCase;
  readonly buildSnapshot: BuildStructureSnapshotUseCase;
  readonly resolveDiscrepancy: ResolveDiscrepancyUseCase;
  readonly runContextFilter: RunAiContextFilterUseCase;
}

export function createDefaultAiContainer(): AiSubsystemContainer {
  const keyVault = new WebCryptoKeyVault({ db: dbService });
  const llmProvider = new GeminiRestClient();
  const quotaLedgerRepo = new IndexedDbQuotaLedgerRepo(dbService);
  const sessionRepo = new IndexedDbAiSessionRepo({ db: dbService });
  const csharpMetaCache = new CSharpMetaCache();

  const manageKeyVault = new ManageKeyVaultUseCase(keyVault, llmProvider);
  const discoverModels = new DiscoverGeminiModelsUseCase(
    keyVault,
    llmProvider,
    quotaLedgerRepo,
  );
  const buildSnapshot = new BuildStructureSnapshotUseCase(csharpMetaCache);
  const resolveDiscrepancy = new ResolveDiscrepancyUseCase();
  const runContextFilter = new RunAiContextFilterUseCase({
    keyVault,
    llmProvider,
    quotaLedgerRepo,
    sessionRepo,
    buildSnapshot,
  });

  return {
    keyVault,
    llmProvider,
    quotaLedgerRepo,
    sessionRepo,
    csharpMetaCache,
    manageKeyVault,
    discoverModels,
    buildSnapshot,
    resolveDiscrepancy,
    runContextFilter,
  };
}

let activeContainer: AiSubsystemContainer | null = null;

export function getAiContainer(): AiSubsystemContainer {
  if (!activeContainer) {
    activeContainer = createDefaultAiContainer();
  }
  return activeContainer;
}

/**
 * Test seam allowing Vitest integration suites to swap concrete ports or use cases cleanly.
 */
export function overrideAiContainerForTests(
  overrides: Partial<AiSubsystemContainer>,
): AiSubsystemContainer {
  const base = getAiContainer();
  activeContainer = {
    ...base,
    ...overrides,
  };
  return activeContainer;
}

export function resetAiContainer(): void {
  activeContainer = null;
}