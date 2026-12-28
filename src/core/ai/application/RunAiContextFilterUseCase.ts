import type {
  AiDispositionPolicy,
  AiTaskBrief,
  ComposedCurationPrompt,
  ResponseValidationErrorCode,
} from '../domain/models/curation.types';
import { DEFAULT_AI_DISPOSITION_POLICY } from '../domain/models/curation.types';
import type {
  AiProviderError,
  GeminiModelInfo,
  ThinkingEffortPreset,
} from '../domain/models/gemini.types';
import type {
  PreflightQuotaDecision,
  QuotaScopeLedger,
} from '../domain/models/quota.types';
import type {
  AiFilterSession,
  AiPipelineStatus,
} from '../domain/models/session.types';
import type {
  CSharpMetaModeForAi,
  SnapshotBuildProgress,
  SnapshotScopeMode,
  StructureSnapshot,
} from '../domain/models/snapshot.types';
import type { GeminiKeyMeta } from '../domain/models/vault.types';
import type { IAiSessionRepoPort } from '../domain/ports/IAiSessionRepoPort';
import type { IKeyVaultPort } from '../domain/ports/IKeyVaultPort';
import type { ILlmProviderPort } from '../domain/ports/ILlmProviderPort';
import type { IQuotaLedgerPort } from '../domain/ports/IQuotaLedgerPort';
import { compileDualPolarityRules } from '../domain/algebra/DualPolarityCompiler';
import {
  isAiProviderException,
  scrubApiSecrets,
} from '../domain/gemini/GeminiErrorClassifier';
import { groundAiFilterResponse } from '../domain/grounding/PathGroundingEngine';
import {
  buildWorkspacePathIndex,
  type WorkspaceIndexNodeInput,
} from '../domain/grounding/WorkspacePathIndex';
import { computeFnv1a64Hex } from '../domain/prompting/AiTreeEncoder';
import { validateAndCleanAiResponse } from '../domain/prompting/AiResponseValidator';
import { AI_FILTER_RESPONSE_JSON_SCHEMA } from '../domain/prompting/GeminiResponseSchema';
import {
  composeCurationPrompt,
  validateTaskBrief,
} from '../domain/prompting/PromptComposer';
import {
  applyServerViolationToLedger,
  createInitialQuotaLedger,
  evaluatePreflightQuota,
  recordQuotaEvent,
} from '../domain/quota/FreeTierQuotaEngine';
import type {
  BuildStructureSnapshotUseCase,
  SnapshotWorkspaceNode,
} from './BuildStructureSnapshotUseCase';

const MAX_PROMPT_EXCERPT_CHARS = 2_048;
const textEncoder = new TextEncoder();

export interface RunAiWorkspaceNode
  extends SnapshotWorkspaceNode,
    Omit<WorkspaceIndexNodeInput, 'isGloballyIgnored' | 'isLocallyIgnored'> {}

export interface RunAiContextFilterParams {
  nodes: readonly RunAiWorkspaceNode[];
  rootName: string;
  sourceMode: 'browser-fs' | 'ide-sync';
  isRestoredFromProfile: boolean;
  baseMetricsMap?: Readonly<
    Record<string, { bytes: number; exactTokens: number | null }>
  >;
  keyId: string;
  model: GeminiModelInfo;
  taskBrief: AiTaskBrief;
  metaMode: CSharpMetaModeForAi;
  scopeMode: SnapshotScopeMode;
  dispositionPolicy?: AiDispositionPolicy;
  thinkingEffort?: ThinkingEffortPreset;
  includeThoughtSummary?: boolean;
  maxOutputTokens?: number;
  bypassSoftTpmWarning?: boolean;
  signal?: AbortSignal;
  onPhaseChange?: (
    status: AiPipelineStatus,
    progress?: { phase: string; processed: number; total: number; waitMs?: number },
  ) => void;
}

export interface PreparedAiFilterRun {
  keyId: string;
  keyMeta: GeminiKeyMeta;
  model: GeminiModelInfo;
  taskBrief: AiTaskBrief;
  rootName: string;
  sourceMode: 'browser-fs' | 'ide-sync';
  snapshot: StructureSnapshot;
  prompt: ComposedCurationPrompt;
  apiInputTokens: number;
  fromCountCache: boolean;
  ledger: QuotaScopeLedger;
  preflightDecision: PreflightQuotaDecision;
}

export type RunAiFilterOutcome =
  | {
      status: 'completed';
      session: AiFilterSession;
      prepared: PreparedAiFilterRun;
    }
  | {
      status: 'preflight_warning';
      prepared: PreparedAiFilterRun;
    }
  | {
      status: 'preflight_blocked';
      prepared: PreparedAiFilterRun;
      error: AiProviderError;
    }
  | {
      status: 'validation_error';
      prepared: PreparedAiFilterRun;
      code: ResponseValidationErrorCode;
      message: string;
      rawJsonText: string;
      thoughtSummary: string | null;
    }
  | {
      status: 'provider_error';
      prepared?: PreparedAiFilterRun;
      error: AiProviderError;
    };

export interface RunAiContextFilterUseCaseDeps {
  keyVault: IKeyVaultPort;
  llmProvider: ILlmProviderPort;
  quotaLedgerRepo: IQuotaLedgerPort;
  sessionRepo: IAiSessionRepoPort;
  buildSnapshot: BuildStructureSnapshotUseCase;
  nowImpl?: () => number;
}

function buildPreflightBlockError(
  decision: PreflightQuotaDecision,
  modelId: string,
): AiProviderError {
  if (decision.status === 'block_paid_only') {
    return {
      code: 'PAID_ONLY_MODEL_LIMIT_ZERO',
      httpStatus: null,
      apiStatus: 'PREFLIGHT_PAID_ONLY',
      message: `Model "${modelId}" previously reported limit: 0 on this key's Free Tier.`,
      retryable: false,
      violation: { model: modelId, quotaValue: 0 },
    };
  }

  if (decision.status === 'block_context_window') {
    return {
      code: 'CONTEXT_LENGTH_EXCEEDED',
      httpStatus: null,
      apiStatus: 'PREFLIGHT_CONTEXT_OVERFLOW',
      message: `Prompt (${decision.effectiveInputTokens.toLocaleString()} tokens) exceeds ${modelId}'s context window (${decision.modelContextWindow.toLocaleString()} tokens).`,
      retryable: false,
    };
  }

  if (decision.status === 'block_rpd_exhausted') {
    return {
      code: 'QUOTA_RPD_EXHAUSTED',
      httpStatus: null,
      apiStatus: 'PREFLIGHT_RPD_EXHAUSTED',
      message: `Daily Free-Tier request cap (${decision.limits.rpd} RPD) reached for "${modelId}".`,
      retryable: false,
      retryAfterMs: decision.waitMs,
    };
  }

  return {
    code: 'QUOTA_RPM_EXCEEDED',
    httpStatus: null,
    apiStatus: 'PREFLIGHT_COOLDOWN',
    message: `Rolling rate-limit cooldown active for "${modelId}". Please wait ${Math.ceil(decision.waitMs / 1000)}s.`,
    retryable: false,
    retryAfterMs: decision.waitMs,
  };
}

function toProviderError(err: unknown): AiProviderError {
  if (isAiProviderException(err)) {
    return err.details;
  }
  if (err instanceof DOMException && err.name === 'AbortError') {
    return {
      code: 'USER_ABORTED',
      httpStatus: null,
      apiStatus: 'ABORTED',
      message: 'Operation cancelled by user.',
      retryable: false,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    code: 'UNKNOWN_PROVIDER_ERROR',
    httpStatus: null,
    apiStatus: null,
    message: scrubApiSecrets(msg),
    retryable: false,
  };
}

/**
 * End-to-end AI Context Filter orchestrator (SPEC-01..05):
 *   Validate Brief -> Build Structure Snapshot -> Compose Prompt ->
 *   Zero-Quota CountTokens (cached) -> Free-Tier Quota Gate ->
 *   Gemini Structured Output -> Record Ledger -> 4-Stage Validation ->
 *   Zero-Trust Path Grounding -> Dual-Polarity Compilation -> Persist Session.
 */
export class RunAiContextFilterUseCase {
  private readonly keyVault: IKeyVaultPort;
  private readonly llmProvider: ILlmProviderPort;
  private readonly quotaLedgerRepo: IQuotaLedgerPort;
  private readonly sessionRepo: IAiSessionRepoPort;
  private readonly buildSnapshot: BuildStructureSnapshotUseCase;
  private readonly nowImpl: () => number;
  private readonly countTokensCache = new Map<string, number>();

  constructor(deps: RunAiContextFilterUseCaseDeps) {
    this.keyVault = deps.keyVault;
    this.llmProvider = deps.llmProvider;
    this.quotaLedgerRepo = deps.quotaLedgerRepo;
    this.sessionRepo = deps.sessionRepo;
    this.buildSnapshot = deps.buildSnapshot;
    this.nowImpl = deps.nowImpl ?? (() => Date.now());
  }

  /**
   * Zero-inference-quota pre-flight stage: builds snapshot, composes prompt, counts exact tokens
   * (with deterministic fingerprint caching), and evaluates the Free-Tier Fit Gate.
   */
  async preparePreflight(
    params: RunAiContextFilterParams,
  ): Promise<PreparedAiFilterRun> {
    const briefValidation = validateTaskBrief(params.taskBrief.rawText);
    if (!briefValidation.ok) {
      throw new Error(briefValidation.code);
    }

    const keys = await this.keyVault.listKeys();
    const keyMeta = keys.find((k) => k.id === params.keyId);
    if (!keyMeta) {
      throw new Error('KEY_NOT_FOUND');
    }

    // 1. Build Structure Snapshot (zero disk I/O when metaMode === 'off')
    params.onPhaseChange?.('building_snapshot', {
      phase: 'projecting',
      processed: 0,
      total: params.nodes.length,
    });

    const snapshot = await this.buildSnapshot.execute({
      nodes: params.nodes,
      rootName: params.rootName,
      sourceMode: params.sourceMode,
      scopeMode: params.scopeMode,
      metaMode: params.metaMode,
      isRestoredFromProfile: params.isRestoredFromProfile,
      baseMetricsMap: params.baseMetricsMap,
      signal: params.signal,
      onProgress: (p: SnapshotBuildProgress) => {
        params.onPhaseChange?.('building_snapshot', p);
      },
    });

    // 2. Compose hardened cross-lingual prompt
    const cleanTaskBrief: AiTaskBrief = {
      ...params.taskBrief,
      rawText: briefValidation.sanitizedText,
    };

    const prompt = composeCurationPrompt({
      taskBrief: cleanTaskBrief,
      snapshot,
      structuredJsonSupport: params.model.structuredJsonSupport,
    });

    // 3. Zero-quota exact token counting with deterministic fingerprint cache
    const countCacheKey = [
      params.model.id,
      snapshot.fingerprint,
      computeFnv1a64Hex(prompt.systemInstruction),
      computeFnv1a64Hex(prompt.userPrompt),
    ].join('::');

    let apiInputTokens = this.countTokensCache.get(countCacheKey);
    let fromCountCache = apiInputTokens !== undefined;

    if (apiInputTokens === undefined) {
      params.onPhaseChange?.('counting_tokens', {
        phase: 'counting_tokens',
        processed: 0,
        total: 1,
      });

      const secret = await this.keyVault.resolveSecretForExecution(
        params.keyId,
      );
      const countRes = await this.llmProvider.countTokens(
        secret,
        params.model.id,
        prompt.systemInstruction,
        prompt.userPrompt,
        params.signal,
      );
      apiInputTokens = countRes.totalTokens;
      this.countTokensCache.set(countCacheKey, apiInputTokens);
      fromCountCache = false;
    }

    // 4. Load/initialize quota ledger and evaluate Pre-Flight Fit Gate
    const nowMs = this.nowImpl();
    const storedLedger = await this.quotaLedgerRepo.getLedger(
      keyMeta.projectGroupId,
      params.model.id,
    );
    const ledger =
      storedLedger ??
      createInitialQuotaLedger(
        keyMeta.projectGroupId,
        params.model.id,
        params.model.defaultSoftLimits,
        nowMs,
      );

    const preflightDecision = evaluatePreflightQuota({
      ledger,
      apiInputTokens,
      estimatedSchemaTokens: prompt.estimatedSchemaTokens,
      modelContextWindow: params.model.inputTokenLimit,
      nowMs,
    });

    return {
      keyId: params.keyId,
      keyMeta,
      model: params.model,
      taskBrief: cleanTaskBrief,
      rootName: params.rootName,
      sourceMode: params.sourceMode,
      snapshot,
      prompt,
      apiInputTokens,
      fromCountCache,
      ledger,
      preflightDecision,
    };
  }

  /**
   * Dispatches a previously prepared run to Gemini, updates quota ledgers, validates JSON,
   * grounds paths against live workspace nodes, compiles canonical rules, and persists the session.
   */
  async executePreparedRun(
    prepared: PreparedAiFilterRun,
    params: Pick<
      RunAiContextFilterParams,
      | 'nodes'
      | 'dispositionPolicy'
      | 'thinkingEffort'
      | 'includeThoughtSummary'
      | 'maxOutputTokens'
      | 'signal'
      | 'onPhaseChange'
    >,
  ): Promise<RunAiFilterOutcome> {
    let secret: string;
    try {
      secret = await this.keyVault.resolveSecretForExecution(prepared.keyId);
    } catch (err) {
      return {
        status: 'provider_error',
        prepared,
        error: toProviderError(err),
      };
    }

    params.onPhaseChange?.('awaiting_gemini', {
      phase: 'awaiting_gemini',
      processed: 0,
      total: 1,
    });

    let genRes;
    try {
      genRes = await this.llmProvider.generateStructuredJson(secret, {
        model: prepared.model,
        systemInstruction: prepared.prompt.systemInstruction,
        userPrompt: prepared.prompt.userPrompt,
        responseJsonSchema:
          AI_FILTER_RESPONSE_JSON_SCHEMA as unknown as Record<string, unknown>,
        thinkingEffort: params.thinkingEffort,
        includeThoughtSummary: params.includeThoughtSummary,
        maxOutputTokens: params.maxOutputTokens,
        signal: params.signal,
        onRetryWait: ({ attempt, waitMs, reason }) => {
          params.onPhaseChange?.('retrying', {
            phase: reason,
            processed: attempt,
            total: 2,
            waitMs,
          });
        },
      });
    } catch (err) {
      const providerErr = toProviderError(err);

      // Persist authoritative server 429 calibrations & limit:0 paid-only flags immediately
      if (
        providerErr.code === 'PAID_ONLY_MODEL_LIMIT_ZERO' ||
        providerErr.code === 'QUOTA_RPD_EXHAUSTED' ||
        providerErr.code === 'QUOTA_TPM_EXCEEDED' ||
        providerErr.code === 'QUOTA_RPM_EXCEEDED'
      ) {
        const updatedLedger = applyServerViolationToLedger(
          prepared.ledger,
          providerErr,
          this.nowImpl(),
        );
        await this.quotaLedgerRepo.saveLedger(updatedLedger);
      }

      return {
        status: 'provider_error',
        prepared,
        error: providerErr,
      };
    }

    // Record successful inference consumption in persistent Free-Tier quota ledger
    const completedAt = this.nowImpl();
    const updatedLedger = recordQuotaEvent(
      prepared.ledger,
      {
        timestampMs: completedAt,
        inputTokens:
          genRes.usage.promptTokenCount > 0
            ? genRes.usage.promptTokenCount
            : prepared.preflightDecision.effectiveInputTokens,
        outputTokens: genRes.usage.candidatesTokenCount,
        thoughtTokens: genRes.usage.thoughtsTokenCount,
        succeeded: true,
      },
      completedAt,
    );
    await this.quotaLedgerRepo.saveLedger(updatedLedger);

    // 4-Stage Response Validation & Degeneracy Guard
    const validated = validateAndCleanAiResponse(genRes.rawJsonText, {
      rootName: prepared.rootName,
    });

    if (!validated.ok) {
      return {
        status: 'validation_error',
        prepared,
        code: validated.code,
        message: validated.message,
        rawJsonText: genRes.rawJsonText,
        thoughtSummary: genRes.thoughtSummary,
      };
    }

    // Zero-Trust Path Grounding & Dual-Polarity Compilation
    params.onPhaseChange?.('grounding', {
      phase: 'grounding',
      processed: 0,
      total: 1,
    });

    const pathIndex = buildWorkspacePathIndex({
      nodes: params.nodes,
      rootName: prepared.rootName,
      sourceMode: prepared.sourceMode,
    });

    const groundingReport = groundAiFilterResponse(
      validated.response,
      pathIndex,
    );

    const activeFilePaths = params.nodes
      .filter(
        (n) =>
          !n.isDirectory &&
          n.depth > 0 &&
          !n.isIgnored &&
          !n.isGloballyIgnored &&
          !n.isLocallyIgnored,
      )
      .map((n) => n.relativePath);

    const compiledRuleSet = compileDualPolarityRules({
      polarity: validated.response.polarity,
      groundedItems: groundingReport.items,
      activeFilePaths,
    });

    const policy: AiDispositionPolicy = {
      ...DEFAULT_AI_DISPOSITION_POLICY,
      ...(params.dispositionPolicy ?? {}),
    };

    const userPromptBytes = textEncoder.encode(
      prepared.prompt.userPrompt,
    ).byteLength;

    const session: AiFilterSession = {
      id: crypto.randomUUID(),
      workspaceRootName: prepared.rootName,
      createdAt: completedAt,
      updatedAt: completedAt,
      taskBrief: prepared.taskBrief,
      modelId: prepared.model.id,
      modelDisplayName: prepared.model.displayName,
      keyLabelSnapshot: prepared.keyMeta.label,
      snapshotMeta: {
        fingerprint: prepared.snapshot.fingerprint,
        metaMode: prepared.snapshot.metaMode,
        scopeMode: prepared.snapshot.scopeMode,
        activeFileCount: prepared.snapshot.activeFileCount,
        estimatedWireTokens: prepared.snapshot.estimatedWireTokens,
      },
      promptPreview: {
        systemInstruction: prepared.prompt.systemInstruction,
        userPromptByteLength: userPromptBytes,
        userPromptExcerpt: prepared.prompt.userPrompt.slice(
          0,
          MAX_PROMPT_EXCERPT_CHARS,
        ),
      },
      rawResponse: {
        rawJsonText: genRes.rawJsonText,
        thoughtSummary: genRes.thoughtSummary,
        finishReason: genRes.finishReason,
        usage: genRes.usage,
        latencyMs: genRes.latencyMs,
        schemaFallbackUsed: genRes.schemaCompatibilityFallbackUsed,
      },
      structuredResponse: validated.response,
      validationWarnings: validated.warnings,
      groundingReport,
      compiledRuleSet,
      dispositionPolicy: policy,
      userOverrides: {},
      isWorkspaceDrifted: false,
    };

    await this.sessionRepo.saveSession(session);

    return {
      status: 'completed',
      session,
      prepared,
    };
  }

  /**
   * Full end-to-end execution entry point (Pre-Flight -> Gate -> Gemini -> Ground -> Compile -> Persist).
   */
  async execute(params: RunAiContextFilterParams): Promise<RunAiFilterOutcome> {
    let prepared: PreparedAiFilterRun;
    try {
      prepared = await this.preparePreflight(params);
    } catch (err) {
      return {
        status: 'provider_error',
        error: toProviderError(err),
      };
    }

    const decision = prepared.preflightDecision;

    if (
      decision.status === 'block_paid_only' ||
      decision.status === 'block_context_window' ||
      decision.status === 'block_rpd_exhausted' ||
      decision.status === 'wait_cooldown'
    ) {
      return {
        status: 'preflight_blocked',
        prepared,
        error: buildPreflightBlockError(decision, prepared.model.id),
      };
    }

    if (decision.status === 'warn_tpm_soft' && !params.bypassSoftTpmWarning) {
      params.onPhaseChange?.('preflight_warning');
      return {
        status: 'preflight_warning',
        prepared,
      };
    }

    return this.executePreparedRun(prepared, params);
  }

  clearCountCache(): void {
    this.countTokensCache.clear();
  }
}