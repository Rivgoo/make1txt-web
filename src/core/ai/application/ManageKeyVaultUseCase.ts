import type { AiProviderError, GeminiModelInfo } from '../domain/models/gemini.types';
import type {
  GeminiKeyMeta,
  SaveGeminiKeyInput,
  VaultStatus,
} from '../domain/models/vault.types';
import type { IKeyVaultPort } from '../domain/ports/IKeyVaultPort';
import type { ILlmProviderPort } from '../domain/ports/ILlmProviderPort';
import { isAiProviderException } from '../domain/gemini/GeminiErrorClassifier';

export interface VaultBootstrapSnapshot {
  vaultStatus: VaultStatus;
  keys: GeminiKeyMeta[];
  activeKeyId: string | null;
  selectedModelId: string | null;
  hasAcceptedPrivacyConsent: boolean;
}

export interface KeyTestResult {
  valid: boolean;
  keyMeta: GeminiKeyMeta | null;
  models: GeminiModelInfo[];
  error: AiProviderError | null;
}

export interface SaveAndTestKeyResult {
  keyMeta: GeminiKeyMeta;
  valid: boolean;
  models: GeminiModelInfo[];
  error: AiProviderError | null;
}

/**
 * Application use case orchestrating BYOK key lifecycle, liveness testing via
 * zero-quota `GET /v1beta/models`, vault locking, and privacy consent persistence.
 */
export class ManageKeyVaultUseCase {
  private readonly keyVault: IKeyVaultPort;
  private readonly llmProvider: ILlmProviderPort;

  constructor(keyVault: IKeyVaultPort, llmProvider: ILlmProviderPort) {
    this.keyVault = keyVault;
    this.llmProvider = llmProvider;
  }

  async initialize(): Promise<VaultBootstrapSnapshot> {
    const vaultStatus = await this.keyVault.initialize();
    const [keys, storedActiveKeyId, selectedModelId, hasAcceptedPrivacyConsent] =
      await Promise.all([
        this.keyVault.listKeys(),
        this.keyVault.getActiveKeyId(),
        this.keyVault.getSelectedModelId(),
        this.keyVault.getPrivacyConsentAccepted(),
      ]);

    const activeKeyId =
      storedActiveKeyId && keys.some((k) => k.id === storedActiveKeyId)
        ? storedActiveKeyId
        : (keys[0]?.id ?? null);

    return {
      vaultStatus,
      keys,
      activeKeyId,
      selectedModelId,
      hasAcceptedPrivacyConsent,
    };
  }

  async addAndValidateKey(
    input: SaveGeminiKeyInput,
    signal?: AbortSignal,
  ): Promise<SaveAndTestKeyResult> {
    const saved = await this.keyVault.saveKey(input);
    await this.keyVault.setActiveKeyId(saved.id);

    const testResult = await this.testKey(saved.id, signal);
    return {
      keyMeta: testResult.keyMeta ?? saved,
      valid: testResult.valid,
      models: testResult.models,
      error: testResult.error,
    };
  }

  async testKey(keyId: string, signal?: AbortSignal): Promise<KeyTestResult> {
    const secret = await this.keyVault.resolveSecretForExecution(keyId);

    try {
      const models = await this.llmProvider.listModels(secret, signal);
      const updated = await this.keyVault.markKeyValidationStatus(keyId, 'valid');
      return {
        valid: true,
        keyMeta: updated,
        models,
        error: null,
      };
    } catch (err) {
      if (isAiProviderException(err)) {
        const isAuthFailure =
          err.details.code === 'INVALID_API_KEY' ||
          err.details.code === 'PERMISSION_DENIED';

        const updated = isAuthFailure
          ? await this.keyVault.markKeyValidationStatus(keyId, 'invalid')
          : null;

        return {
          valid: false,
          keyMeta: updated,
          models: [],
          error: err.details,
        };
      }
      throw err;
    }
  }

  async deleteKey(keyId: string): Promise<{
    keys: GeminiKeyMeta[];
    activeKeyId: string | null;
    vaultStatus: VaultStatus;
  }> {
    await this.keyVault.deleteKey(keyId);
    const [keys, storedActive, vaultStatus] = await Promise.all([
      this.keyVault.listKeys(),
      this.keyVault.getActiveKeyId(),
      this.keyVault.getVaultStatus(),
    ]);

    const nextActive =
      storedActive && keys.some((k) => k.id === storedActive)
        ? storedActive
        : (keys[0]?.id ?? null);

    if (nextActive !== storedActive) {
      await this.keyVault.setActiveKeyId(nextActive);
    }

    return { keys, activeKeyId: nextActive, vaultStatus };
  }

  async selectKey(keyId: string | null): Promise<void> {
    await this.keyVault.setActiveKeyId(keyId);
  }

  async setSelectedModelId(modelId: string | null): Promise<void> {
    await this.keyVault.setSelectedModelId(modelId);
  }

  async acceptPrivacyConsent(): Promise<void> {
    await this.keyVault.setPrivacyConsentAccepted(true);
  }

  async setPassphraseProtection(passphrase: string): Promise<VaultStatus> {
    return this.keyVault.setPassphraseProtection(passphrase);
  }

  async unlockVault(passphrase: string): Promise<{
    unlocked: boolean;
    vaultStatus: VaultStatus;
  }> {
    const unlocked = await this.keyVault.unlockWithPassphrase(passphrase);
    const vaultStatus = await this.keyVault.getVaultStatus();
    return { unlocked, vaultStatus };
  }

  async lockVault(): Promise<VaultStatus> {
    this.keyVault.lockVault();
    return this.keyVault.getVaultStatus();
  }
}