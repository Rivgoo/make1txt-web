import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import { DatabaseService } from '@/core/services/DatabaseService';
import {
  getAiContainer,
  overrideAiContainerForTests,
  resetAiContainer,
} from '@/core/ai/aiContainer';
import { BuildStructureSnapshotUseCase } from '@/core/ai/application/BuildStructureSnapshotUseCase';
import {
  RunAiContextFilterUseCase,
  type RunAiWorkspaceNode,
} from '@/core/ai/application/RunAiContextFilterUseCase';
import { classifySingleModel } from '@/core/ai/domain/gemini/GeminiModelClassifier';
import { CSharpMetaCache } from '@/core/ai/infrastructure/cache/CSharpMetaCache';
import { WebCryptoKeyVault } from '@/core/ai/infrastructure/crypto/WebCryptoKeyVault';
import { GeminiRestClient } from '@/core/ai/infrastructure/gemini/GeminiRestClient';
import { IndexedDbAiSessionRepo } from '@/core/ai/infrastructure/storage/IndexedDbAiSessionRepo';
import { IndexedDbQuotaLedgerRepo } from '@/core/ai/infrastructure/storage/IndexedDbQuotaLedgerRepo';
import { buildRivneGoldenWorkspace } from '../fixtures/rivne-golden-tree';
import { MockGeminiTransport } from '../fixtures/mock-gemini-transport';
import {
  COUNT_TOKENS_SUCCESS,
  ERROR_400_SCHEMA_REJECTED,
  ERROR_401_INVALID_KEY,
  ERROR_429_LIMIT_ZERO,
  ERROR_429_RPD,
  ERROR_429_RPM_SHORT,
  ERROR_503_UNAVAILABLE,
  GENERATE_FINISH_MAX_TOKENS,
  GENERATE_FINISH_SAFETY,
  GENERATE_SUCCESS_WITH_THOUGHTS,
  SAMPLE_CURATION_JSON,
} from '../fixtures/gemini-api-fixtures';

const TEST_KEY = 'AIzaSyPhase07ChaosTestKey1234567890ABCD';

const FLASH_38 = classifySingleModel({
  name: 'models/gemini-3.8-flash',
  displayName: 'Gemini 3.8 Flash',
  supportedGenerationMethods: ['generateContent', 'countTokens'],
  inputTokenLimit: 1_048_576,
  outputTokenLimit: 65_536,
})!;

const GEMMA_4 = classifySingleModel({
  name: 'models/gemma-4-27b-it',
  displayName: 'Gemma 4 27B IT',
  supportedGenerationMethods: ['generateContent'],
  inputTokenLimit: 131_072,
  outputTokenLimit: 8_192,
})!;

describe('RunAiContextFilterUseCase — Full Pipeline & 18-Scenario Chaos Fault-Injection Harness', () => {
  const activeDbs: DatabaseService[] = [];

  async function createHarness(options?: { nowMs?: number }) {
    const db = new DatabaseService(`RunUseCaseDB_${crypto.randomUUID()}`);
    activeDbs.push(db);
    const keyVault = new WebCryptoKeyVault({ db });
    await keyVault.initialize();
    const keyMeta = await keyVault.saveKey({
      label: 'Personal Free',
      rawSecret: TEST_KEY,
      storageMode: 'ram_only',
    });

    const transport = new MockGeminiTransport();
    const llmProvider = new GeminiRestClient({
      fetchImpl: transport.fetchImpl,
      sleepImpl: async () => {},
      randomImpl: () => 0,
    });
    const quotaLedgerRepo = new IndexedDbQuotaLedgerRepo(db);
    const sessionRepo = new IndexedDbAiSessionRepo({ db });
    const buildSnapshot = new BuildStructureSnapshotUseCase(
      new CSharpMetaCache(),
      { useWorker: false },
    );

    const nowMs = options?.nowMs ?? Date.parse('2026-06-15T18:00:00.000Z');
    const useCase = new RunAiContextFilterUseCase({
      keyVault,
      llmProvider,
      quotaLedgerRepo,
      sessionRepo,
      buildSnapshot,
      nowImpl: () => nowMs,
    });

    const ws = buildRivneGoldenWorkspace('browser-fs');
    const nodes = ws.nodes as RunAiWorkspaceNode[];

    const baseParams = {
      nodes,
      rootName: 'Rivne',
      sourceMode: 'browser-fs' as const,
      isRestoredFromProfile: false,
      keyId: keyMeta.id,
      model: FLASH_38,
      taskBrief: {
        rawText: 'Працюю над системою гідрології в Rivne: макро-тайли та водні шейдери.',
        strictness: 'conservative' as const,
        targetExcludeDisposition: 'demote_to_meta_only' as const,
      },
      metaMode: 'off' as const,
      scopeMode: 'all_eligible' as const,
    };

    return {
      db,
      keyVault,
      keyMeta,
      transport,
      quotaLedgerRepo,
      sessionRepo,
      useCase,
      baseParams,
    };
  }

  afterEach(() => {
    resetAiContainer();
    for (const db of activeDbs) db.close();
    activeDbs.length = 0;
  });

  it('executes full happy path, caches countTokens on identical rerun (C16), and persists session & quota', async () => {
    const { useCase, transport, sessionRepo, quotaLedgerRepo, keyMeta, baseParams } =
      await createHarness();

    transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      { status: 200, json: GENERATE_SUCCESS_WITH_THOUGHTS },
    );

    const res1 = await useCase.execute(baseParams);
    expect(res1.status).toBe('completed');
    if (res1.status !== 'completed') return;

    expect(res1.prepared.fromCountCache).toBe(false);
    expect(res1.session.workspaceRootName).toBe('Rivne');
    expect(res1.session.rawResponse.thoughtSummary).toContain('Hydrology');
    expect(
      res1.session.compiledRuleSet.ruleMap[
        'Rivne/Assets/_Project/Scripts/Code/Base/Core/Gameplay/Audio'
      ],
    ).toBe('exclude');
    expect(
      res1.session.compiledRuleSet.ruleMap[
        'Rivne/Assets/_Project/Scripts/Code/World/Native/Terrain/Macro'
      ],
    ).toBe('review');

    // Session persisted to IndexedDB ai_sessions & quota logged to ai_quota_ledger
    const stored = await sessionRepo.getSessionById(res1.session.id);
    expect(stored?.id).toBe(res1.session.id);
    const ledger = await quotaLedgerRepo.getLedger(
      keyMeta.projectGroupId,
      FLASH_38.id,
    );
    expect(ledger?.events).toHaveLength(1);

    // C16: Identical rerun hits countTokens cache -> only 1 HTTP call (generateContent), 0 countTokens calls!
    transport.enqueue({ status: 200, json: GENERATE_SUCCESS_WITH_THOUGHTS });
    const res2 = await useCase.execute(baseParams);
    expect(res2.status).toBe('completed');
    if (res2.status === 'completed') {
      expect(res2.prepared.fromCountCache).toBe(true);
    }
    expect(transport.requests).toHaveLength(3); // 1 countTokens + 2 generateContent
  });

  it('handles C01 (401 auth), C02 (429 limit:0 -> persistent preflight block), and C03 (429 RPD -> persistent block)', async () => {
    // C01: 401 Invalid API Key on countTokens
    const h1 = await createHarness();
    h1.transport.enqueue({ status: 401, json: ERROR_401_INVALID_KEY });
    const r1 = await h1.useCase.execute(h1.baseParams);
    expect(r1.status).toBe('provider_error');
    if (r1.status === 'provider_error') {
      expect(r1.error.code).toBe('INVALID_API_KEY');
    }
    expect(h1.transport.requests).toHaveLength(1);

    // C02: 429 limit:0 marks model paid-only; second run blocks BEFORE generateContent (0 inference calls!)
    const h2 = await createHarness();
    h2.transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      { status: 429, json: ERROR_429_LIMIT_ZERO },
    );
    const r2a = await h2.useCase.execute(h2.baseParams);
    expect(r2a.status).toBe('provider_error');
    if (r2a.status === 'provider_error') {
      expect(r2a.error.code).toBe('PAID_ONLY_MODEL_LIMIT_ZERO');
    }
    const r2b = await h2.useCase.execute(h2.baseParams);
    expect(r2b.status).toBe('preflight_blocked');
    if (r2b.status === 'preflight_blocked') {
      expect(r2b.error.code).toBe('PAID_ONLY_MODEL_LIMIT_ZERO');
    }
    expect(h2.transport.requests).toHaveLength(2); // Zero extra HTTP calls!

    // C03: 429 RPD calibrates ceiling & blocks subsequent call at preflight
    const h3 = await createHarness();
    h3.transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      { status: 429, json: ERROR_429_RPD },
    );
    const r3a = await h3.useCase.execute(h3.baseParams);
    expect(r3a.status).toBe('provider_error');
    const r3b = await h3.useCase.execute(h3.baseParams);
    expect(r3b.status).toBe('preflight_blocked');
    if (r3b.status === 'preflight_blocked') {
      expect(r3b.error.code).toBe('QUOTA_RPD_EXHAUSTED');
    }
  });

  it('handles C04 (soft TPM pause & confirm resume), C05 (context overflow block), C06 (short RPM retry), and C07 (503 retry)', async () => {
    // C04: Soft TPM warning (>90% of 250k = 230k tokens) pauses at preflight_warning with 0 generate calls!
    const h4 = await createHarness();
    h4.transport.enqueue({ status: 200, json: { totalTokens: 230_000 } });
    const warnRes = await h4.useCase.execute(h4.baseParams);
    expect(warnRes.status).toBe('preflight_warning');
    expect(h4.transport.requests).toHaveLength(1);

    // User clicks "Proceed Anyway" -> executes prepared run directly
    if (warnRes.status === 'preflight_warning') {
      h4.transport.enqueue({ status: 200, json: GENERATE_SUCCESS_WITH_THOUGHTS });
      const resumed = await h4.useCase.executePreparedRun(warnRes.prepared, {
        nodes: h4.baseParams.nodes,
      });
      expect(resumed.status).toBe('completed');
    }

    // C05: Hard context window overflow (> 1,048,576) -> preflight_blocked
    const h5 = await createHarness();
    h5.transport.enqueue({ status: 200, json: { totalTokens: 1_046_000 } });
    const ctxBlock = await h5.useCase.execute(h5.baseParams);
    expect(ctxBlock.status).toBe('preflight_blocked');
    if (ctxBlock.status === 'preflight_blocked') {
      expect(ctxBlock.error.code).toBe('CONTEXT_LENGTH_EXCEEDED');
    }

    // C06 & C07: Short RPM 429 + transient 503 auto-recover cleanly
    const phases: string[] = [];
    const h6 = await createHarness();
    h6.transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      { status: 429, json: ERROR_429_RPM_SHORT },
      { status: 503, json: ERROR_503_UNAVAILABLE },
      { status: 200, json: GENERATE_SUCCESS_WITH_THOUGHTS },
    );
    const recovered = await h6.useCase.execute({
      ...h6.baseParams,
      onPhaseChange: (s) => phases.push(s),
    });
    expect(recovered.status).toBe('completed');
    expect(phases).toContain('retrying');
  });

  it('handles C08 (MAX_TOKENS), C09 (SAFETY), C10 (SCHEMA_REJECTED fallback), and C11 (Gemma fenced prose)', async () => {
    // C08: MAX_TOKENS
    const h8 = await createHarness();
    h8.transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      { status: 200, json: GENERATE_FINISH_MAX_TOKENS },
    );
    const r8 = await h8.useCase.execute(h8.baseParams);
    expect(r8.status).toBe('provider_error');
    if (r8.status === 'provider_error') {
      expect(r8.error.code).toBe('TRUNCATED_MAX_TOKENS');
    }

    // C09: SAFETY block
    const h9 = await createHarness();
    h9.transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      { status: 200, json: GENERATE_FINISH_SAFETY },
    );
    const r9 = await h9.useCase.execute(h9.baseParams);
    expect(r9.status).toBe('provider_error');
    if (r9.status === 'provider_error') {
      expect(r9.error.code).toBe('SAFETY_OR_POLICY_BLOCK');
    }

    // C10: 400 SCHEMA_REJECTED -> automatic responseSchema fallback
    const h10 = await createHarness();
    h10.transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      { status: 400, json: ERROR_400_SCHEMA_REJECTED },
      { status: 200, json: GENERATE_SUCCESS_WITH_THOUGHTS },
    );
    const r10 = await h10.useCase.execute(h10.baseParams);
    expect(r10.status).toBe('completed');
    if (r10.status === 'completed') {
      expect(r10.session.rawResponse.schemaFallbackUsed).toBe(true);
    }

    // C11: Gemma prompt_only markdown fenced JSON
    const h11 = await createHarness();
    h11.transport.enqueue(
      { status: 200, json: { totalTokens: 8_500 } },
      {
        status: 200,
        json: {
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [{ text: `Here is the JSON:\n\`\`\`json\n${SAMPLE_CURATION_JSON}\n\`\`\`` }],
              },
            },
          ],
        },
      },
    );
    const r11 = await h11.useCase.execute({
      ...h11.baseParams,
      model: GEMMA_4,
    });
    expect(r11.status).toBe('completed');
    if (r11.status === 'completed') {
      expect(
        r11.session.validationWarnings.some(
          (w) => w.code === 'STRIPPED_MARKDOWN_FENCE',
        ),
      ).toBe(true);
    }
  });

  it('handles C12 (empty include), C13 (root exclude), C14 (hallucinations pending), C15 (abort), C17 (short brief) & C18 (container DI)', async () => {
    // C12: Degenerate empty include_list
    const h12 = await createHarness();
    h12.transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      {
        status: 200,
        json: {
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      strategy_summary: 'Oops',
                      polarity: 'include_list',
                      primary_targets: [],
                      exceptions: [],
                      review_candidates: [],
                    }),
                  },
                ],
              },
            },
          ],
        },
      },
    );
    const r12 = await h12.useCase.execute(h12.baseParams);
    expect(r12.status).toBe('validation_error');
    if (r12.status === 'validation_error') {
      expect(r12.code).toBe('DEGENERATE_EMPTY_INCLUDE');
      expect(r12.rawJsonText).toContain('include_list');
    }

    // C13: Degenerate root exclude
    const h13 = await createHarness();
    h13.transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      {
        status: 200,
        json: {
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      strategy_summary: 'Bad',
                      polarity: 'exclude_list',
                      primary_targets: [{ path: '.', reason: 'All' }],
                      exceptions: [],
                      review_candidates: [],
                    }),
                  },
                ],
              },
            },
          ],
        },
      },
    );
    const r13 = await h13.useCase.execute(h13.baseParams);
    expect(r13.status).toBe('validation_error');
    if (r13.status === 'validation_error') {
      expect(r13.code).toBe('DEGENERATE_ROOT_EXCLUDE');
    }

    // C14: Mixed exact + typo + ambiguous + ghost -> zero silent fuzzy/ambiguous exclusions!
    const h14 = await createHarness();
    h14.transport.enqueue(
      { status: 200, json: COUNT_TOKENS_SUCCESS },
      {
        status: 200,
        json: {
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      strategy_summary: 'Mixed grounding test',
                      polarity: 'exclude_list',
                      primary_targets: [
                        {
                          path: 'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntergation',
                          reason: 'Typo',
                        },
                        { path: 'ConsoleIntegration', reason: 'Ambiguous' },
                        {
                          path: 'Assets/_Project/Scripts/Code/World/Hydrology/FakeGhost.cs',
                          reason: 'Ghost',
                        },
                      ],
                      exceptions: [],
                      review_candidates: [],
                    }),
                  },
                ],
              },
            },
          ],
        },
      },
    );
    const r14 = await h14.useCase.execute(h14.baseParams);
    expect(r14.status).toBe('completed');
    if (r14.status === 'completed') {
      expect(r14.session.groundingReport.summary.pendingUserActionCount).toBe(3);
      expect(Object.keys(r14.session.compiledRuleSet.ruleMap)).toEqual([]);
    }

    // C15: User AbortSignal cancels cleanly with 0 quota events recorded
    const h15 = await createHarness();
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const r15 = await h15.useCase.execute({
      ...h15.baseParams,
      signal: abortCtrl.signal,
    });
    expect(r15.status).toBe('provider_error');
    if (r15.status === 'provider_error') {
      expect(r15.error.code).toBe('USER_ABORTED');
    }
    expect(
      await h15.quotaLedgerRepo.getLedger(h15.keyMeta.projectGroupId, FLASH_38.id),
    ).toBeNull();

    // C17: Short brief (<10 chars) blocked before any network call
    const h17 = await createHarness();
    const r17 = await h17.useCase.execute({
      ...h17.baseParams,
      taskBrief: { ...h17.baseParams.taskBrief, rawText: 'fix' },
    });
    expect(r17.status).toBe('provider_error');
    expect(h17.transport.requests).toHaveLength(0);

    // C18: Composition Root DI override & reset
    const defaultC = getAiContainer();
    const overridden = overrideAiContainerForTests({
      runContextFilter: h14.useCase,
    });
    expect(getAiContainer().runContextFilter).toBe(h14.useCase);
    expect(overridden.keyVault).toBe(defaultC.keyVault);
    resetAiContainer();
    expect(getAiContainer().runContextFilter).not.toBe(h14.useCase);
  });
});