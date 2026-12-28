import {
  DB_STORES,
  DatabaseService,
  dbService,
  idbRequestToPromise,
} from '@/core/services/DatabaseService';
import type { QuotaScopeLedger } from '../../domain/models/quota.types';
import type { IQuotaLedgerPort } from '../../domain/ports/IQuotaLedgerPort';
import { makeScopeModelKey } from '../../domain/quota/FreeTierQuotaEngine';

/**
 * IndexedDB adapter (`ai_quota_ledger` store) tracking per-project-group RPM/TPM/RPD usage,
 * empirical `limit: 0` paid-only detections, and server-calibrated ceilings.
 */
export class IndexedDbQuotaLedgerRepo implements IQuotaLedgerPort {
  private readonly db: DatabaseService;

  constructor(db: DatabaseService = dbService) {
    this.db = db;
  }

  async getLedger(
    projectGroupId: string,
    modelId: string,
  ): Promise<QuotaScopeLedger | null> {
    const key = makeScopeModelKey(projectGroupId, modelId);
    const result = await this.db.runReadTx(DB_STORES.AI_QUOTA_LEDGER, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_QUOTA_LEDGER).get(key)),
    );
    return (result as QuotaScopeLedger | undefined) ?? null;
  }

  async saveLedger(ledger: QuotaScopeLedger): Promise<void> {
    await this.db.runWriteTx(DB_STORES.AI_QUOTA_LEDGER, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_QUOTA_LEDGER).put(ledger)),
    );
  }

  async getAllLedgersForProjectGroup(
    projectGroupId: string,
  ): Promise<QuotaScopeLedger[]> {
    const all = await this.db.runReadTx(DB_STORES.AI_QUOTA_LEDGER, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_QUOTA_LEDGER).getAll()),
    );
    if (!Array.isArray(all)) return [];
    return (all as QuotaScopeLedger[]).filter(
      (entry) => entry.projectGroupId === projectGroupId,
    );
  }

  async getObservedPaidOnlyModelIds(projectGroupId: string): Promise<Set<string>> {
    const ledgers = await this.getAllLedgersForProjectGroup(projectGroupId);
    const paidIds = new Set<string>();
    for (const ledger of ledgers) {
      if (ledger.observedPaidOnly) {
        paidIds.add(ledger.modelId);
      }
    }
    return paidIds;
  }

  async pruneStaleDays(currentPacificDayKey: string): Promise<number> {
    const all = await this.db.runReadTx(DB_STORES.AI_QUOTA_LEDGER, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_QUOTA_LEDGER).getAll()),
    );
    if (!Array.isArray(all) || all.length === 0) return 0;

    const stale = (all as QuotaScopeLedger[]).filter(
      (entry) => entry.pacificDayKey !== currentPacificDayKey,
    );
    if (stale.length === 0) return 0;

    let modifiedCount = 0;

    await this.db.runWriteTx(DB_STORES.AI_QUOTA_LEDGER, async (tx) => {
      const store = tx.objectStore(DB_STORES.AI_QUOTA_LEDGER);
      for (const ledger of stale) {
        modifiedCount++;
        const mustRetainCalibration =
          ledger.observedPaidOnly || ledger.limits.source !== 'default_heuristic';

        if (!mustRetainCalibration) {
          await idbRequestToPromise(store.delete(ledger.scopeModelKey));
        } else {
          const rolled: QuotaScopeLedger = {
            ...ledger,
            pacificDayKey: currentPacificDayKey,
            events: [],
            lockedUntilEpochMs:
              ledger.lockReason === 'paid_only' ? ledger.lockedUntilEpochMs : null,
            lockReason: ledger.lockReason === 'paid_only' ? 'paid_only' : null,
          };
          await idbRequestToPromise(store.put(rolled));
        }
      }
    });

    return modifiedCount;
  }
}