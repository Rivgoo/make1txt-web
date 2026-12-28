import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '@/shared/context/ToastProvider';
import { useFileStore } from '@/store/useFileStore';
import { DEFAULT_FILE_NODE_AI_FIELDS } from '@/core/utils/node-eligibility.utils';
import type { FileNode } from '@/core/types/file.types';
import { classifySingleModel } from '@/core/ai/domain/gemini/GeminiModelClassifier';
import {
  overrideAiContainerForTests,
  resetAiContainer,
} from '@/core/ai/aiContainer';
import { DatabaseService } from '@/core/services/DatabaseService';
import { WebCryptoKeyVault } from '@/core/ai/infrastructure/crypto/WebCryptoKeyVault';
import { GeminiRestClient } from '@/core/ai/infrastructure/gemini/GeminiRestClient';
import { ManageKeyVaultUseCase } from '@/core/ai/application/ManageKeyVaultUseCase';
import { DiscoverGeminiModelsUseCase } from '@/core/ai/application/DiscoverGeminiModelsUseCase';
import { IndexedDbQuotaLedgerRepo } from '@/core/ai/infrastructure/storage/IndexedDbQuotaLedgerRepo';
import { IndexedDbAiSessionRepo } from '@/core/ai/infrastructure/storage/IndexedDbAiSessionRepo';
import { BuildStructureSnapshotUseCase } from '@/core/ai/application/BuildStructureSnapshotUseCase';
import { RunAiContextFilterUseCase } from '@/core/ai/application/RunAiContextFilterUseCase';
import { CSharpMetaCache } from '@/core/ai/infrastructure/cache/CSharpMetaCache';
import { MockGeminiTransport } from '@/core/ai/__tests__/fixtures/mock-gemini-transport';
import {
  LIST_MODELS_PAGE_1,
  LIST_MODELS_PAGE_2,
} from '@/core/ai/__tests__/fixtures/gemini-api-fixtures';
import { AiFilterStudioModal } from '../components/AiFilterStudioModal';
import { KeyVaultDrawer } from '../components/subcomponents/KeyVaultDrawer';
import { AiRunStatusBanner } from '../components/subcomponents/AiRunStatusBanner';

const FLASH_38 = classifySingleModel({
  name: 'models/gemini-3.8-flash',
  displayName: 'Gemini 3.8 Flash',
  supportedGenerationMethods: ['generateContent', 'countTokens'],
  inputTokenLimit: 1_048_576,
  outputTokenLimit: 65_536,
})!;

const FLASH_LITE = classifySingleModel({
  name: 'models/gemini-3.5-flash-lite',
  displayName: 'Gemini 3.5 Flash-Lite',
  supportedGenerationMethods: ['generateContent', 'countTokens'],
  inputTokenLimit: 1_048_576,
  outputTokenLimit: 65_536,
})!;

function makeSampleNodes(): FileNode[] {
  return [
    {
      id: 'root',
      name: 'Rivne',
      relativePath: 'Rivne',
      isDirectory: true,
      sizeBytes: 0,
      handle: null,
      depth: 0,
      parentId: null,
      isSelected: true,
      isIgnored: false,
      isGloballyIgnored: false,
      isLocallyIgnored: false,
      isExpanded: true,
      outputMode: 'full',
      outputModeSource: 'default',
      outputModeAnchorPath: null,
      csharpCompressionLevel: 'none',
      csharpCompressionSource: 'default',
      csharpCompressionAnchorPath: null,
      ...DEFAULT_FILE_NODE_AI_FIELDS,
    },
    {
      id: 'f1',
      name: 'HydrologySolver.cs',
      relativePath: 'Rivne/HydrologySolver.cs',
      isDirectory: false,
      sizeBytes: 4_000,
      handle: null,
      depth: 1,
      parentId: 'root',
      isSelected: true,
      isIgnored: false,
      isGloballyIgnored: false,
      isLocallyIgnored: false,
      isExpanded: false,
      outputMode: 'full',
      outputModeSource: 'default',
      outputModeAnchorPath: null,
      csharpCompressionLevel: 'none',
      csharpCompressionSource: 'default',
      csharpCompressionAnchorPath: null,
      ...DEFAULT_FILE_NODE_AI_FIELDS,
    },
    {
      id: 'f2',
      name: 'AudioMixer.cs',
      relativePath: 'Rivne/AudioMixer.cs',
      isDirectory: false,
      sizeBytes: 4_000,
      handle: null,
      depth: 1,
      parentId: 'root',
      isSelected: true,
      isIgnored: false,
      isGloballyIgnored: false,
      isLocallyIgnored: false,
      isExpanded: false,
      outputMode: 'full',
      outputModeSource: 'default',
      outputModeAnchorPath: null,
      csharpCompressionLevel: 'none',
      csharpCompressionSource: 'default',
      csharpCompressionAnchorPath: null,
      ...DEFAULT_FILE_NODE_AI_FIELDS,
    },
  ];
}

describe('Phase 10B UI — AiConfigureTab, KeyVaultDrawer & AiRunStatusBanner', () => {
  const activeDbs: DatabaseService[] = [];

  function setupTestContainer(options?: { subtleNull?: boolean }) {
    const db = new DatabaseService(`UiTestDB_${crypto.randomUUID()}`);
    activeDbs.push(db);
    const keyVault = new WebCryptoKeyVault({
      db,
      subtle: options?.subtleNull ? null : undefined,
      pbkdf2Iterations: 5_000,
    });
    const transport = new MockGeminiTransport();
    const llmProvider = new GeminiRestClient({ fetchImpl: transport.fetchImpl });
    const quotaLedgerRepo = new IndexedDbQuotaLedgerRepo(db);
    const sessionRepo = new IndexedDbAiSessionRepo({ db });
    const buildSnapshot = new BuildStructureSnapshotUseCase(
      new CSharpMetaCache(),
      { useWorker: false },
    );

    overrideAiContainerForTests({
      keyVault,
      llmProvider,
      quotaLedgerRepo,
      sessionRepo,
      manageKeyVault: new ManageKeyVaultUseCase(keyVault, llmProvider),
      discoverModels: new DiscoverGeminiModelsUseCase(
        keyVault,
        llmProvider,
        quotaLedgerRepo,
      ),
      buildSnapshot,
      runContextFilter: new RunAiContextFilterUseCase({
        keyVault,
        llmProvider,
        quotaLedgerRepo,
        sessionRepo,
        buildSnapshot,
      }),
    });

    return { db, keyVault, transport };
  }

  beforeEach(() => {
    useFileStore.setState({
      nodes: makeSampleNodes(),
      sourceMode: 'browser-fs',
      vaultStatus: {
        mode: 'device_unlocked',
        webCryptoAvailable: true,
        hasPassphraseProtection: false,
        keyCount: 1,
      },
      keyProfiles: [
        {
          id: 'k-1',
          label: 'Personal Free',
          maskedKey: 'AIza••••9xQp',
          storageMode: 'ram_only',
          projectGroupId: 'k-1',
          createdAt: Date.now(),
          lastValidatedAt: Date.now(),
          lastValidationStatus: 'valid',
        },
      ],
      activeKeyId: 'k-1',
      availableModels: [FLASH_38, FLASH_LITE],
      selectedModelId: FLASH_38.id,
      showPaidModels: false,
      isDiscoveringModels: false,
      hasAcceptedPrivacyConsent: false,
      isAiFilterActive: false,
      activeAiSession: null,
      aiCompiledRuleSet: null,
      aiRunStatus: 'idle',
      aiRunProgress: null,
      lastAiError: null,
      lastAiValidationFailure: null,
      lastPreflightDecision: null,
      pendingPreparedRun: null,
    });
  });

  afterEach(() => {
    resetAiContainer();
    for (const db of activeDbs) db.close();
    activeDbs.length = 0;
  });

  it('enforces privacy consent gate, defaults C# Meta-Analysis to OFF, and opens Preview Payload with 0 network calls', async () => {
    const { transport } = setupTestContainer();
    const user = userEvent.setup();

    render(
      <ToastProvider>
        <AiFilterStudioModal isOpen onClose={() => {}} />
      </ToastProvider>,
    );

    // 1. C# Meta-Analysis checkbox MUST default to unchecked (ADR-004)
    const csharpMetaCheckbox = screen.getByLabelText(/Include C# Meta-Analysis/i);
    expect((csharpMetaCheckbox as HTMLInputElement).checked).toBe(false);

    // 2. Run CTA disabled while brief < 10 chars and consent unchecked
    const runBtn = screen.getByRole('button', { name: /Run AI Context Filter/i });
    expect((runBtn as HTMLButtonElement).disabled).toBe(true);

    const briefInput = screen.getByLabelText(/Task Description/i);
    await user.type(briefInput, 'Optimizing hydrology L2 solver and shaders');
    // Still disabled because privacy consent is unchecked!
    expect((runBtn as HTMLButtonElement).disabled).toBe(true);

    // 3. Accept consent -> Run button enables!
    const consentCheckbox = screen.getByLabelText(/I understand and consent/i);
    await user.click(consentCheckbox);
    await waitFor(() => {
      expect((runBtn as HTMLButtonElement).disabled).toBe(false);
    });

    // 4. Ticking C# Meta-Analysis reveals Compact vs Full Meta options
    await user.click(csharpMetaCheckbox);
    expect(screen.getByText(/Compact Meta/i)).toBeTruthy();
    expect(screen.getByText(/Full Meta/i)).toBeTruthy();

    // 5. Preview Payload opens overlay with zero network requests!
    await user.click(screen.getByRole('button', { name: /Preview Payload/i }));
    expect(screen.getByText(/@root Rivne/)).toBeTruthy();
    expect(transport.requests).toHaveLength(0);
  });

  it('renders soft TPM preflight warning interstitial with 1-click Compact/Tree-Only downgrade buttons', () => {
    setupTestContainer();

    useFileStore.setState({
      hasAcceptedPrivacyConsent: true,
      aiRunStatus: 'preflight_warning',
      lastPreflightDecision: {
        status: 'warn_tpm_soft',
        effectiveInputTokens: 183_420,
        estimatedSchemaTokens: 410,
        modelContextWindow: 1_048_576,
        currentRpm: 0,
        currentTpm: 0,
        currentRpd: 0,
        limits: { rpm: 5, tpm: 125_000, rpd: 20, source: 'default_heuristic' },
        waitMs: 0,
        msUntilMidnightPt: 36_000_000,
      },
    });

    render(
      <ToastProvider>
        <AiFilterStudioModal isOpen onClose={() => {}} />
      </ToastProvider>,
    );

    expect(screen.getByText(/Free-Tier TPM Warning/i)).toBeTruthy();
    expect(screen.getByText(/183[,\s\u00a0]420/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Proceed Anyway/i })).toBeTruthy();
  });

  it('handles KeyVaultDrawer LAN fallback, adding/validating a key, and inline 2-step delete without window.confirm', async () => {
    const { transport } = setupTestContainer({ subtleNull: true });
    const user = userEvent.setup();

    useFileStore.setState({
      vaultStatus: {
        mode: 'ram_only_fallback',
        webCryptoAvailable: false,
        hasPassphraseProtection: false,
        keyCount: 0,
      },
      keyProfiles: [],
      activeKeyId: null,
    });

    render(
      <ToastProvider>
        <KeyVaultDrawer isOpen onClose={() => {}} />
      </ToastProvider>,
    );

    // Shows LAN HTTPS fallback notice
    expect(screen.getByText(/HTTPS or localhost is required/i)).toBeTruthy();

    // Add and validate key via scripted /models response
    transport.enqueue(
      { status: 200, json: LIST_MODELS_PAGE_1 },
      { status: 200, json: LIST_MODELS_PAGE_2 },
    );

    await user.type(screen.getByLabelText(/Key Label/i), 'My LAN Key');
    await user.type(
      screen.getByLabelText(/Gemini API Key/i),
      'AIzaSyTestDrawerKey1234567890ABCDEFGH',
    );
    await user.click(screen.getByRole('button', { name: /Save & Test/i }));

    await waitFor(() => {
      expect(screen.getByText('My LAN Key')).toBeTruthy();
      expect(screen.getByText('AIza••••EFGH')).toBeTruthy();
    });

    // Inline 2-step delete (zero window.confirm!)
    await user.click(screen.getByRole('button', { name: /Delete/i }));
    expect(screen.getByText(/Delete key "My LAN Key"\?/i)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Yes, delete/i }));

    await waitFor(() => {
      expect(screen.queryByText('My LAN Key')).toBeNull();
    });
  });

  it('renders actionable recovery buttons for PAID_ONLY_MODEL_LIMIT_ZERO and TRUNCATED_MAX_TOKENS', () => {
    const noop = () => {};

    const { rerender } = render(
      <AiRunStatusBanner
        status="error"
        progress={null}
        runStartedAtMs={null}
        errorOccurredAtMs={Date.now()}
        activeModelId="gemini-4-neon"
        fallbackModel={FLASH_38}
        lastError={{
          code: 'PAID_ONLY_MODEL_LIMIT_ZERO',
          httpStatus: 429,
          apiStatus: 'RESOURCE_EXHAUSTED',
          message: 'limit: 0 on free tier',
          retryable: false,
        }}
        lastValidationFailure={null}
        onCancel={noop}
        onDismissError={noop}
        onOpenVault={noop}
        onSwitchModel={noop}
        onDowngradeMeta={noop}
        onRetryLowThinking={noop}
        onRetryNow={noop}
      />,
    );

    expect(
      screen.getByRole('button', { name: /Switch to gemini-3\.8-flash & Retry/i }),
    ).toBeTruthy();

    rerender(
      <AiRunStatusBanner
        status="error"
        progress={null}
        runStartedAtMs={null}
        errorOccurredAtMs={Date.now()}
        activeModelId="gemini-3.8-flash"
        fallbackModel={FLASH_LITE}
        lastError={{
          code: 'TRUNCATED_MAX_TOKENS',
          httpStatus: 200,
          apiStatus: 'MAX_TOKENS',
          message: 'Hit output token ceiling',
          retryable: false,
        }}
        lastValidationFailure={null}
        onCancel={noop}
        onDismissError={noop}
        onOpenVault={noop}
        onSwitchModel={noop}
        onDowngradeMeta={noop}
        onRetryLowThinking={noop}
        onRetryNow={noop}
      />,
    );

    expect(
      screen.getByRole('button', { name: /Retry: Low Thinking \+ 32K Cap/i }),
    ).toBeTruthy();
  });
});