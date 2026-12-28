import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '@/shared/context/ToastProvider';
import { useFileStore } from '@/store/useFileStore';
import { DEFAULT_FILE_NODE_AI_FIELDS } from '@/core/utils/node-eligibility.utils';
import { computeNodes } from '@/store/helpers/node.helper';
import type { FileNode } from '@/core/types/file.types';
import type { AiFilterSession } from '@/core/ai/domain/models/session.types';
import { AiFilterStudioModal } from '../components/AiFilterStudioModal';

function makeNode(
  id: string,
  name: string,
  relativePath: string,
  isDirectory: boolean,
  depth: number,
  parentId: string | null,
  sizeBytes = 4_000,
): FileNode {
  return {
    id,
    name,
    relativePath,
    isDirectory,
    sizeBytes: isDirectory ? 0 : sizeBytes,
    handle: null,
    depth,
    parentId,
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
  };
}

function makeWorkspaceNodes(): FileNode[] {
  return [
    makeNode('r', 'Rivne', 'Rivne', true, 0, null),
    makeNode('d-w', 'World', 'Rivne/World', true, 1, 'r'),
    makeNode('d-wh', 'Hydrology', 'Rivne/World/Hydrology', true, 2, 'd-w'),
    makeNode(
      'f-h1',
      'HydrologyMacroTileStreamingCoordinator.cs',
      'Rivne/World/Hydrology/HydrologyMacroTileStreamingCoordinator.cs',
      false,
      3,
      'd-wh',
      12_000,
    ),
    makeNode('d-wt', 'Terrain', 'Rivne/World/Terrain', true, 2, 'd-w'),
    makeNode('f-t1', 'FastScape.cs', 'Rivne/World/Terrain/FastScape.cs', false, 3, 'd-wt', 10_000),
    makeNode('d-wp', 'Physics', 'Rivne/World/Physics', true, 2, 'd-w'),
    makeNode('f-p1', 'ColliderBake.cs', 'Rivne/World/Physics/ColliderBake.cs', false, 3, 'd-wp', 8_000),
    makeNode('d-b', 'Base', 'Rivne/Base', true, 1, 'r'),
    makeNode('d-bc', 'Core', 'Rivne/Base/Core', true, 2, 'd-b'),
    makeNode('d-bca', 'Audio', 'Rivne/Base/Core/Audio', true, 3, 'd-bc'),
    makeNode('f-a1', 'IAudio.cs', 'Rivne/Base/Core/Audio/IAudio.cs', false, 4, 'd-bca', 4_000),
    makeNode('d-bu', 'Unity', 'Rivne/Base/Unity', true, 2, 'd-b'),
    makeNode('d-bua', 'Audio', 'Rivne/Base/Unity/Audio', true, 3, 'd-bu'),
    makeNode('f-a2', 'AudioService.cs', 'Rivne/Base/Unity/Audio/AudioService.cs', false, 4, 'd-bua', 6_000),
    makeNode('d-buc', 'ConsoleIntegration', 'Rivne/Base/Unity/ConsoleIntegration', true, 3, 'd-bu'),
    makeNode('f-c1', 'Shell.cs', 'Rivne/Base/Unity/ConsoleIntegration/Shell.cs', false, 4, 'd-buc', 6_000),
  ];
}

function makeRichSession(options?: { xssPayload?: boolean }): AiFilterSession {
  const xssStr = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  const summary = options?.xssPayload
    ? `Summary with ${xssStr}`
    : 'Conservative exclude_list for Hydrology work.';

  const rawJson = JSON.stringify({
    strategy_summary: summary,
    polarity: 'exclude_list',
    primary_targets: [
      { path: 'Base/Unity/ConsoleIntergation', reason: options?.xssPayload ? xssStr : 'Typo' },
      { path: 'Audio', reason: 'Ambiguous audio' },
      { path: 'World/Hydrology/WaterPhysicsManager.cs', reason: 'Ghost file' },
    ],
    exceptions: [],
    review_candidates: [
      { path: 'World/Terrain', leaning: 'likely_keep', reason: options?.xssPayload ? xssStr : 'Feeds DEM' },
      { path: 'World/Physics', leaning: 'likely_exclude', reason: 'Collider baking' },
    ],
  });

  return {
    id: 'sess-p11',
    workspaceRootName: 'Rivne',
    createdAt: Date.now() - 5000,
    updatedAt: Date.now(),
    taskBrief: {
      rawText: 'Working on Hydrology solver and streaming',
      strictness: 'conservative',
      targetExcludeDisposition: 'demote_to_meta_only',
    },
    modelId: 'gemini-3.8-flash',
    modelDisplayName: 'Gemini 3.8 Flash',
    keyLabelSnapshot: 'Personal Free',
    snapshotMeta: {
      fingerprint: 'abcdef0123456789',
      metaMode: 'off',
      scopeMode: 'all_eligible',
      activeFileCount: 6,
      estimatedWireTokens: 420,
    },
    promptPreview: {
      systemInstruction: 'SYSTEM_INSTRUCTION_TEST',
      userPromptByteLength: 1024,
      userPromptExcerpt: '@root Rivne\n@dir World/Hydrology',
    },
    rawResponse: {
      rawJsonText: rawJson,
      thoughtSummary: 'Examining Hydrology dependencies...',
      finishReason: 'STOP',
      usage: {
        promptTokenCount: 1000,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 300,
        totalTokenCount: 1500,
      },
      latencyMs: 2100,
      schemaFallbackUsed: false,
    },
    structuredResponse: {
      strategy_summary: summary,
      polarity: 'exclude_list',
      primary_targets: [
        { path: 'Base/Unity/ConsoleIntergation', reason: 'Typo' },
        { path: 'Audio', reason: 'Ambiguous audio' },
        { path: 'World/Hydrology/WaterPhysicsManager.cs', reason: 'Ghost file' },
      ],
      exceptions: [],
      review_candidates: [
        { path: 'World/Terrain', leaning: 'likely_keep', reason: options?.xssPayload ? xssStr : 'Feeds DEM' },
        { path: 'World/Physics', leaning: 'likely_exclude', reason: 'Collider baking' },
      ],
    },
    validationWarnings: [],
    groundingReport: {
      items: [
        {
          id: 'r-high',
          bucket: 'primary',
          rawAiPath: 'Base/Unity/ConsoleIntergation',
          normalizedPath: 'Base/Unity/ConsoleIntergation',
          normalizationSteps: [],
          reason: 'Typo',
          status: 'high_confidence_fix',
          resolvedPaths: [],
          candidates: [
            {
              canonicalPath: 'Base/Unity/ConsoleIntegration',
              nodeRelativePath: 'Rivne/Base/Unity/ConsoleIntegration',
              isDirectory: true,
              descendantFileCount: 1,
              confidence: 0.97,
              matchReason: 'segment_typo',
            },
          ],
          userResolution: 'pending',
        },
        {
          id: 'r-ambig',
          bucket: 'primary',
          rawAiPath: 'Audio',
          normalizedPath: 'Audio',
          normalizationSteps: [],
          reason: 'Ambiguous audio',
          status: 'ambiguous',
          resolvedPaths: [],
          candidates: [
            {
              canonicalPath: 'Base/Core/Audio',
              nodeRelativePath: 'Rivne/Base/Core/Audio',
              isDirectory: true,
              descendantFileCount: 1,
              confidence: 0.92,
              matchReason: 'basename_collision',
            },
            {
              canonicalPath: 'Base/Unity/Audio',
              nodeRelativePath: 'Rivne/Base/Unity/Audio',
              isDirectory: true,
              descendantFileCount: 1,
              confidence: 0.92,
              matchReason: 'basename_collision',
            },
          ],
          userResolution: 'pending',
        },
        {
          id: 'r-ghost',
          bucket: 'primary',
          rawAiPath: 'World/Hydrology/WaterPhysicsManager.cs',
          normalizedPath: 'World/Hydrology/WaterPhysicsManager.cs',
          normalizationSteps: [],
          reason: 'Ghost file',
          status: 'unresolved_ghost',
          resolvedPaths: [],
          candidates: [],
          userResolution: 'pending',
        },
        {
          id: 'r-rev1',
          bucket: 'review',
          rawAiPath: 'World/Terrain',
          normalizedPath: 'World/Terrain',
          normalizationSteps: [],
          reason: options?.xssPayload ? xssStr : 'Feeds DEM',
          leaning: 'likely_keep',
          status: 'exact',
          resolvedPaths: ['Rivne/World/Terrain'],
          candidates: [],
          userResolution: 'auto_accepted',
        },
        {
          id: 'r-rev2',
          bucket: 'review',
          rawAiPath: 'World/Physics',
          normalizedPath: 'World/Physics',
          normalizationSteps: [],
          reason: 'Collider baking',
          leaning: 'likely_exclude',
          status: 'exact',
          resolvedPaths: ['Rivne/World/Physics'],
          candidates: [],
          userResolution: 'auto_accepted',
        },
      ],
      summary: {
        totalRules: 5,
        exactCount: 2,
        normalizedCount: 0,
        alreadyIgnoredCount: 0,
        highConfidenceFixCount: 1,
        fuzzySuggestionCount: 0,
        ambiguousCount: 1,
        ghostCount: 1,
        pendingUserActionCount: 3,
      },
      groundingDurationMs: 1.2,
    },
    compiledRuleSet: {
      defaultVerdict: 'keep',
      ruleMap: {
        'Rivne/World/Terrain': 'review',
        'Rivne/World/Physics': 'review',
      },
      ruleMetadataMap: {
        'Rivne/World/Terrain': {
          verdict: 'review',
          reason: options?.xssPayload ? xssStr : 'Feeds DEM',
          leaning: 'likely_keep',
          sourceRuleId: 'r-rev1',
        },
        'Rivne/World/Physics': {
          verdict: 'review',
          reason: 'Collider baking',
          leaning: 'likely_exclude',
          sourceRuleId: 'r-rev2',
        },
      },
      diagnostics: {
        polarity: 'exclude_list',
        defaultVerdict: 'keep',
        totalInputRules: 2,
        canonicalRuleCount: 2,
        redundantRulesPruned: 0,
        samePathConflicts: [],
        extremeExclusionWarning: false,
        resolvedCounts: { keepFiles: 4, reviewFiles: 2, excludeFiles: 0 },
      },
    },
    dispositionPolicy: {
      onExclude: 'demote_to_meta_only',
      onUnresolvedReview: 'keep_full',
    },
    userOverrides: {},
    isWorkspaceDrifted: false,
  };
}

describe('Phase 11 UI — Review Studio, Discrepancy Resolver, Path Picker, Inspector & XSS Guard', () => {
  beforeEach(() => {
    const session = makeRichSession();
    const nodes = makeWorkspaceNodes();

    useFileStore.setState({
      nodes,
      sourceMode: 'browser-fs',
      isAiFilterActive: true,
      activeAiSession: session,
      aiCompiledRuleSet: session.compiledRuleSet,
      aiDispositionPolicy: session.dispositionPolicy,
      aiUserOverrides: {},
      aiRunStatus: 'idle',
      lastAiError: null,
      lastAiValidationFailure: null,
      recentAiSessions: [
        {
          id: 'sess-older',
          workspaceRootName: 'Rivne',
          updatedAt: Date.now() - 60_000,
          taskSummary: 'Previous RTS Camera curation',
          modelId: 'gemini-3.5-flash-lite',
          polarity: 'exclude_list',
          excludeCount: 400,
          reviewCount: 3,
          pendingDiscrepancies: 0,
        },
      ],
    });

    useFileStore.setState((s) => ({ nodes: computeNodes(s) }));
  });

  it('auto-routes to Discrepancies when pending > 0, approves batch high-conf, resolves 1-to-many Audio, and remaps Ghost via keyboard PathPicker', async () => {
    const user = userEvent.setup();

    render(
      <ToastProvider>
        <AiFilterStudioModal isOpen onClose={() => {}} />
      </ToastProvider>,
    );

    // Smart FSM default tab routing -> opens Discrepancies tab because 3 pending!
    expect(screen.getByText(/HIGH CONFIDENCE FIX \(97%\)/i)).toBeTruthy();
    expect(screen.getByText(/AMBIGUOUS COLLISION \(2 matches\)/i)).toBeTruthy();
    expect(screen.getByText(/NOT FOUND \/ GHOST/i)).toBeTruthy();

    // 1. Approve All High-Confidence -> approves ONLY ConsoleIntergation (leaving 2 pending!)
    await user.click(
      screen.getByRole('button', { name: /Approve All High-Confidence \(1\)/i }),
    );
    expect(
      useFileStore.getState().aiCompiledRuleSet?.ruleMap[
        'Rivne/Base/Unity/ConsoleIntegration'
      ],
    ).toBe('exclude');
    expect(screen.queryByText(/HIGH CONFIDENCE FIX/i)).toBeNull();
    expect(screen.getByText(/AMBIGUOUS COLLISION/i)).toBeTruthy();

    // 2. 1-to-many disambiguation on Audio: check both matches & click Apply Selected (2)
    await user.click(screen.getByLabelText(/Base\/Core\/Audio/i));
    await user.click(screen.getByLabelText(/Base\/Unity\/Audio/i));
    await user.click(
      screen.getByRole('button', { name: /Apply Selected \(2\)/i }),
    );
    expect(
      useFileStore.getState().aiCompiledRuleSet?.ruleMap['Rivne/Base/Core/Audio'],
    ).toBe('exclude');
    expect(
      useFileStore.getState().aiCompiledRuleSet?.ruleMap['Rivne/Base/Unity/Audio'],
    ).toBe('exclude');

    // 3. Locate ghost via WorkspacePathPicker using CamelCase acronym "HMTS" + Enter!
    await user.click(
      screen.getByRole('button', { name: /Locate File \/ Folder/i }),
    );
    const pickerInput = screen.getByPlaceholderText(/camelCase initials/i);
    await user.clear(pickerInput);
    await user.type(pickerInput, 'HMTS{Enter}');

    expect(
      useFileStore.getState().aiCompiledRuleSet?.ruleMap[
        'Rivne/World/Hydrology/HydrologyMacroTileStreamingCoordinator.cs'
      ],
    ).toBe('exclude');
    expect(screen.getByText(/All Paths Grounded Cleanly/i)).toBeTruthy();
  });

  it('supports two-tier Review triage, Follow AI Leaning bulk action, and Locate in Tree callback', async () => {
    const user = userEvent.setup();
    const onLocate = vi.fn();

    render(
      <ToastProvider>
        <AiFilterStudioModal
          isOpen
          initialTab="review"
          onClose={() => {}}
          onLocateNodeInTree={onLocate}
        />
      </ToastProvider>,
    );

    expect(screen.getByText('World/Terrain')).toBeTruthy();
    expect(screen.getByText('World/Physics')).toBeTruthy();

    // Locate in Tree triggers callback with full FileNode relativePath
    const locateBtns = screen.getAllByRole('button', { name: /Locate in Tree/i });
    await user.click(locateBtns[0]);
    expect(onLocate).toHaveBeenCalledWith('Rivne/World/Terrain');

    // Bulk Follow AI Leaning resolves World/Terrain -> keep, World/Physics -> exclude (0 unresolved!)
    await user.click(
      screen.getByRole('button', { name: /Follow AI Leaning/i }),
    );
    expect(useFileStore.getState().aiUserOverrides).toEqual({
      'Rivne/World/Terrain': 'keep',
      'Rivne/World/Physics': 'exclude',
    });
    expect(useFileStore.getState().getStats().aiUnresolvedReviewFiles).toBe(0);
  });

  it('renders Inspector JSON, Reasoning, History and neutralizes XSS payloads strictly (zero <script>/<img> DOM nodes)', async () => {
    const user = userEvent.setup();
    const xssSession = makeRichSession({ xssPayload: true });
    useFileStore.setState({
      activeAiSession: xssSession,
      aiCompiledRuleSet: xssSession.compiledRuleSet,
    });

    const { container } = render(
      <ToastProvider>
        <AiFilterStudioModal isOpen initialTab="review" onClose={() => {}} />
      </ToastProvider>,
    );

    // Switch to Inspector tab -> check JSON & Reasoning & History
    await user.click(screen.getByRole('tab', { name: /Inspector & History/i }));
    expect(screen.getByText(/gemini-3\.8-flash/)).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: /^Reasoning$/i }));
    expect(screen.getByText(/Examining Hydrology dependencies/)).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: /History \(1\)/i }));
    expect(screen.getByText(/Previous RTS Camera curation/)).toBeTruthy();

    // XSS Negative Proof: ZERO injected <script> or <img> nodes anywhere in rendered DOM!
    expect(container.querySelectorAll('script')).toHaveLength(0);
    expect(container.querySelectorAll('img')).toHaveLength(0);
  });
});