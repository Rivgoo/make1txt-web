import type { QuotaScopeLedger } from '../models/quota.types';

export interface IQuotaLedgerPort {
  getLedger(projectGroupId: string, modelId: string): Promise<QuotaScopeLedger | null>;
  saveLedger(ledger: QuotaScopeLedger): Promise<void>;
  getAllLedgersForProjectGroup(projectGroupId: string): Promise<QuotaScopeLedger[]>;
  getObservedPaidOnlyModelIds(projectGroupId: string): Promise<Set<string>>;
  pruneStaleDays(currentPacificDayKey: string): Promise<number>;
}