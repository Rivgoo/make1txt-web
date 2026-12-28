import './setupDom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { FileTreeNode } from '@/features/file-browser/components/FileTreeNode';
import { FileContextMenu } from '@/features/file-browser/components/FileContextMenu';
import { ToastProvider } from '@/shared/context/ToastProvider';
import { useFileStore } from '@/store/useFileStore';
import { DEFAULT_FILE_NODE_AI_FIELDS } from '@/core/utils/node-eligibility.utils';
import type { FileNode } from '@/core/types/file.types';
import type { CompiledAiRuleSet } from '@/core/ai/domain/models/curation.types';

function makeNode(overrides: Partial<FileNode> = {}): FileNode {
  return {
    id: 'n-1',
    name: 'AudioManager.cs',
    relativePath: 'Rivne/Audio/AudioManager.cs',
    isDirectory: false,
    sizeBytes: 4096,
    handle: null,
    depth: 2,
    parentId: 'dir-audio',
    isSelected: true,
    isIgnored: false,
    isGloballyIgnored: false,
    isLocallyIgnored: false,
    isExpanded: true,
    outputMode: 'full',
    outputModeSource: 'default',
    outputModeAnchorPath: null,
    csharpCompressionLevel: 'compact',
    csharpCompressionSource: 'default',
    csharpCompressionAnchorPath: null,
    ...DEFAULT_FILE_NODE_AI_FIELDS,
    ...overrides,
  };
}

function makeRuleSet(): CompiledAiRuleSet {
  return {
    defaultVerdict: 'keep',
    ruleMap: {
      'Rivne/Audio/AudioManager.cs': 'exclude',
      'Rivne/Shared/Helper.cs': 'review',
    },
    ruleMetadataMap: {
      'Rivne/Audio/AudioManager.cs': {
        verdict: 'exclude',
        reason: 'Audio subsystem unrelated to hydrology',
        sourceRuleId: 'r-1',
      },
      'Rivne/Shared/Helper.cs': {
        verdict: 'review',
        reason: 'Shared utility',
        leaning: 'likely_keep',
        sourceRuleId: 'r-2',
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
      resolvedCounts: { keepFiles: 0, reviewFiles: 1, excludeFiles: 1 },
    },
  };
}

describe('Phase 12 — Tree Visual Grammar & Context Menu AI Integration', () => {
  beforeEach(() => {
    useFileStore.setState({
      isAiFilterActive: true,
      aiCompiledRuleSet: makeRuleSet(),
      aiDispositionPolicy: {
        onExclude: 'exclude_from_selection',
        onUnresolvedReview: 'keep_full',
      },
      aiUserOverrides: {},
      nodes: [],
    });
  });

  it('renders single AI EXCL badge and disables checkbox on isAiExcluded node', () => {
    const node = makeNode({
      aiVerdict: 'exclude',
      aiVerdictSource: 'ai_direct',
      aiAnchorPath: 'Rivne/Audio/AudioManager.cs',
      isAiExcluded: true,
    });

    const { container } = render(
      <ToastProvider>
        <FileTreeNode
          node={node}
          onToggleExpand={vi.fn()}
          onToggleSelect={vi.fn()}
          onContextMenu={vi.fn()}
        />
      </ToastProvider>,
    );

    const row = container.querySelector('.tree-node');
    expect(row?.classList.contains('tree-node--ai-excl-direct')).toBe(true);
    expect(screen.getByText('AI EXCL')).toBeTruthy();

    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.disabled).toBe(true);
    expect(checkbox.checked).toBe(true); // Non-destructive: isSelected preserved!
  });

  it('renders KEEP* badge on user_override Force Keep node', () => {
    const node = makeNode({
      aiVerdict: 'keep',
      aiVerdictSource: 'user_override',
      isAiExcluded: false,
    });

    render(
      <ToastProvider>
        <FileTreeNode
          node={node}
          onToggleExpand={vi.fn()}
          onToggleSelect={vi.fn()}
          onContextMenu={vi.fn()}
        />
      </ToastProvider>,
    );

    expect(screen.getByText('KEEP*')).toBeTruthy();
  });

  it('does not render double badge when manual structure-only takes precedence', () => {
    const node = makeNode({
      outputMode: 'structure-only',
      outputModeSource: 'direct',
      aiVerdict: 'exclude',
      aiVerdictSource: 'ai_direct',
      isAiExcluded: true,
    });

    const { container } = render(
      <ToastProvider>
        <FileTreeNode
          node={node}
          onToggleExpand={vi.fn()}
          onToggleSelect={vi.fn()}
          onContextMenu={vi.fn()}
        />
      </ToastProvider>,
    );

    expect(container.querySelector('.structure-badge--meta')).toBeTruthy();
    expect(container.querySelector('.ai-tree-badge')).toBeNull();
  });

  it('renders AI override actions and verdict metadata in FileContextMenu', () => {
    const onClose = vi.fn();
    const setOverrideSpy = vi.fn();
    useFileStore.setState({ setNodeAiOverride: setOverrideSpy });

    const node = makeNode({
      aiVerdict: 'exclude',
      aiVerdictSource: 'ai_direct',
      aiAnchorPath: 'Rivne/Audio/AudioManager.cs',
      isAiExcluded: true,
    });

    render(
      <ToastProvider>
        <FileContextMenu x={10} y={10} node={node} onClose={onClose} />
      </ToastProvider>,
    );

    expect(screen.getByText(/Audio subsystem unrelated to hydrology/)).toBeTruthy();
    const forceKeepBtn = screen.getByRole('button', { name: /Force Keep/i });
    fireEvent.click(forceKeepBtn);

    expect(setOverrideSpy).toHaveBeenCalledWith('Rivne/Audio/AudioManager.cs', 'keep');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
