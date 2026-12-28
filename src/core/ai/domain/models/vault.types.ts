export type KeyStorageMode =
  | 'encrypted_device'
  | 'encrypted_passphrase'
  | 'ram_only';

export type KeyValidationStatus =
  | 'untested'
  | 'valid'
  | 'invalid'
  | 'corrupted_unreadable';

export interface GeminiKeyMeta {
  id: string;
  label: string;
  /** Cleartext masked display string, e.g. 'AIza••••9xQp'. */
  maskedKey: string;
  storageMode: KeyStorageMode;
  /** Shared quota scope ID; defaults to key `id` unless user links keys from the same GCP project. */
  projectGroupId: string;
  createdAt: number;
  lastValidatedAt: number | null;
  lastValidationStatus: KeyValidationStatus;
}

export interface EncryptedKeyRecord extends GeminiKeyMeta {
  /** Base64-encoded 12-byte AES-GCM IV. */
  ivBase64: string;
  /** Base64-encoded AES-256-GCM ciphertext + 128-bit auth tag. */
  ciphertextBase64: string;
  cryptoVersion: 1;
}

export type VaultMode =
  | 'device_unlocked'
  | 'passphrase_locked'
  | 'passphrase_unlocked'
  | 'ram_only_fallback';

export interface VaultStatus {
  mode: VaultMode;
  webCryptoAvailable: boolean;
  hasPassphraseProtection: boolean;
  keyCount: number;
}

export interface SaveGeminiKeyInput {
  label: string;
  rawSecret: string;
  storageMode: KeyStorageMode;
  projectGroupId?: string;
}