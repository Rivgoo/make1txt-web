import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import {
  AI_SESSION_INDEXES,
  DB_STORES,
  DatabaseService,
  idbRequestToPromise,
} from '@/core/services/DatabaseService';
import type { Profile } from '@/core/types/file.types';
import { DEFAULT_GLOBAL_SETTINGS } from '@/store/constants';
import { PREDEFINED_OPTIMIZATION_RULES } from '@/core/constants/optimization.constants';

function createMockProfile(id: string, name: string): Profile {
  return {
    id,
    name,
    lastUsed: 1700000000000,
    directoryName: 'Rivne',
    settings: { ...DEFAULT_GLOBAL_SETTINGS },
    localFilters: {
      hiddenExtensions: ['.log'],
      customPatterns: [],
      outputModeOverrides: { 'Rivne/Assets/Temp': 'structure-only' },
      showGloballyIgnored: false,
      showLocallyIgnored: true,
      showEmptyFolders: false,
      generateTree: true,
      treeIncludeIgnored: false,
      isOptimizationEnabled: false,
      optimizationRules: PREDEFINED_OPTIMIZATION_RULES,
      enableCSharpAnalysis: true,
    },
  };
}

function seedV1Database(dbName: string, profiles: Profile[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const openReq = indexedDB.open(dbName, 1);
    openReq.onerror = () => reject(openReq.error ?? new Error('Failed to open v1 DB'));
    openReq.onupgradeneeded = () => {
      const db = openReq.result;
      if (!db.objectStoreNames.contains('profiles')) {
        db.createObjectStore('profiles', { keyPath: 'id' });
      }
    };
    openReq.onsuccess = () => {
      const db = openReq.result;
      const tx = db.transaction('profiles', 'readwrite');
      const store = tx.objectStore('profiles');
      for (const p of profiles) {
        store.put(p);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('Failed to seed v1 profiles'));
      };
    };
  });
}

describe('DatabaseService — IndexedDB v1 -> v2 Migration & Generic Transactions', () => {
  const activeServices: DatabaseService[] = [];

  afterEach(() => {
    for (const svc of activeServices) {
      svc.close();
    }
    activeServices.length = 0;
  });

  it('upgrades a seeded v1 CodeGeneratorDB to v2 preserving all v1 profiles and creating all 4 AI stores', async () => {
    const dbName = `CodeGeneratorDB_mig_${crypto.randomUUID()}`;
    const v1Profiles = [
      createMockProfile('p-1', 'Rivne Core'),
      createMockProfile('p-2', 'Rivne Shaders'),
    ];

    await seedV1Database(dbName, v1Profiles);

    const svc = new DatabaseService(dbName);
    activeServices.push(svc);
    await svc.connect();

    // 1. Existing v1 profiles must survive byte-identically
    const loadedProfiles = await svc.getAllProfiles();
    expect(loadedProfiles).toHaveLength(2);
    expect(loadedProfiles.map((p) => p.id).sort()).toEqual(['p-1', 'p-2']);
    expect(loadedProfiles.find((p) => p.id === 'p-1')?.localFilters.outputModeOverrides).toEqual({
      'Rivne/Assets/Temp': 'structure-only',
    });

    // 2. All 4 new v2 AI stores & session indexes must be operational
    await svc.runWriteTx(
      [
        DB_STORES.AI_VAULT_META,
        DB_STORES.AI_KEYS,
        DB_STORES.AI_SESSIONS,
        DB_STORES.AI_QUOTA_LEDGER,
      ],
      async (tx) => {
        await idbRequestToPromise(
          tx.objectStore(DB_STORES.AI_VAULT_META).put({ id: 'privacy_consent_v1', acceptedAt: 12345 }),
        );
        await idbRequestToPromise(
          tx.objectStore(DB_STORES.AI_KEYS).put({ id: 'key-1', label: 'Free Key' }),
        );
        await idbRequestToPromise(
          tx.objectStore(DB_STORES.AI_SESSIONS).put({
            id: 'sess-1',
            workspaceRootName: 'Rivne',
            updatedAt: 2000,
          }),
        );
        await idbRequestToPromise(
          tx.objectStore(DB_STORES.AI_SESSIONS).put({
            id: 'sess-2',
            workspaceRootName: 'OtherProj',
            updatedAt: 3000,
          }),
        );
        await idbRequestToPromise(
          tx.objectStore(DB_STORES.AI_QUOTA_LEDGER).put({
            scopeModelKey: 'key-1::gemini-3.8-flash',
            events: [],
          }),
        );
      },
    );

    const rivneSessions = await svc.runReadTx(DB_STORES.AI_SESSIONS, (tx) => {
      const idx = tx
        .objectStore(DB_STORES.AI_SESSIONS)
        .index(AI_SESSION_INDEXES.BY_WORKSPACE_ROOT);
      return idbRequestToPromise(idx.getAll('Rivne'));
    });

    expect(rivneSessions).toHaveLength(1);
    expect((rivneSessions[0] as { id: string }).id).toBe('sess-1');

    const sortedByUpdated = await svc.runReadTx(DB_STORES.AI_SESSIONS, (tx) => {
      const idx = tx
        .objectStore(DB_STORES.AI_SESSIONS)
        .index(AI_SESSION_INDEXES.BY_UPDATED_AT);
      return idbRequestToPromise(idx.getAll());
    });
    expect(sortedByUpdated.map((s) => (s as { id: string }).id)).toEqual(['sess-1', 'sess-2']);
  });

  it('deduplicates concurrent connect() calls cleanly on fresh v2 install', async () => {
    const dbName = `CodeGeneratorDB_fresh_${crypto.randomUUID()}`;
    const svc = new DatabaseService(dbName);
    activeServices.push(svc);

    await Promise.all([
      svc.connect(),
      svc.connect(),
      svc.connect(),
      svc.connect(),
    ]);

    const profiles = await svc.getAllProfiles();
    expect(profiles).toEqual([]);
  });

  it('aborts and rolls back writes if runWriteTx executor throws', async () => {
    const dbName = `CodeGeneratorDB_abort_${crypto.randomUUID()}`;
    const svc = new DatabaseService(dbName);
    activeServices.push(svc);
    await svc.connect();

    await expect(
      svc.runWriteTx(DB_STORES.AI_KEYS, (tx) => {
        tx.objectStore(DB_STORES.AI_KEYS).put({ id: 'should-rollback', label: 'Temp' });
        throw new Error('Intentional write abort');
      }),
    ).rejects.toThrow('Intentional write abort');

    const stored = await svc.runReadTx(DB_STORES.AI_KEYS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_KEYS).get('should-rollback')),
    );
    expect(stored).toBeUndefined();
  });
});