import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import { DatabaseService } from '@/core/services/DatabaseService';
import { IndexedDbAiSessionRepo } from '@/core/ai/infrastructure/storage/IndexedDbAiSessionRepo';
import { IndexedDbQuotaLedgerRepo } from '@/core/ai/infrastructure/storage/IndexedDbQuotaLedgerRepo';
import { DEFAULT_AI_DISPOSITION_POLICY } from '@/core/ai/domain/models/curation.types';
import type { AiFilterSession } from '@/core/ai/domain/models/session.types';
import type { QuotaScopeLedger } from '@/core/ai/domain/models/quota.types';

function createMockSession(
  id: string,
  workspaceRootName: string,
  updatedAt: number,
  excerptLength = 100,
): AiFilterSession {
  return {
    id,
    workspaceRootName,
    createdAt: updatedAt - 1000,
    updatedAt,
    taskBrief: {
      rawText: `Task ${id} on ${workspaceRootName}`,
      strictness: 'conservative',
      targetExcludeDisposition: 'demote_to_meta_only',
    },
    modelId: 'gemini-3.8-flash',
    modelDisplayName: 'Gemini 3.8 Flash',
    keyLabelSnapshot: 'Personal Free',
    snapshotMeta: {
      fingerprint: '0123456789abcdef',
      metaMode: 'off',
      scopeMode: 'all_eligible',
      activeFileCount: 608,
      estimatedWireTokens: 9_800,
    },
    promptPreview: {
      systemInstruction: 'SYS',
      userPromptByteLength: 40_000,
      userPromptExcerpt: 'X'.repeat(excerptLength),
    },
    rawResponse: {
      rawJsonText: '{}',
      thoughtSummary: null,
      finishReason: 'STOP',
      usage: {
        promptTokenCount: 10_000,
        candidatesTokenCount: 400,
        thoughtsTokenCount: 0,
        totalTokenCount: 10_400,
      },
      latencyMs: 2_300,
      schemaFallbackUsed: false,
    },
    structuredResponse: {
      strategy_summary: 'Summary',
      polarity: 'exclude_list',
      primary_targets: [],
      exceptions: [],
      review_candidates: [],
    },
    validationWarnings: [],
    groundingReport: {
      items: [],
      summary: {
        totalRules: 0,
        exactCount: 0,
        normalizedCount: 0,
        alreadyIgnoredCount: 0,
        highConfidenceFixCount: 0,
        fuzzySuggestionCount: 0,
        ambiguousCount: 0,
        ghostCount: 0,
        pendingUserActionCount: 2,
      },
      groundingDurationMs: 1.5,
    },
    compiledRuleSet: {
      defaultVerdict: 'keep',
      ruleMap: {},
      ruleMetadataMap: {},
      diagnostics: {
        polarity: 'exclude_list',
        defaultVerdict: 'keep',
        totalInputRules: 0,
        canonicalRuleCount: 0,
        redundantRulesPruned: 0,
        samePathConflicts: [],
        extremeExclusionWarning: false,
        resolvedCounts: { keepFiles: 200, reviewFiles: 12, excludeFiles: 396 },
      },
    },
    dispositionPolicy: { ...DEFAULT_AI_DISPOSITION_POLICY },
    userOverrides: {},
    isWorkspaceDrifted: false,
  };
}

describe('IndexedDbAiSessionRepo & IndexedDbQuotaLedgerRepo', () => {
  const activeDbs: DatabaseService[] = [];

  function makeDb(): DatabaseService {
    const db = new DatabaseService(`SessionRepoDB_${crypto.randomUUID()}`);
    activeDbs.push(db);
    return db;
  }

  afterEach(() => {
    for (const db of activeDbs) db.close();
    activeDbs.length = 0;
  });

  it('persists sessions, queries by workspaceRootName descending, truncates huge excerpts, and enforces 30-session LRU cap', async () => {
    const db = makeDb();
    const repo = new IndexedDbAiSessionRepo({ db, maxSessions: 30 });

    // Insert 35 sessions across two workspaces (with oversized excerpt on s-34)
    for (let i = 0; i < 35; i++) {
      const root = i % 2 === 0 ? 'Rivne' : 'OtherApp';
      await repo.saveSession(
        createMockSession(`s-${i}`, root, 1_700_000_000_000 + i * 1_000, i === 34 ? 5_000 : 80),
      );
    }

    const allSummaries = await repo.getAllSessionSummaries();
    expect(allSummaries).toHaveLength(30);
    // Oldest 5 sessions (s-0 .. s-4) evicted; newest s-34 is first
    expect(allSummaries[0].id).toBe('s-34');
    expect(allSummaries[allSummaries.length - 1].id).toBe('s-5');

    const loadedNewest = await repo.getSessionById('s-34');
    expect(loadedNewest).not.toBeNull();
    expect(loadedNewest!.promptPreview.userPromptExcerpt.length).toBe(2_048);

    const rivneSummaries = await repo.getSessionsForWorkspace('Rivne');
    expect(rivneSummaries.every((s) => s.workspaceRootName === 'Rivne')).toBe(true);
    expect(rivneSummaries[0].id).toBe('s-34');
    expect(rivneSummaries[0].excludeCount).toBe(396);
    expect(rivneSummaries[0].pendingDiscrepancies).toBe(2);

    await repo.deleteSession('s-34');
    expect(await repo.getSessionById('s-34')).toBeNull();
  });

  it('prunes stale heuristic quota ledgers while preserving observedPaidOnly and server_calibrated ceilings', async () => {
    const db = makeDb();
    const repo = new IndexedDbQuotaLedgerRepo(db);

    const defaultStale: QuotaScopeLedger = {
      scopeModelKey: 'grp-1::gemini-3.5-flash-lite',
      projectGroupId: 'grp-1',
      modelId: 'gemini-3.5-flash-lite',
      pacificDayKey: '2026-12-27',
      limits: { rpm: 15, tpm: 250_000, rpd: 500, source: 'default_heuristic' },
      events: [{ timestampMs: 1, inputTokens: 1000, outputTokens: 100, thoughtTokens: 0, succeeded: true }],
      observedPaidOnly: false,
      lockedUntilEpochMs: null,
      lockReason: null,
    };

    const calibratedStale: QuotaScopeLedger = {
      scopeModelKey: 'grp-1::gemini-3.8-flash',
      projectGroupId: 'grp-1',
      modelId: 'gemini-3.8-flash',
      pacificDayKey: '2026-12-27',
      limits: { rpm: 5, tpm: 250_000, rpd: 15, source: 'server_calibrated' },
      events: [{ timestampMs: 1, inputTokens: 5000, outputTokens: 200, thoughtTokens: 0, succeeded: true }],
      observedPaidOnly: false,
      lockedUntilEpochMs: 999_999_999,
      lockReason: 'rpd',
    };

    const paidOnlyStale: QuotaScopeLedger = {
      scopeModelKey: 'grp-1::gemini-4-neon',
      projectGroupId: 'grp-1',
      modelId: 'gemini-4-neon',
      pacificDayKey: '2026-12-27',
      limits: { rpm: 5, tpm: 250_000, rpd: 20, source: 'default_heuristic' },
      events: [],
      observedPaidOnly: true,
      lockedUntilEpochMs: null,
      lockReason: 'paid_only',
    };

    await repo.saveLedger(defaultStale);
    await repo.saveLedger(calibratedStale);
    await repo.saveLedger(paidOnlyStale);

    const prunedCount = await repo.pruneStaleDays('2026-12-28');
    expect(prunedCount).toBe(3);

    // Heuristic stale ledger deleted
    expect(await repo.getLedger('grp-1', 'gemini-3.5-flash-lite')).toBeNull();

    // Calibrated ledger retained with rolled day, cleared events & cleared RPD lock
    const rolledCalibrated = await repo.getLedger('grp-1', 'gemini-3.8-flash');
    expect(rolledCalibrated?.pacificDayKey).toBe('2026-12-28');
    expect(rolledCalibrated?.events).toEqual([]);
    expect(rolledCalibrated?.lockReason).toBeNull();
    expect(rolledCalibrated?.limits.rpd).toBe(15);

    // Paid-only observation strictly preserved across days
    const paidIds = await repo.getObservedPaidOnlyModelIds('grp-1');
    expect(paidIds.has('gemini-4-neon')).toBe(true);
  });
});