import { describe, it, expect } from 'vitest';
import {
  applyServerViolationToLedger,
  computeEffectiveInputTokens,
  createInitialQuotaLedger,
  evaluatePreflightQuota,
  getPacificDayKey,
  msUntilNextMidnightPt,
  recordQuotaEvent,
} from '@/core/ai/domain/quota/FreeTierQuotaEngine';
import type { QuotaLimits } from '@/core/ai/domain/models/quota.types';

const FLASH_LIMITS: QuotaLimits = {
  rpm: 5,
  tpm: 250_000,
  rpd: 20,
  source: 'default_heuristic',
};

describe('FreeTierQuotaEngine — Rolling Windows, Pre-Flight Gate & DST-Safe Midnight PT', () => {
  it('computes exact Midnight PT transitions across PST, PDT, 23h Spring-Forward, and 25h Fall-Back DST days', () => {
    // 1. Standard Winter (PST = UTC-8): 2026-01-15 23:00:00 PST == 2026-01-16T07:00:00Z
    const winterEpoch = Date.parse('2026-01-16T07:00:00.000Z');
    expect(getPacificDayKey(winterEpoch)).toBe('2026-01-15');
    expect(msUntilNextMidnightPt(winterEpoch)).toBe(3_600_000); // Exactly 1 hour until 08:00Z

    // 2. Standard Summer (PDT = UTC-7): 2026-07-15 23:00:00 PDT == 2026-07-16T06:00:00Z
    const summerEpoch = Date.parse('2026-07-16T06:00:00.000Z');
    expect(getPacificDayKey(summerEpoch)).toBe('2026-07-15');
    expect(msUntilNextMidnightPt(summerEpoch)).toBe(3_600_000); // Exactly 1 hour until 07:00Z

    // 3. Spring-Forward 23-hour day (2026-03-08): 00:00 PST (08:00Z) -> 00:00 PDT next day (07:00Z)
    const springStart = Date.parse('2026-03-08T08:00:00.000Z');
    expect(getPacificDayKey(springStart)).toBe('2026-03-08');
    expect(msUntilNextMidnightPt(springStart)).toBe(23 * 3_600_000);

    // 4. Fall-Back 25-hour day (2026-11-01): 00:00 PDT (07:00Z) -> 00:00 PST next day (08:00Z)
    const fallStart = Date.parse('2026-11-01T07:00:00.000Z');
    expect(getPacificDayKey(fallStart)).toBe('2026-11-01');
    expect(msUntilNextMidnightPt(fallStart)).toBe(25 * 3_600_000);
  });

  it('enforces exact rolling 60-second RPM/TPM boundaries at 59,999ms vs 60,001ms', () => {
    const t0 = Date.parse('2026-06-10T18:00:00.000Z');
    let ledger = createInitialQuotaLedger('grp-1', 'gemini-3.8-flash', FLASH_LIMITS, t0);

    // Fill all 5 RPM slots at t0
    for (let i = 0; i < 5; i++) {
      ledger = recordQuotaEvent(
        ledger,
        { timestampMs: t0 + i * 100, inputTokens: 10_000, outputTokens: 500, thoughtTokens: 200, succeeded: true },
        t0 + i * 100,
      );
    }

    // At t0 + 59,999ms: still 5 requests in rolling window -> wait_cooldown
    const at59999 = evaluatePreflightQuota({
      ledger,
      apiInputTokens: 10_000,
      estimatedSchemaTokens: 410,
      modelContextWindow: 1_048_576,
      nowMs: t0 + 59_999,
    });
    expect(at59999.status).toBe('wait_cooldown');
    expect(at59999.currentRpm).toBe(5);
    expect(at59999.waitMs).toBeGreaterThan(0);

    // At t0 + 60,001ms: first event aged out -> 4 RPM in window -> ok!
    const at60001 = evaluatePreflightQuota({
      ledger,
      apiInputTokens: 10_000,
      estimatedSchemaTokens: 410,
      modelContextWindow: 1_048_576,
      nowMs: t0 + 60_001,
    });
    expect(at60001.status).toBe('ok');
    expect(at60001.currentRpm).toBe(4);
  });

  it('triggers soft TPM warning, hard context block, RPD block, and server calibration accurately', () => {
    const t0 = Date.parse('2026-06-10T18:00:00.000Z');
    let ledger = createInitialQuotaLedger(
      'grp-1',
      'gemini-4-hydrogen',
      { rpm: 5, tpm: 125_000, rpd: 20, source: 'default_heuristic' },
      t0,
    );

    // Effective token formula includes schema + 2% safety buffer
    expect(computeEffectiveInputTokens(10_000, 410)).toBe(10_000 + 410 + 256);
    expect(computeEffectiveInputTokens(100_000, 410)).toBe(100_000 + 410 + 2_000);

    // Rivne full C# meta (~180k) against 125k TPM -> warn_tpm_soft (0 RPD wasted!)
    const softWarn = evaluatePreflightQuota({
      ledger,
      apiInputTokens: 180_000,
      estimatedSchemaTokens: 410,
      modelContextWindow: 1_048_576,
      nowMs: t0,
    });
    expect(softWarn.status).toBe('warn_tpm_soft');

    // Context window overflow -> hard block
    const ctxBlock = evaluatePreflightQuota({
      ledger,
      apiInputTokens: 1_046_000,
      estimatedSchemaTokens: 410,
      modelContextWindow: 1_048_576,
      nowMs: t0,
    });
    expect(ctxBlock.status).toBe('block_context_window');

    // Server RPD 429 calibrates ceiling and locks until Midnight PT
    ledger = applyServerViolationToLedger(
      ledger,
      {
        code: 'QUOTA_RPD_EXHAUSTED',
        httpStatus: 429,
        apiStatus: 'RESOURCE_EXHAUSTED',
        message: 'Daily limit reached',
        retryable: false,
        violation: { quotaValue: 15 },
      },
      t0,
    );
    expect(ledger.limits.rpd).toBe(15);
    expect(ledger.limits.source).toBe('server_calibrated');

    const rpdBlocked = evaluatePreflightQuota({
      ledger,
      apiInputTokens: 10_000,
      estimatedSchemaTokens: 410,
      modelContextWindow: 1_048_576,
      nowMs: t0 + 1000,
    });
    expect(rpdBlocked.status).toBe('block_rpd_exhausted');

    // Next Pacific day automatically unlocks RPD!
    const nextDay = t0 + msUntilNextMidnightPt(t0) + 1000;
    const unlocked = evaluatePreflightQuota({
      ledger,
      apiInputTokens: 10_000,
      estimatedSchemaTokens: 410,
      modelContextWindow: 1_048_576,
      nowMs: nextDay,
    });
    expect(unlocked.status).toBe('ok');
    expect(unlocked.currentRpd).toBe(0);

    // Server limit: 0 locks permanently as paid_only across days
    const paidLocked = applyServerViolationToLedger(
      ledger,
      {
        code: 'PAID_ONLY_MODEL_LIMIT_ZERO',
        httpStatus: 429,
        apiStatus: 'RESOURCE_EXHAUSTED',
        message: 'limit: 0',
        retryable: false,
        violation: { quotaValue: 0 },
      },
      nextDay,
    );
    expect(
      evaluatePreflightQuota({
        ledger: paidLocked,
        apiInputTokens: 10_000,
        estimatedSchemaTokens: 410,
        modelContextWindow: 1_048_576,
        nowMs: nextDay + 86_400_000,
      }).status,
    ).toBe('block_paid_only');
  });
});