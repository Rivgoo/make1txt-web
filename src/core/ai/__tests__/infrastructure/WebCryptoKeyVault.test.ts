import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import {
  DB_STORES,
  DatabaseService,
  idbRequestToPromise,
} from '@/core/services/DatabaseService';
import {
  WebCryptoKeyVault,
  maskGeminiApiKey,
  sanitizeGeminiApiKey,
} from '@/core/ai/infrastructure/crypto/WebCryptoKeyVault';
import { GeminiRestClient } from '@/core/ai/infrastructure/gemini/GeminiRestClient';
import { IndexedDbQuotaLedgerRepo } from '@/core/ai/infrastructure/storage/IndexedDbQuotaLedgerRepo';
import { ManageKeyVaultUseCase } from '@/core/ai/application/ManageKeyVaultUseCase';
import { DiscoverGeminiModelsUseCase } from '@/core/ai/application/DiscoverGeminiModelsUseCase';
import { createInitialQuotaLedger, applyServerViolationToLedger } from '@/core/ai/domain/quota/FreeTierQuotaEngine';
import type { EncryptedKeyRecord } from '@/core/ai/domain/models/vault.types';
import { MockGeminiTransport } from '../fixtures/mock-gemini-transport';
import {
  ERROR_401_INVALID_KEY,
  LIST_MODELS_PAGE_1,
  LIST_MODELS_PAGE_2,
} from '../fixtures/gemini-api-fixtures';

const SAMPLE_KEY_1 = 'AIzaSyDemoVaultKeyOne1234567890abcd9xQp';
const SAMPLE_KEY_2 = 'AIzaSyDemoVaultKeyTwo0987654321wxyz4kLm';

describe('WebCryptoKeyVault, ManageKeyVaultUseCase & DiscoverGeminiModelsUseCase', () => {
  const activeDbs: DatabaseService[] = [];

  function makeDb(): DatabaseService {
    const db = new DatabaseService(`VaultTestDB_${crypto.randomUUID()}`);
    activeDbs.push(db);
    return db;
  }

  afterEach(() => {
    for (const db of activeDbs) db.close();
    activeDbs.length = 0;
  });

  it('encrypts with non-extractable AES-256-GCM device key, masks metadata, and rejects AAD ciphertext swap', async () => {
    const db = makeDb();
    const vault = new WebCryptoKeyVault({ db });
    const status = await vault.initialize();
    expect(status.mode).toBe('device_unlocked');
    expect(status.webCryptoAvailable).toBe(true);

    // Sanitizes whitespace & surrounding quotes
    expect(sanitizeGeminiApiKey(`  "${SAMPLE_KEY_1}"\n`)).toBe(SAMPLE_KEY_1);
    expect(maskGeminiApiKey(SAMPLE_KEY_1)).toBe('AIza••••9xQp');

    const meta1 = await vault.saveKey({
      label: 'Primary Free',
      rawSecret: `  "${SAMPLE_KEY_1}" `,
      storageMode: 'encrypted_device',
    });
    const meta2 = await vault.saveKey({
      label: 'Secondary Free',
      rawSecret: SAMPLE_KEY_2,
      storageMode: 'encrypted_device',
    });

    expect(meta1.maskedKey).toBe('AIza••••9xQp');
    expect('ciphertextBase64' in meta1).toBe(false);

    // Round-trip decrypt
    expect(await vault.resolveSecretForExecution(meta1.id)).toBe(SAMPLE_KEY_1);
    expect(await vault.resolveSecretForExecution(meta2.id)).toBe(SAMPLE_KEY_2);

    // Verify stored device master key is strictly NON-EXTRACTABLE
    const masterRec = (await db.runReadTx(DB_STORES.AI_VAULT_META, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_VAULT_META).get('device_master_key')),
    )) as { key: CryptoKey };
    expect(masterRec.key.extractable).toBe(false);
    await expect(globalThis.crypto.subtle.exportKey('raw', masterRec.key)).rejects.toThrow();

    // AAD Tamper Proof: swap ciphertextBase64 & ivBase64 of key2 into key1 record -> MUST fail decrypt
    const rec1 = (await db.runReadTx(DB_STORES.AI_KEYS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_KEYS).get(meta1.id)),
    )) as EncryptedKeyRecord;
    const rec2 = (await db.runReadTx(DB_STORES.AI_KEYS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_KEYS).get(meta2.id)),
    )) as EncryptedKeyRecord;

    await db.runWriteTx(DB_STORES.AI_KEYS, (tx) =>
      idbRequestToPromise(
        tx.objectStore(DB_STORES.AI_KEYS).put({
          ...rec1,
          ivBase64: rec2.ivBase64,
          ciphertextBase64: rec2.ciphertextBase64,
        }),
      ),
    );

    await expect(vault.resolveSecretForExecution(meta1.id)).rejects.toThrow(
      'KEY_CORRUPTED_UNREADABLE',
    );
    const listed = await vault.listKeys();
    expect(listed.find((k) => k.id === meta1.id)?.lastValidationStatus).toBe(
      'corrupted_unreadable',
    );
  });

  it('supports PBKDF2-HMAC-SHA256 passphrase protection, migrates existing keys, and locks/unlocks safely', async () => {
    const db = makeDb();
    // Use 10,000 iterations in test for speed while verifying exact PBKDF2 crypto path
    const vault = new WebCryptoKeyVault({ db, pbkdf2Iterations: 10_000 });
    await vault.initialize();

    const meta = await vault.saveKey({
      label: 'Existing Device Key',
      rawSecret: SAMPLE_KEY_1,
      storageMode: 'encrypted_device',
    });

    const protectedStatus = await vault.setPassphraseProtection('CorrectHorseBatteryStaple');
    expect(protectedStatus.mode).toBe('passphrase_unlocked');
    expect(protectedStatus.hasPassphraseProtection).toBe(true);

    // Lock clears key from RAM
    vault.lockVault();
    expect((await vault.getVaultStatus()).mode).toBe('passphrase_locked');
    await expect(vault.resolveSecretForExecution(meta.id)).rejects.toThrow('VAULT_LOCKED');

    // Wrong passphrase fails canary cleanly
    expect(await vault.unlockWithPassphrase('WrongPassphrase')).toBe(false);
    expect((await vault.getVaultStatus()).mode).toBe('passphrase_locked');

    // Correct passphrase restores decryption of migrated key!
    expect(await vault.unlockWithPassphrase('CorrectHorseBatteryStaple')).toBe(true);
    expect(await vault.resolveSecretForExecution(meta.id)).toBe(SAMPLE_KEY_1);
  });

  it('writes ZERO IndexedDB records for ram_only mode and enters ram_only_fallback when crypto.subtle is absent', async () => {
    const db = makeDb();
    const vault = new WebCryptoKeyVault({ db });
    await vault.initialize();

    const ramMeta = await vault.saveKey({
      label: 'Ephemeral Key',
      rawSecret: SAMPLE_KEY_1,
      storageMode: 'ram_only',
    });
    expect(await vault.resolveSecretForExecution(ramMeta.id)).toBe(SAMPLE_KEY_1);

    const persistedRows = (await db.runReadTx(DB_STORES.AI_KEYS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_KEYS).getAll()),
    )) as unknown[];
    expect(persistedRows).toHaveLength(0);

    // Simulate insecure HTTP LAN context (subtle === null)
    const lanVault = new WebCryptoKeyVault({ db, subtle: null });
    const lanStatus = await lanVault.initialize();
    expect(lanStatus.mode).toBe('ram_only_fallback');
    expect(lanStatus.webCryptoAvailable).toBe(false);

    const forcedRam = await lanVault.saveKey({
      label: 'LAN Key',
      rawSecret: SAMPLE_KEY_2,
      storageMode: 'encrypted_device', // Must gracefully downgrade to ram_only
    });
    expect(forcedRam.storageMode).toBe('ram_only');
    expect(await lanVault.resolveSecretForExecution(forcedRam.id)).toBe(SAMPLE_KEY_2);
  });

  it('integrates ManageKeyVaultUseCase & DiscoverGeminiModelsUseCase with 6h cache and empirical limit:0 overlay', async () => {
    const db = makeDb();
    const vault = new WebCryptoKeyVault({ db });
    const ledgerRepo = new IndexedDbQuotaLedgerRepo(db);
    const transport = new MockGeminiTransport();
    const client = new GeminiRestClient({ fetchImpl: transport.fetchImpl });

    let fakeNow = 1_700_000_000_000;
    const manageUseCase = new ManageKeyVaultUseCase(vault, client);
    const discoverUseCase = new DiscoverGeminiModelsUseCase(vault, client, ledgerRepo, {
      cacheTtlMs: 60_000,
      nowImpl: () => fakeNow,
    });

    await manageUseCase.initialize();

    // 1. Add invalid key -> saved with lastValidationStatus === 'invalid'
    transport.enqueue({ status: 401, json: ERROR_401_INVALID_KEY });
    const badRes = await manageUseCase.addAndValidateKey({
      label: 'Bad Key',
      rawSecret: SAMPLE_KEY_2,
      storageMode: 'encrypted_device',
    });
    expect(badRes.valid).toBe(false);
    expect(badRes.keyMeta.lastValidationStatus).toBe('invalid');

    // 2. Add valid key -> validated + models discovered
    transport.enqueue(
      { status: 200, json: LIST_MODELS_PAGE_1 },
      { status: 200, json: LIST_MODELS_PAGE_2 },
    );
    const goodRes = await manageUseCase.addAndValidateKey({
      label: 'Good Key',
      rawSecret: SAMPLE_KEY_1,
      storageMode: 'encrypted_device',
    });
    expect(goodRes.valid).toBe(true);
    expect(goodRes.keyMeta.lastValidationStatus).toBe('valid');

    // 3. Seed & verify cache hit without network call
    discoverUseCase.seedCache(goodRes.keyMeta.id, goodRes.models);
    const cached1 = await discoverUseCase.execute({ keyId: goodRes.keyMeta.id });
    expect(cached1.fromCache).toBe(true);
    expect(cached1.models[0].id).toBe('gemini-3.8-flash');

    // 4. Record empirical limit: 0 on gemini-3.8-flash -> even cached discovery immediately demotes it!
    const initLedger = createInitialQuotaLedger(
      goodRes.keyMeta.projectGroupId,
      'gemini-3.8-flash',
      { rpm: 5, tpm: 250_000, rpd: 20, source: 'default_heuristic' },
      fakeNow,
    );
    const paidLedger = applyServerViolationToLedger(
      initLedger,
      {
        code: 'PAID_ONLY_MODEL_LIMIT_ZERO',
        httpStatus: 429,
        apiStatus: 'RESOURCE_EXHAUSTED',
        message: 'limit: 0',
        retryable: false,
        violation: { quotaValue: 0 },
      },
      fakeNow,
    );
    await ledgerRepo.saveLedger(paidLedger);

    const cached2 = await discoverUseCase.execute({ keyId: goodRes.keyMeta.id });
    expect(cached2.fromCache).toBe(true);
    expect(cached2.models.find((m) => m.id === 'gemini-3.8-flash')?.eligibility).toBe(
      'paid_only_observed',
    );
    expect(cached2.models[0].id).toBe('gemini-3.5-flash-lite');

    // 5. Advance clock past TTL -> triggers live network refresh
    fakeNow += 120_000;
    transport.enqueue(
      { status: 200, json: LIST_MODELS_PAGE_1 },
      { status: 200, json: LIST_MODELS_PAGE_2 },
    );
    const refreshed = await discoverUseCase.execute({ keyId: goodRes.keyMeta.id });
    expect(refreshed.fromCache).toBe(false);
  });
});