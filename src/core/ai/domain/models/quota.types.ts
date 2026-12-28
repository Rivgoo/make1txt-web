export type QuotaLimitSource =
  | 'default_heuristic'
  | 'server_calibrated'
  | 'user_custom';

export interface QuotaLimits {
  rpm: number;
  tpm: number;
  rpd: number;
  source: QuotaLimitSource;
}

export interface QuotaEvent {
  timestampMs: number;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  succeeded: boolean;
}

export type QuotaLockReason = 'rpd' | 'rpm' | 'tpm' | 'paid_only';

export interface QuotaScopeLedger {
  /** Composite key: `${projectGroupId}::${modelId}` */
  scopeModelKey: string;
  projectGroupId: string;
  modelId: string;
  /** Canonical Pacific-Time calendar day key (`YYYY-MM-DD` in America/Los_Angeles). */
  pacificDayKey: string;
  limits: QuotaLimits;
  events: QuotaEvent[];
  observedPaidOnly: boolean;
  lockedUntilEpochMs: number | null;
  lockReason: QuotaLockReason | null;
}

export type PreflightQuotaStatus =
  | 'ok'
  | 'warn_tpm_soft'
  | 'wait_cooldown'
  | 'block_context_window'
  | 'block_rpd_exhausted'
  | 'block_paid_only';

export interface PreflightQuotaDecision {
  status: PreflightQuotaStatus;
  effectiveInputTokens: number;
  estimatedSchemaTokens: number;
  modelContextWindow: number;
  currentRpm: number;
  currentTpm: number;
  currentRpd: number;
  limits: QuotaLimits;
  waitMs: number;
  msUntilMidnightPt: number;
}