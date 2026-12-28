import {
  DB_STORES,
  DatabaseService,
  dbService,
  idbRequestToPromise,
} from '@/core/services/DatabaseService';
import type {
  EncryptedKeyRecord,
  GeminiKeyMeta,
  KeyStorageMode,
  KeyValidationStatus,
  SaveGeminiKeyInput,
  VaultMode,
  VaultStatus,
} from '../../domain/models/vault.types';
import type { IKeyVaultPort } from '../../domain/ports/IKeyVaultPort';

export const DEFAULT_PBKDF2_ITERATIONS = 600_000;

const META_ID_DEVICE_KEY = 'device_master_key';
const META_ID_PASSPHRASE_CONFIG = 'passphrase_config';
const META_ID_PRIVACY_CONSENT = 'privacy_consent_v1';
const META_ID_VAULT_PREFS = 'vault_prefs';

const VAULT_CANARY_PLAINTEXT = 'make1txt-vault-canary-v1';
const VAULT_CANARY_AAD = 'make1txt:vault-canary:v1';
const KEY_RECORD_AAD_PREFIX = 'make1txt:ai-key:v1:';
const PRINTABLE_ASCII_REGEX = /^[\x21-\x7E]+$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

interface DeviceMasterKeyMetaRecord {
  id: typeof META_ID_DEVICE_KEY;
  key: CryptoKey;
  createdAt: number;
}

interface PassphraseConfigMetaRecord {
  id: typeof META_ID_PASSPHRASE_CONFIG;
  saltBase64: string;
  iterations: number;
  canaryIvBase64: string;
  canaryCiphertextBase64: string;
  updatedAt: number;
}

interface PrivacyConsentMetaRecord {
  id: typeof META_ID_PRIVACY_CONSENT;
  accepted: boolean;
  acceptedAt: number;
}

interface VaultPrefsMetaRecord {
  id: typeof META_ID_VAULT_PREFS;
  activeKeyId: string | null;
  selectedModelId: string | null;
}

export interface WebCryptoKeyVaultOptions {
  db?: DatabaseService;
  /** Override SubtleCrypto (pass `null` in tests to simulate insecure HTTP LAN fallback). */
  subtle?: SubtleCrypto | null;
  getRandomValues?: <T extends ArrayBufferView>(array: T) => T;
  pbkdf2Iterations?: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toExactArrayBufferBytes(view: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(view.byteLength));
  copy.set(view);
  return copy;
}

/**
 * Sanitizes a user-pasted Gemini API key (trims whitespace/newlines & wrapping straight quotes)
 * and verifies printable ASCII format before cryptographic storage or HTTP header transmission.
 */
export function sanitizeGeminiApiKey(rawInput: string): string {
  let cleaned = rawInput.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  if (cleaned.length < 20 || cleaned.length > 128) {
    throw new Error('INVALID_KEY_LENGTH');
  }

  if (!PRINTABLE_ASCII_REGEX.test(cleaned)) {
    throw new Error('INVALID_KEY_CHARS');
  }

  return cleaned;
}

/**
 * Produces a cleartext masked display string (e.g. `AIza••••9xQp`) safe for UI & state inspection.
 */
export function maskGeminiApiKey(cleanKey: string): string {
  if (cleanKey.length < 8) return '••••';
  const prefix = cleanKey.slice(0, 4);
  const suffix = cleanKey.slice(-4);
  return `${prefix}••••${suffix}`;
}

function stripCiphertext(record: EncryptedKeyRecord): GeminiKeyMeta {
  return {
    id: record.id,
    label: record.label,
    maskedKey: record.maskedKey,
    storageMode: record.storageMode,
    projectGroupId: record.projectGroupId,
    createdAt: record.createdAt,
    lastValidatedAt: record.lastValidatedAt,
    lastValidationStatus: record.lastValidationStatus,
  };
}

/**
 * Three-mode client-side BYOK cryptographic key vault:
 *   1. `encrypted_device`     — AES-256-GCM with non-extractable CryptoKey in IndexedDB.
 *   2. `encrypted_passphrase` — AES-256-GCM derived via PBKDF2-HMAC-SHA256 (600k iter), RAM-only key.
 *   3. `ram_only`             — Ephemeral in-memory Map (zero IndexedDB writes; auto-fallback over HTTP LAN).
 */
export class WebCryptoKeyVault implements IKeyVaultPort {
  private readonly db: DatabaseService;
  private readonly subtle: SubtleCrypto | null;
  private readonly getRandomValues: <T extends ArrayBufferView>(array: T) => T;
  private readonly pbkdf2Iterations: number;

  private readonly ramSecrets = new Map<string, string>();
  private readonly ramMeta = new Map<string, GeminiKeyMeta>();
  private cachedDeviceKey: CryptoKey | null = null;
  private unlockedPassphraseKey: CryptoKey | null = null;
  private ramPrivacyConsent = false;
  private ramActiveKeyId: string | null = null;
  private ramSelectedModelId: string | null = null;

  constructor(options: WebCryptoKeyVaultOptions = {}) {
    this.db = options.db ?? dbService;
    this.subtle =
      options.subtle !== undefined
        ? options.subtle
        : typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle
          ? globalThis.crypto.subtle
          : null;
    this.getRandomValues =
      options.getRandomValues ?? ((arr) => globalThis.crypto.getRandomValues(arr));
    this.pbkdf2Iterations = options.pbkdf2Iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  }

  private get webCryptoAvailable(): boolean {
    return this.subtle !== null;
  }

  async initialize(): Promise<VaultStatus> {
    if (this.webCryptoAvailable) {
      await this.db.connect();
    }
    return this.getVaultStatus();
  }

  async getVaultStatus(): Promise<VaultStatus> {
    const keys = await this.listKeys();

    if (!this.webCryptoAvailable) {
      return {
        mode: 'ram_only_fallback',
        webCryptoAvailable: false,
        hasPassphraseProtection: false,
        keyCount: keys.length,
      };
    }

    const passCfg = await this.readMeta<PassphraseConfigMetaRecord>(META_ID_PASSPHRASE_CONFIG);
    const hasPassphraseProtection = Boolean(passCfg);

    let mode: VaultMode;
    if (hasPassphraseProtection) {
      mode = this.unlockedPassphraseKey ? 'passphrase_unlocked' : 'passphrase_locked';
    } else {
      mode = 'device_unlocked';
    }

    return {
      mode,
      webCryptoAvailable: true,
      hasPassphraseProtection,
      keyCount: keys.length,
    };
  }

  async listKeys(): Promise<GeminiKeyMeta[]> {
    const persisted = await this.readAllPersistedRecords();
    const combined: GeminiKeyMeta[] = [
      ...persisted.map(stripCiphertext),
      ...Array.from(this.ramMeta.values()),
    ];
    combined.sort((a, b) => a.createdAt - b.createdAt);
    return combined;
  }

  async saveKey(input: SaveGeminiKeyInput): Promise<GeminiKeyMeta> {
    const cleanSecret = sanitizeGeminiApiKey(input.rawSecret);
    const id = crypto.randomUUID();
    const label = input.label.trim() || 'Gemini Key';
    const maskedKey = maskGeminiApiKey(cleanSecret);
    const projectGroupId = input.projectGroupId?.trim() || id;
    const createdAt = Date.now();

    // Force RAM-only when user requests it OR when Web Crypto is unavailable (insecure LAN HTTP)
    const effectiveMode: KeyStorageMode =
      !this.webCryptoAvailable || input.storageMode === 'ram_only'
        ? 'ram_only'
        : input.storageMode;

    if (effectiveMode === 'ram_only') {
      const meta: GeminiKeyMeta = {
        id,
        label,
        maskedKey,
        storageMode: 'ram_only',
        projectGroupId,
        createdAt,
        lastValidatedAt: null,
        lastValidationStatus: 'untested',
      };
      this.ramSecrets.set(id, cleanSecret);
      this.ramMeta.set(id, meta);
      return meta;
    }

    const passCfg = await this.readMeta<PassphraseConfigMetaRecord>(META_ID_PASSPHRASE_CONFIG);
    let cryptoKey: CryptoKey;
    let finalMode: KeyStorageMode;

    if (passCfg) {
      if (!this.unlockedPassphraseKey) {
        throw new Error('VAULT_LOCKED');
      }
      cryptoKey = this.unlockedPassphraseKey;
      finalMode = 'encrypted_passphrase';
    } else {
      cryptoKey = await this.getOrCreateDeviceMasterKey();
      finalMode = 'encrypted_device';
    }

    const encrypted = await this.encryptString(
      cryptoKey,
      cleanSecret,
      `${KEY_RECORD_AAD_PREFIX}${id}`,
    );

    const record: EncryptedKeyRecord = {
      id,
      label,
      maskedKey,
      storageMode: finalMode,
      projectGroupId,
      createdAt,
      lastValidatedAt: null,
      lastValidationStatus: 'untested',
      ivBase64: encrypted.ivBase64,
      ciphertextBase64: encrypted.ciphertextBase64,
      cryptoVersion: 1,
    };

    await this.db.runWriteTx(DB_STORES.AI_KEYS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_KEYS).put(record)),
    );

    return stripCiphertext(record);
  }

  async deleteKey(keyId: string): Promise<void> {
    if (this.ramSecrets.has(keyId) || this.ramMeta.has(keyId)) {
      this.ramSecrets.delete(keyId);
      this.ramMeta.delete(keyId);
    } else if (this.webCryptoAvailable) {
      await this.db.runWriteTx(DB_STORES.AI_KEYS, (tx) =>
        idbRequestToPromise(tx.objectStore(DB_STORES.AI_KEYS).delete(keyId)),
      );
    }

    const active = await this.getActiveKeyId();
    if (active === keyId) {
      await this.setActiveKeyId(null);
    }
  }

  async updateKeyMetadata(
    keyId: string,
    patch: Partial<
      Pick<
        GeminiKeyMeta,
        'label' | 'projectGroupId' | 'lastValidatedAt' | 'lastValidationStatus'
      >
    >,
  ): Promise<GeminiKeyMeta | null> {
    const ramEntry = this.ramMeta.get(keyId);
    if (ramEntry) {
      const updated: GeminiKeyMeta = { ...ramEntry, ...patch };
      this.ramMeta.set(keyId, updated);
      return updated;
    }

    if (!this.webCryptoAvailable) return null;

    const existing = await this.readPersistedRecord(keyId);
    if (!existing) return null;

    const updatedRecord: EncryptedKeyRecord = {
      ...existing,
      ...patch,
    };

    await this.db.runWriteTx(DB_STORES.AI_KEYS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_KEYS).put(updatedRecord)),
    );

    return stripCiphertext(updatedRecord);
  }

  async markKeyValidationStatus(
    keyId: string,
    status: KeyValidationStatus,
    validatedAt = Date.now(),
  ): Promise<GeminiKeyMeta | null> {
    return this.updateKeyMetadata(keyId, {
      lastValidationStatus: status,
      lastValidatedAt: validatedAt,
    });
  }

  async resolveSecretForExecution(keyId: string): Promise<string> {
    const ramSecret = this.ramSecrets.get(keyId);
    if (ramSecret !== undefined) {
      return ramSecret;
    }

    if (!this.webCryptoAvailable) {
      throw new Error('KEY_NOT_FOUND');
    }

    const record = await this.readPersistedRecord(keyId);
    if (!record) {
      throw new Error('KEY_NOT_FOUND');
    }

    let cryptoKey: CryptoKey;
    if (record.storageMode === 'encrypted_passphrase') {
      if (!this.unlockedPassphraseKey) {
        throw new Error('VAULT_LOCKED');
      }
      cryptoKey = this.unlockedPassphraseKey;
    } else {
      const deviceKey = await this.readExistingDeviceMasterKey();
      if (!deviceKey) {
        await this.markKeyValidationStatus(keyId, 'corrupted_unreadable');
        throw new Error('KEY_CORRUPTED_UNREADABLE');
      }
      cryptoKey = deviceKey;
    }

    try {
      return await this.decryptString(
        cryptoKey,
        record.ivBase64,
        record.ciphertextBase64,
        `${KEY_RECORD_AAD_PREFIX}${record.id}`,
      );
    } catch {
      await this.markKeyValidationStatus(keyId, 'corrupted_unreadable');
      throw new Error('KEY_CORRUPTED_UNREADABLE');
    }
  }

  async setPassphraseProtection(passphrase: string): Promise<VaultStatus> {
    if (!this.webCryptoAvailable) {
      throw new Error('WEB_CRYPTO_UNAVAILABLE');
    }
    if (passphrase.length < 4) {
      throw new Error('PASSPHRASE_TOO_SHORT');
    }

    // Read & decrypt any existing persisted device keys BEFORE switching vault mode
    const existingRecords = await this.readAllPersistedRecords();
    const decryptedPairs: Array<{ record: EncryptedKeyRecord; secret: string }> = [];

    for (const rec of existingRecords) {
      try {
        const keyToUse =
          rec.storageMode === 'encrypted_passphrase'
            ? this.unlockedPassphraseKey
            : await this.readExistingDeviceMasterKey();

        if (!keyToUse) continue;
        const secret = await this.decryptString(
          keyToUse,
          rec.ivBase64,
          rec.ciphertextBase64,
          `${KEY_RECORD_AAD_PREFIX}${rec.id}`,
        );
        decryptedPairs.push({ record: rec, secret });
      } catch {
        // Leave corrupted records untouched rather than throwing mid-migration
      }
    }

    const salt = new Uint8Array(new ArrayBuffer(16));
    this.getRandomValues(salt);
    const derivedKey = await this.derivePassphraseKey(
      passphrase,
      salt,
      this.pbkdf2Iterations,
    );

    const canary = await this.encryptString(
      derivedKey,
      VAULT_CANARY_PLAINTEXT,
      VAULT_CANARY_AAD,
    );

    const reEncryptedRecords: EncryptedKeyRecord[] = [];
    for (const { record, secret } of decryptedPairs) {
      const enc = await this.encryptString(
        derivedKey,
        secret,
        `${KEY_RECORD_AAD_PREFIX}${record.id}`,
      );
      reEncryptedRecords.push({
        ...record,
        storageMode: 'encrypted_passphrase',
        ivBase64: enc.ivBase64,
        ciphertextBase64: enc.ciphertextBase64,
      });
    }

    const passConfig: PassphraseConfigMetaRecord = {
      id: META_ID_PASSPHRASE_CONFIG,
      saltBase64: bytesToBase64(salt),
      iterations: this.pbkdf2Iterations,
      canaryIvBase64: canary.ivBase64,
      canaryCiphertextBase64: canary.ciphertextBase64,
      updatedAt: Date.now(),
    };

    await this.db.runWriteTx([DB_STORES.AI_VAULT_META, DB_STORES.AI_KEYS], async (tx) => {
      await idbRequestToPromise(
        tx.objectStore(DB_STORES.AI_VAULT_META).put(passConfig),
      );
      const keysStore = tx.objectStore(DB_STORES.AI_KEYS);
      for (const updatedRec of reEncryptedRecords) {
        await idbRequestToPromise(keysStore.put(updatedRec));
      }
    });

    this.unlockedPassphraseKey = derivedKey;
    return this.getVaultStatus();
  }

  async unlockWithPassphrase(passphrase: string): Promise<boolean> {
    if (!this.webCryptoAvailable) return false;

    const passCfg = await this.readMeta<PassphraseConfigMetaRecord>(META_ID_PASSPHRASE_CONFIG);
    if (!passCfg) return true;

    try {
      const salt = base64ToBytes(passCfg.saltBase64);
      const derivedKey = await this.derivePassphraseKey(
        passphrase,
        salt,
        passCfg.iterations,
      );
      const decryptedCanary = await this.decryptString(
        derivedKey,
        passCfg.canaryIvBase64,
        passCfg.canaryCiphertextBase64,
        VAULT_CANARY_AAD,
      );

      if (decryptedCanary !== VAULT_CANARY_PLAINTEXT) {
        return false;
      }

      this.unlockedPassphraseKey = derivedKey;
      return true;
    } catch {
      return false;
    }
  }

  lockVault(): void {
    this.unlockedPassphraseKey = null;
  }

  async getPrivacyConsentAccepted(): Promise<boolean> {
    if (!this.webCryptoAvailable) {
      return this.ramPrivacyConsent;
    }
    const rec = await this.readMeta<PrivacyConsentMetaRecord>(META_ID_PRIVACY_CONSENT);
    return rec?.accepted === true;
  }

  async setPrivacyConsentAccepted(accepted: boolean): Promise<void> {
    this.ramPrivacyConsent = accepted;
    if (!this.webCryptoAvailable) return;

    const rec: PrivacyConsentMetaRecord = {
      id: META_ID_PRIVACY_CONSENT,
      accepted,
      acceptedAt: Date.now(),
    };
    await this.db.runWriteTx(DB_STORES.AI_VAULT_META, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_VAULT_META).put(rec)),
    );
  }

  async getActiveKeyId(): Promise<string | null> {
    if (!this.webCryptoAvailable) {
      return this.ramActiveKeyId;
    }
    const prefs = await this.readMeta<VaultPrefsMetaRecord>(META_ID_VAULT_PREFS);
    return prefs?.activeKeyId ?? this.ramActiveKeyId;
  }

  async setActiveKeyId(keyId: string | null): Promise<void> {
    this.ramActiveKeyId = keyId;
    if (!this.webCryptoAvailable) return;

    const existing = await this.readMeta<VaultPrefsMetaRecord>(META_ID_VAULT_PREFS);
    const next: VaultPrefsMetaRecord = {
      id: META_ID_VAULT_PREFS,
      activeKeyId: keyId,
      selectedModelId: existing?.selectedModelId ?? this.ramSelectedModelId,
    };
    await this.db.runWriteTx(DB_STORES.AI_VAULT_META, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_VAULT_META).put(next)),
    );
  }

  async getSelectedModelId(): Promise<string | null> {
    if (!this.webCryptoAvailable) {
      return this.ramSelectedModelId;
    }
    const prefs = await this.readMeta<VaultPrefsMetaRecord>(META_ID_VAULT_PREFS);
    return prefs?.selectedModelId ?? this.ramSelectedModelId;
  }

  async setSelectedModelId(modelId: string | null): Promise<void> {
    this.ramSelectedModelId = modelId;
    if (!this.webCryptoAvailable) return;

    const existing = await this.readMeta<VaultPrefsMetaRecord>(META_ID_VAULT_PREFS);
    const next: VaultPrefsMetaRecord = {
      id: META_ID_VAULT_PREFS,
      activeKeyId: existing?.activeKeyId ?? this.ramActiveKeyId,
      selectedModelId: modelId,
    };
    await this.db.runWriteTx(DB_STORES.AI_VAULT_META, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_VAULT_META).put(next)),
    );
  }

  private async readMeta<T>(id: string): Promise<T | null> {
    if (!this.webCryptoAvailable) return null;
    try {
      const result = await this.db.runReadTx(DB_STORES.AI_VAULT_META, (tx) =>
        idbRequestToPromise(tx.objectStore(DB_STORES.AI_VAULT_META).get(id)),
      );
      return (result as T | undefined) ?? null;
    } catch {
      return null;
    }
  }

  private async readPersistedRecord(id: string): Promise<EncryptedKeyRecord | null> {
    if (!this.webCryptoAvailable) return null;
    const result = await this.db.runReadTx(DB_STORES.AI_KEYS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_KEYS).get(id)),
    );
    return (result as EncryptedKeyRecord | undefined) ?? null;
  }

  private async readAllPersistedRecords(): Promise<EncryptedKeyRecord[]> {
    if (!this.webCryptoAvailable) return [];
    try {
      const all = await this.db.runReadTx(DB_STORES.AI_KEYS, (tx) =>
        idbRequestToPromise(tx.objectStore(DB_STORES.AI_KEYS).getAll()),
      );
      return Array.isArray(all) ? (all as EncryptedKeyRecord[]) : [];
    } catch {
      return [];
    }
  }

  private async readExistingDeviceMasterKey(): Promise<CryptoKey | null> {
    if (this.cachedDeviceKey) return this.cachedDeviceKey;
    const rec = await this.readMeta<DeviceMasterKeyMetaRecord>(META_ID_DEVICE_KEY);
    if (rec?.key) {
      this.cachedDeviceKey = rec.key;
      return rec.key;
    }
    return null;
  }

  private async getOrCreateDeviceMasterKey(): Promise<CryptoKey> {
    const existing = await this.readExistingDeviceMasterKey();
    if (existing) return existing;

    if (!this.subtle) {
      throw new Error('WEB_CRYPTO_UNAVAILABLE');
    }

    // NON-EXTRACTABLE AES-256-GCM key: raw bytes can never be exported via exportKey()
    const key = await this.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );

    const record: DeviceMasterKeyMetaRecord = {
      id: META_ID_DEVICE_KEY,
      key,
      createdAt: Date.now(),
    };

    await this.db.runWriteTx(DB_STORES.AI_VAULT_META, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_VAULT_META).put(record)),
    );

    this.cachedDeviceKey = key;
    return key;
  }

  private async derivePassphraseKey(
    passphrase: string,
    salt: Uint8Array<ArrayBuffer>,
    iterations: number,
  ): Promise<CryptoKey> {
    if (!this.subtle) {
      throw new Error('WEB_CRYPTO_UNAVAILABLE');
    }

    const baseKey = await this.subtle.importKey(
      'raw',
      toExactArrayBufferBytes(textEncoder.encode(passphrase)),
      'PBKDF2',
      false,
      ['deriveKey'],
    );

    return this.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt,
        iterations,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false, // Non-extractable in RAM
      ['encrypt', 'decrypt'],
    );
  }

  private async encryptString(
    cryptoKey: CryptoKey,
    plaintext: string,
    aad: string,
  ): Promise<{ ivBase64: string; ciphertextBase64: string }> {
    if (!this.subtle) {
      throw new Error('WEB_CRYPTO_UNAVAILABLE');
    }

    const iv = new Uint8Array(new ArrayBuffer(12));
    this.getRandomValues(iv);

    const ciphertextBuf = await this.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: toExactArrayBufferBytes(textEncoder.encode(aad)),
      },
      cryptoKey,
      toExactArrayBufferBytes(textEncoder.encode(plaintext)),
    );

    return {
      ivBase64: bytesToBase64(iv),
      ciphertextBase64: bytesToBase64(new Uint8Array(ciphertextBuf)),
    };
  }

  private async decryptString(
    cryptoKey: CryptoKey,
    ivBase64: string,
    ciphertextBase64: string,
    aad: string,
  ): Promise<string> {
    if (!this.subtle) {
      throw new Error('WEB_CRYPTO_UNAVAILABLE');
    }

    const iv = base64ToBytes(ivBase64);
    const ciphertext = base64ToBytes(ciphertextBase64);

    const plainBuf = await this.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: toExactArrayBufferBytes(textEncoder.encode(aad)),
      },
      cryptoKey,
      ciphertext,
    );

    return textDecoder.decode(plainBuf);
  }
}