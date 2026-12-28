import type { Profile } from '@/core/types/file.types';

export const DB_NAME = 'CodeGeneratorDB';
export const DB_VERSION = 2;

export const DB_STORES = {
  PROFILES: 'profiles',
  AI_VAULT_META: 'ai_vault_meta',
  AI_KEYS: 'ai_keys',
  AI_SESSIONS: 'ai_sessions',
  AI_QUOTA_LEDGER: 'ai_quota_ledger',
} as const;

export type DbStoreName = (typeof DB_STORES)[keyof typeof DB_STORES];

export const AI_SESSION_INDEXES = {
  BY_WORKSPACE_ROOT: 'by_workspace_root',
  BY_UPDATED_AT: 'by_updated_at',
} as const;

const MAX_RETRIES = 3;

/**
 * Wraps an IDBRequest in a standard Promise.
 */
export function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export class DatabaseService {
  private readonly _dbName: string;
  private _db: IDBDatabase | null = null;
  private _connecting: Promise<void> | null = null;

  constructor(dbName = DB_NAME) {
    this._dbName = dbName;
  }

  async connect(): Promise<void> {
    if (this._db) return;

    // Deduplicate concurrent connect() calls.
    if (this._connecting) return this._connecting;

    this._connecting = this._openDb().finally(() => {
      this._connecting = null;
    });

    return this._connecting;
  }

  close(): void {
    if (this._db) {
      this._db.close();
      this._db = null;
    }
  }

  private _openDb(): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this._dbName, DB_VERSION);

      request.onerror = () =>
        reject(request.error ?? new Error('IndexedDB connection failed'));

      request.onblocked = () => {
        console.warn('[DatabaseService] IndexedDB upgrade blocked by another open tab.');
      };

      request.onsuccess = (event) => {
        this._db = (event.target as IDBOpenDBRequest).result;

        // Multi-tab upgrade safety: release connection cleanly if another tab upgrades DB_VERSION.
        this._db.onversionchange = () => {
          this._db?.close();
          this._db = null;
        };
        this._db.onclose = () => {
          this._db = null;
        };
        this._db.onerror = (ev) => {
          console.error('IndexedDB error', ev);
        };

        resolve();
      };

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;

        // v1 store (strictly preserved untouched during v1 -> v2 upgrade)
        if (!db.objectStoreNames.contains(DB_STORES.PROFILES)) {
          db.createObjectStore(DB_STORES.PROFILES, { keyPath: 'id' });
        }

        // v2 stores for AI Context Filter subsystem
        if (!db.objectStoreNames.contains(DB_STORES.AI_VAULT_META)) {
          db.createObjectStore(DB_STORES.AI_VAULT_META, { keyPath: 'id' });
        }

        if (!db.objectStoreNames.contains(DB_STORES.AI_KEYS)) {
          db.createObjectStore(DB_STORES.AI_KEYS, { keyPath: 'id' });
        }

        if (!db.objectStoreNames.contains(DB_STORES.AI_SESSIONS)) {
          const sessionsStore = db.createObjectStore(DB_STORES.AI_SESSIONS, {
            keyPath: 'id',
          });
          sessionsStore.createIndex(
            AI_SESSION_INDEXES.BY_WORKSPACE_ROOT,
            'workspaceRootName',
            { unique: false },
          );
          sessionsStore.createIndex(
            AI_SESSION_INDEXES.BY_UPDATED_AT,
            'updatedAt',
            { unique: false },
          );
        }

        if (!db.objectStoreNames.contains(DB_STORES.AI_QUOTA_LEDGER)) {
          db.createObjectStore(DB_STORES.AI_QUOTA_LEDGER, {
            keyPath: 'scopeModelKey',
          });
        }
      };
    });
  }

  private async _withRetry<T>(operation: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        await this.connect();
        return await operation();
      } catch (err) {
        lastError = err;
        // Force reconnect on next attempt.
        this._db = null;
        await new Promise<void>((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
    throw lastError;
  }

  /**
   * Executes a read-only transaction across one or more object stores.
   * Note: `executor` is invoked synchronously so the first IDB request is queued in the active turn.
   */
  runReadTx<T>(
    storeNames: DbStoreName | readonly DbStoreName[],
    executor: (tx: IDBTransaction) => Promise<T> | T,
  ): Promise<T> {
    return this._withRetry(
      () =>
        new Promise<T>((resolve, reject) => {
          const names = Array.isArray(storeNames) ? [...storeNames] : [storeNames];
          const tx = this._db!.transaction(names, 'readonly');
          let settled = false;

          const fail = (err: unknown) => {
            if (!settled) {
              settled = true;
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          };

          tx.onerror = () => fail(tx.error ?? new Error('IndexedDB read transaction failed'));
          tx.onabort = () => fail(tx.error ?? new Error('IndexedDB read transaction aborted'));

          try {
            const maybePromise = executor(tx);
            Promise.resolve(maybePromise).then(
              (val) => {
                if (!settled) {
                  settled = true;
                  resolve(val);
                }
              },
              (err) => fail(err),
            );
          } catch (err) {
            fail(err);
          }
        }),
    );
  }

  /**
   * Executes a durable readwrite transaction and resolves only after BOTH `executor`
   * finishes AND IndexedDB emits `tx.oncomplete`.
   */
  runWriteTx<T>(
    storeNames: DbStoreName | readonly DbStoreName[],
    executor: (tx: IDBTransaction) => Promise<T> | T,
  ): Promise<T> {
    return this._withRetry(
      () =>
        new Promise<T>((resolve, reject) => {
          const names = Array.isArray(storeNames) ? [...storeNames] : [storeNames];
          const tx = this._db!.transaction(names, 'readwrite');
          let result!: T;
          let executorDone = false;
          let txCompleted = false;
          let settled = false;

          const maybeResolve = () => {
            if (!settled && executorDone && txCompleted) {
              settled = true;
              resolve(result);
            }
          };

          const fail = (err: unknown) => {
            if (!settled) {
              settled = true;
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          };

          tx.oncomplete = () => {
            txCompleted = true;
            maybeResolve();
          };
          tx.onerror = () => fail(tx.error ?? new Error('IndexedDB write transaction failed'));
          tx.onabort = () => fail(tx.error ?? new Error('IndexedDB write transaction aborted'));

          try {
            const maybePromise = executor(tx);
            Promise.resolve(maybePromise).then(
              (val) => {
                result = val;
                executorDone = true;
                maybeResolve();
              },
              (err) => {
                try {
                  tx.abort();
                } catch {
                  // Ignore if transaction already finished or aborted.
                }
                fail(err);
              },
            );
          } catch (err) {
            try {
              tx.abort();
            } catch {
              // Ignore if transaction already finished or aborted.
            }
            fail(err);
          }
        }),
    );
  }

  saveProfile(profile: Profile): Promise<void> {
    return this._withRetry(
      () =>
        new Promise((resolve, reject) => {
          const tx = this._db!.transaction(DB_STORES.PROFILES, 'readwrite');
          const req = tx.objectStore(DB_STORES.PROFILES).put(profile);
          req.onsuccess = () => resolve();
          req.onerror = () => reject(new Error('Failed to save profile'));
        }),
    );
  }

  getAllProfiles(): Promise<Profile[]> {
    return this._withRetry(
      () =>
        new Promise((resolve, reject) => {
          const tx = this._db!.transaction(DB_STORES.PROFILES, 'readonly');
          const req = tx.objectStore(DB_STORES.PROFILES).getAll();
          req.onsuccess = () => resolve(req.result as Profile[]);
          req.onerror = () => reject(new Error('Failed to load profiles'));
        }),
    );
  }

  deleteProfile(id: string): Promise<void> {
    return this._withRetry(
      () =>
        new Promise((resolve, reject) => {
          const tx = this._db!.transaction(DB_STORES.PROFILES, 'readwrite');
          const req = tx.objectStore(DB_STORES.PROFILES).delete(id);
          req.onsuccess = () => resolve();
          req.onerror = () => reject(new Error('Failed to delete profile'));
        }),
    );
  }
}

export const dbService = new DatabaseService();