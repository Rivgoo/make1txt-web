import type { AiProviderError } from '../models/gemini.types';
import type {
  PreflightQuotaDecision,
  QuotaEvent,
  QuotaLimits,
  QuotaScopeLedger,
} from '../models/quota.types';

const ROLLING_WINDOW_MS = 60_000;
const ROLLING_WINDOW_SAFETY_PAD_MS = 500;
const MIN_OUTPUT_TOKENS_RESERVE = 4_096;
const SOFT_TPM_WARNING_RATIO = 0.90;
const MAX_PT_DAY_SPAN_MS = 26 * 60 * 60 * 1000; // Covers 23h, 24h, and 25h DST days safely

// Cached IANA formatter for zero-allocation Pacific Time calendar date extraction.
const pacificDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Builds the canonical IndexedDB primary key for a `(projectGroupId, modelId)` quota scope.
 */
export function makeScopeModelKey(projectGroupId: string, modelId: string): string {
  return `${projectGroupId}::${modelId}`;
}

/**
 * Returns the canonical `YYYY-MM-DD` calendar date in `America/Los_Angeles`,
 * automatically accounting for PST (UTC-8) and PDT (UTC-7) DST transitions.
 */
export function getPacificDayKey(epochMs: number): string {
  return pacificDateFormatter.format(new Date(epochMs));
}

/**
 * Computes exact milliseconds until the next 00:00:00 `America/Los_Angeles` reset
 * via monotonic binary search over `getPacificDayKey(t)`.
 * Accurate to the exact millisecond across standard, 23h spring-forward, and 25h fall-back DST days.
 */
export function msUntilNextMidnightPt(epochMs: number): number {
  const todayKey = getPacificDayKey(epochMs);
  let lo = epochMs;
  let hi = epochMs + MAX_PT_DAY_SPAN_MS;

  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (getPacificDayKey(mid) === todayKey) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return Math.max(0, hi - epochMs);
}

/**
 * Creates a clean initial ledger scoped to the current Pacific calendar day.
 */
export function createInitialQuotaLedger(
  projectGroupId: string,
  modelId: string,
  limits: QuotaLimits,
  nowMs: number,
): QuotaScopeLedger {
  return {
    scopeModelKey: makeScopeModelKey(projectGroupId, modelId),
    projectGroupId,
    modelId,
    pacificDayKey: getPacificDayKey(nowMs),
    limits: { ...limits },
    events: [],
    observedPaidOnly: false,
    lockedUntilEpochMs: null,
    lockReason: null,
  };
}

/**
 * Rolls a ledger forward if the Pacific calendar day has advanced, pruning stale-day events
 * and clearing expired locks (while preserving `observedPaidOnly` and calibrated limits).
 */
export function pruneExpiredQuotaEvents(
  ledger: QuotaScopeLedger,
  nowMs: number,
): QuotaScopeLedger {
  const todayKey = getPacificDayKey(nowMs);
  const retainedEvents = ledger.events.filter(
    (ev) =>
      getPacificDayKey(ev.timestampMs) === todayKey ||
      nowMs - ev.timestampMs < ROLLING_WINDOW_MS,
  );

  let lockedUntilEpochMs = ledger.lockedUntilEpochMs;
  let lockReason = ledger.lockReason;

  if (lockReason !== 'paid_only' && lockedUntilEpochMs !== null && nowMs >= lockedUntilEpochMs) {
    lockedUntilEpochMs = null;
    lockReason = null;
  }

  if (ledger.pacificDayKey !== todayKey && lockReason === 'rpd') {
    lockedUntilEpochMs = null;
    lockReason = null;
  }

  return {
    ...ledger,
    pacificDayKey: todayKey,
    events: retainedEvents,
    lockedUntilEpochMs,
    lockReason,
  };
}

export interface RollingQuotaUsage {
  currentRpm: number;
  currentTpm: number;
  currentRpd: number;
  windowEvents: QuotaEvent[];
}

/**
 * Computes current rolling 60-second RPM/TPM and Pacific-day RPD usage.
 */
export function computeRollingUsage(
  ledger: QuotaScopeLedger,
  nowMs: number,
): RollingQuotaUsage {
  const todayKey = getPacificDayKey(nowMs);
  const windowEvents: QuotaEvent[] = [];
  let currentTpm = 0;
  let currentRpd = 0;

  for (const ev of ledger.events) {
    const ageMs = nowMs - ev.timestampMs;
    if (ageMs >= 0 && ageMs < ROLLING_WINDOW_MS) {
      windowEvents.push(ev);
      currentTpm += ev.inputTokens;
    }
    if (getPacificDayKey(ev.timestampMs) === todayKey) {
      currentRpd++;
    }
  }

  windowEvents.sort((a, b) => a.timestampMs - b.timestampMs);

  return {
    currentRpm: windowEvents.length,
    currentTpm,
    currentRpd,
    windowEvents,
  };
}

/**
 * Computes effective input token footprint `T_eff` from authoritative `countTokens` API count
 * plus structured JSON schema overhead and 2% framing safety buffer (SPEC-01 §5.2).
 */
export function computeEffectiveInputTokens(
  apiInputTokens: number,
  estimatedSchemaTokens: number,
): number {
  const safeApi = Math.max(0, Math.ceil(apiInputTokens));
  const safeSchema = Math.max(0, Math.ceil(estimatedSchemaTokens));
  const safetyBuffer = Math.max(256, Math.ceil(0.02 * safeApi));
  return safeApi + safeSchema + safetyBuffer;
}

/**
 * Computes earliest cooldown wait (in ms) until rolling RPM & TPM drop enough to fit `neededTokens`.
 */
function computeRollingWaitMs(
  windowEvents: readonly QuotaEvent[],
  limits: QuotaLimits,
  currentTpm: number,
  neededTokens: number,
  nowMs: number,
): number {
  let rpmWaitMs = 0;
  if (windowEvents.length >= limits.rpm && windowEvents.length > 0) {
    const idxToAgeOut = windowEvents.length - limits.rpm;
    const oldest = windowEvents[idxToAgeOut];
    rpmWaitMs = Math.max(
      0,
      ROLLING_WINDOW_MS + ROLLING_WINDOW_SAFETY_PAD_MS - (nowMs - oldest.timestampMs),
    );
  }

  let tpmWaitMs = 0;
  if (currentTpm + neededTokens > limits.tpm && neededTokens <= limits.tpm) {
    let remainingTpm = currentTpm;
    for (const ev of windowEvents) {
      remainingTpm -= ev.inputTokens;
      if (remainingTpm + neededTokens <= limits.tpm) {
        tpmWaitMs = Math.max(
          0,
          ROLLING_WINDOW_MS + ROLLING_WINDOW_SAFETY_PAD_MS - (nowMs - ev.timestampMs),
        );
        break;
      }
    }
  }

  return Math.max(rpmWaitMs, tpmWaitMs);
}

export interface EvaluatePreflightQuotaInput {
  ledger: QuotaScopeLedger;
  apiInputTokens: number;
  estimatedSchemaTokens: number;
  modelContextWindow: number;
  nowMs: number;
  minOutputReserve?: number;
}

/**
 * Pure Pre-Flight Fit & Quota Gate executed before `generateContent` (SPEC-01 §5.2 & §6.2).
 */
export function evaluatePreflightQuota(
  input: EvaluatePreflightQuotaInput,
): PreflightQuotaDecision {
  const {
    apiInputTokens,
    estimatedSchemaTokens,
    modelContextWindow,
    nowMs,
    minOutputReserve = MIN_OUTPUT_TOKENS_RESERVE,
  } = input;

  const cleanLedger = pruneExpiredQuotaEvents(input.ledger, nowMs);
  const usage = computeRollingUsage(cleanLedger, nowMs);
  const effectiveInputTokens = computeEffectiveInputTokens(
    apiInputTokens,
    estimatedSchemaTokens,
  );
  const msUntilReset = msUntilNextMidnightPt(nowMs);
  const limits = cleanLedger.limits;

  const baseDecision = {
    effectiveInputTokens,
    estimatedSchemaTokens,
    modelContextWindow,
    currentRpm: usage.currentRpm,
    currentTpm: usage.currentTpm,
    currentRpd: usage.currentRpd,
    limits,
    msUntilMidnightPt: msUntilReset,
  };

  // 1. Paid-only model observed on this project key
  if (cleanLedger.observedPaidOnly || cleanLedger.lockReason === 'paid_only') {
    return {
      ...baseDecision,
      status: 'block_paid_only',
      waitMs: 0,
    };
  }

  // 2. Hard context window overflow
  if (effectiveInputTokens + minOutputReserve > modelContextWindow) {
    return {
      ...baseDecision,
      status: 'block_context_window',
      waitMs: 0,
    };
  }

  // 3. Server-enforced RPD lock or local RPD ceiling reached
  if (
    cleanLedger.lockReason === 'rpd' &&
    cleanLedger.lockedUntilEpochMs !== null &&
    cleanLedger.lockedUntilEpochMs > nowMs
  ) {
    return {
      ...baseDecision,
      status: 'block_rpd_exhausted',
      waitMs: cleanLedger.lockedUntilEpochMs - nowMs,
    };
  }

  if (usage.currentRpd >= limits.rpd) {
    return {
      ...baseDecision,
      status: 'block_rpd_exhausted',
      waitMs: msUntilReset,
    };
  }

  // 4. Single request exceeds 90% of model's soft TPM ceiling (allow user confirmation or meta downgrade)
  if (effectiveInputTokens > Math.floor(SOFT_TPM_WARNING_RATIO * limits.tpm)) {
    return {
      ...baseDecision,
      status: 'warn_tpm_soft',
      waitMs: 0,
    };
  }

  // 5. Server-enforced RPM/TPM cooldown lock
  if (
    (cleanLedger.lockReason === 'rpm' || cleanLedger.lockReason === 'tpm') &&
    cleanLedger.lockedUntilEpochMs !== null &&
    cleanLedger.lockedUntilEpochMs > nowMs
  ) {
    return {
      ...baseDecision,
      status: 'wait_cooldown',
      waitMs: cleanLedger.lockedUntilEpochMs - nowMs,
    };
  }

  // 6. Local rolling 60s RPM or TPM saturation
  const rollingWaitMs = computeRollingWaitMs(
    usage.windowEvents,
    limits,
    usage.currentTpm,
    effectiveInputTokens,
    nowMs,
  );

  if (rollingWaitMs > 0) {
    return {
      ...baseDecision,
      status: 'wait_cooldown',
      waitMs: rollingWaitMs,
    };
  }

  return {
    ...baseDecision,
    status: 'ok',
    waitMs: 0,
  };
}

/**
 * Appends a completed inference attempt to the ledger (returning a new immutable object).
 */
export function recordQuotaEvent(
  ledger: QuotaScopeLedger,
  event: QuotaEvent,
  nowMs: number,
): QuotaScopeLedger {
  const clean = pruneExpiredQuotaEvents(ledger, nowMs);
  return {
    ...clean,
    events: [...clean.events, event],
  };
}

/**
 * Calibrates local ledger limits and locks from an authoritative server `429` error.
 */
export function applyServerViolationToLedger(
  ledger: QuotaScopeLedger,
  error: AiProviderError,
  nowMs: number,
): QuotaScopeLedger {
  const clean = pruneExpiredQuotaEvents(ledger, nowMs);
  const nextLimits: QuotaLimits = { ...clean.limits };
  const serverLimitVal = error.violation?.quotaValue;

  if (error.code === 'PAID_ONLY_MODEL_LIMIT_ZERO') {
    return {
      ...clean,
      observedPaidOnly: true,
      lockReason: 'paid_only',
      lockedUntilEpochMs: null,
    };
  }

  if (error.code === 'QUOTA_RPD_EXHAUSTED') {
    if (typeof serverLimitVal === 'number' && serverLimitVal > 0) {
      nextLimits.rpd = serverLimitVal;
      nextLimits.source = 'server_calibrated';
    }
    const resetAt = nowMs + msUntilNextMidnightPt(nowMs);
    return {
      ...clean,
      limits: nextLimits,
      lockReason: 'rpd',
      lockedUntilEpochMs: resetAt,
    };
  }

  if (error.code === 'QUOTA_TPM_EXCEEDED') {
    if (typeof serverLimitVal === 'number' && serverLimitVal > 0) {
      nextLimits.tpm = serverLimitVal;
      nextLimits.source = 'server_calibrated';
    }
    const waitMs = error.retryAfterMs ?? ROLLING_WINDOW_MS;
    return {
      ...clean,
      limits: nextLimits,
      lockReason: 'tpm',
      lockedUntilEpochMs: nowMs + waitMs,
    };
  }

  if (error.code === 'QUOTA_RPM_EXCEEDED') {
    if (typeof serverLimitVal === 'number' && serverLimitVal > 0) {
      nextLimits.rpm = serverLimitVal;
      nextLimits.source = 'server_calibrated';
    }
    const waitMs = error.retryAfterMs ?? ROLLING_WINDOW_MS;
    return {
      ...clean,
      limits: nextLimits,
      lockReason: 'rpm',
      lockedUntilEpochMs: nowMs + waitMs,
    };
  }

  return clean;
}