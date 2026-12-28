import type {
  GeminiKeyMeta,
  KeyValidationStatus,
  SaveGeminiKeyInput,
  VaultStatus,
} from '../models/vault.types';

export interface IKeyVaultPort {
  initialize(): Promise<VaultStatus>;
  getVaultStatus(): Promise<VaultStatus>;
  listKeys(): Promise<GeminiKeyMeta[]>;
  saveKey(input: SaveGeminiKeyInput): Promise<GeminiKeyMeta>;
  deleteKey(keyId: string): Promise<void>;
  updateKeyMetadata(
    keyId: string,
    patch: Partial<Pick<GeminiKeyMeta, 'label' | 'projectGroupId' | 'lastValidatedAt' | 'lastValidationStatus'>>,
  ): Promise<GeminiKeyMeta | null>;
  resolveSecretForExecution(keyId: string): Promise<string>;
  setPassphraseProtection(passphrase: string): Promise<VaultStatus>;
  unlockWithPassphrase(passphrase: string): Promise<boolean>;
  lockVault(): void;
  getPrivacyConsentAccepted(): Promise<boolean>;
  setPrivacyConsentAccepted(accepted: boolean): Promise<void>;
  getActiveKeyId(): Promise<string | null>;
  setActiveKeyId(keyId: string | null): Promise<void>;
  getSelectedModelId(): Promise<string | null>;
  setSelectedModelId(modelId: string | null): Promise<void>;
  markKeyValidationStatus(
    keyId: string,
    status: KeyValidationStatus,
    validatedAt?: number,
  ): Promise<GeminiKeyMeta | null>;
}