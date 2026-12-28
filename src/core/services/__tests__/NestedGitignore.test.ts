import { describe, it, expect } from 'vitest';
import type { FileNode, GitignoreScopeMap, LocalFilters } from '@/core/types/file.types';
import { DEFAULT_GLOBAL_SETTINGS } from '@/store/constants';
import { PREDEFINED_OPTIMIZATION_RULES } from '@/core/constants/optimization.constants';
import { DEFAULT_CSHARP_COMPRESSION_OPTIONS } from '@/core/constants/csharp-compression.constants';
import { DEFAULT_FILE_NODE_AI_FIELDS } from '@/core/utils/node-eligibility.utils';
import { computeNodes } from '@/store/helpers/node.helper';
import { evaluateGitignoreFullPath, parseGitignoreContent } from '../IgnoreService';
import { reconcileFileTree } from '@/core/utils/reconcile.utils';

function makeNode(
  id: string,
  name: string,
  relativePath: string,
  isDirectory: boolean,
  depth: number,
  parentId: string | null,
): FileNode {
  return {
    id,
    name,
    relativePath,
    isDirectory,
    sizeBytes: isDirectory ? 0 : 256,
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

function makeLocalFilters(): LocalFilters {
  return {
    extensions: {},
    customPatterns: [],
    outputModeOverrides: {},
    showGloballyIgnored: false,
    showLocallyIgnored: true,
    showEmptyFolders: false,
    generateTree: true,
    treeIncludeIgnored: false,
    isOptimizationEnabled: false,
    isOptimizationDirty: false,
    optimizationRules: PREDEFINED_OPTIMIZATION_RULES,
    enableCSharpAnalysis: false,
    isCSharpCompressionEnabled: false,
    defaultCSharpCompressionLevel: 'compact',
    csharpCompressionOverrides: {},
    csharpCompressionOptions: { ...DEFAULT_CSHARP_COMPRESSION_OPTIONS },
  };
}

describe('Nested .gitignore Hierarchical Scoping & Store Integration', () => {
  it('evaluates nested subproject .gitignore files independently and overrides outer rules', () => {
    const scopes: GitignoreScopeMap = {
      '': parseGitignoreContent('*.log\n*~\n!KaraSec~/\n', '', '.gitignore'),
      KaraSec: parseGitignoreContent('*.generated.cs\n', 'KaraSec', 'KaraSec/.gitignore'),
      'KaraSec~': parseGitignoreContent(
        '!audit.log\n*.secret\nbuild/\n',
        'KaraSec~',
        'KaraSec~/.gitignore',
      ),
      'KaraSec~/Packages/Plugin': parseGitignoreContent(
        '!build/\nlocal.env\n',
        'KaraSec~/Packages/Plugin',
        'KaraSec~/Packages/Plugin/.gitignore',
      ),
    };

    // KaraSec~ itself is preserved by !KaraSec~/
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~', true).ignored).toBe(false);

    // Outer *.log still applies in KaraSec~ unless overridden by !audit.log
    const debugLog = evaluateGitignoreFullPath(scopes, 'KaraSec~/debug.log', false);
    expect(debugLog.ignored).toBe(true);
    expect(debugLog.matchedRule?.sourceFile).toBe('.gitignore');

    const auditLog = evaluateGitignoreFullPath(scopes, 'KaraSec~/audit.log', false);
    expect(auditLog.ignored).toBe(false);
    expect(auditLog.matchedRule?.sourceFile).toBe('KaraSec~/.gitignore');

    // Sibling scope isolation: *.secret ignores in KaraSec~ only, NOT in KaraSec
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~/key.secret', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec/key.secret', false).ignored).toBe(false);

    // Sibling scope isolation: *.generated.cs ignores in KaraSec only, NOT in KaraSec~
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec/Gen.generated.cs', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~/Gen.generated.cs', false).ignored).toBe(false);

    // Deep nested override: build/ in KaraSec~ vs !build/ in KaraSec~/Packages/Plugin
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~/build', true).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~/Packages/Plugin/build', true).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~/Packages/Plugin/local.env', false).ignored).toBe(true);
  });

  it('enforces gitignore(5) parent-directory exclusion monotonicity across nested scopes', () => {
    const scopes: GitignoreScopeMap = {
      '': parseGitignoreContent('dist/\n', '', '.gitignore'),
      'dist/sub': parseGitignoreContent('!keep.js\n', 'dist/sub', 'dist/sub/.gitignore'),
    };

    expect(evaluateGitignoreFullPath(scopes, 'dist', true).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'dist/sub/keep.js', false).ignored).toBe(true);
  });

  it('prevents rootNode (depth 0) self-exclusion when workspace root is named KaraSec~', () => {
    const root = makeNode('r', 'KaraSec~', 'KaraSec~', true, 0, null);
    const child = makeNode('c1', 'Program.cs', 'KaraSec~/Program.cs', false, 1, 'r');
    const backup = makeNode('c2', 'Program.cs~', 'KaraSec~/Program.cs~', false, 1, 'r');

    const scopes: GitignoreScopeMap = {
      '': parseGitignoreContent('*~\n', '', '.gitignore'),
    };

    const computed = computeNodes({
      nodes: [root, child, backup],
      globalSettings: { ...DEFAULT_GLOBAL_SETTINGS, useGitignore: true },
      localFilters: makeLocalFilters(),
      gitignoreScopes: scopes,
      sourceMode: 'browser-fs',
      compiledCustomMatchers: [],
    });

    expect(computed[0].isIgnored).toBe(false);
    expect(computed[1].isIgnored).toBe(false);
    expect(computed[1].isSelected).toBe(true);
    expect(computed[2].isIgnored).toBe(true);
    expect(computed[2].ignoreInfo?.reason).toBe('gitignore');
    expect(computed[2].ignoreInfo?.lineNumber).toBe(1);
  });

  it('keeps browser-fs and ide-sync computeNodes results identical and toggles live with useGitignore', () => {
    const scopes: GitignoreScopeMap = {
      '': parseGitignoreContent('*~\n!KaraSec~/\n', '', '.gitignore'),
      'KaraSec~': parseGitignoreContent('secret.txt\n', 'KaraSec~', 'KaraSec~/.gitignore'),
    };

    const browserNodes = [
      makeNode('r', 'Proj', 'Proj', true, 0, null),
      makeNode('d1', 'KaraSec~', 'Proj/KaraSec~', true, 1, 'r'),
      makeNode('f1', 'App.cs', 'Proj/KaraSec~/App.cs', false, 2, 'd1'),
      makeNode('f2', 'secret.txt', 'Proj/KaraSec~/secret.txt', false, 2, 'd1'),
    ];

    const syncNodes = [
      makeNode('r', 'Proj', 'Proj', true, 0, null),
      makeNode('d1', 'KaraSec~', 'KaraSec~', true, 1, 'r'),
      makeNode('f1', 'App.cs', 'KaraSec~/App.cs', false, 2, 'd1'),
      makeNode('f2', 'secret.txt', 'KaraSec~/secret.txt', false, 2, 'd1'),
    ];

    const resBrowser = computeNodes({
      nodes: browserNodes,
      globalSettings: { ...DEFAULT_GLOBAL_SETTINGS, useGitignore: true },
      localFilters: makeLocalFilters(),
      gitignoreScopes: scopes,
      sourceMode: 'browser-fs',
      compiledCustomMatchers: [],
    });

    const resSync = computeNodes({
      nodes: syncNodes,
      globalSettings: { ...DEFAULT_GLOBAL_SETTINGS, useGitignore: true },
      localFilters: makeLocalFilters(),
      gitignoreScopes: scopes,
      sourceMode: 'ide-sync',
      compiledCustomMatchers: [],
    });

    expect(resBrowser.map((n) => n.isIgnored)).toEqual([false, false, false, true]);
    expect(resSync.map((n) => n.isIgnored)).toEqual([false, false, false, true]);
    expect(resSync[3].ignoreInfo?.sourceFile).toBe('KaraSec~/.gitignore');

    // Live toggle useGitignore: false -> un-ignores secret.txt and restores selection
    const afterDisable = computeNodes({
      nodes: resSync,
      globalSettings: { ...DEFAULT_GLOBAL_SETTINGS, useGitignore: false },
      localFilters: makeLocalFilters(),
      gitignoreScopes: scopes,
      sourceMode: 'ide-sync',
      compiledCustomMatchers: [],
    });
    expect(afterDisable[3].isIgnored).toBe(false);
    expect(afterDisable[3].isSelected).toBe(true);
  });

  it('reconciles subtree resync without losing ancestor selections when .gitignore changes', () => {
    const oldNodes: FileNode[] = [
      makeNode('r', 'Root', 'Root', true, 0, null),
      makeNode('k1', 'KaraSec', 'Root/KaraSec', true, 1, 'r'),
      makeNode('k2', 'KaraSec~', 'Root/KaraSec~', true, 1, 'r'),
      {
        ...makeNode('f2', 'Sub.cs', 'Root/KaraSec~/Sub.cs', false, 2, 'k2'),
        isIgnored: true,
        isGloballyIgnored: true,
        isSelected: false,
      },
    ];

    const newSubtreeNodes: FileNode[] = [
      makeNode('k2-new', 'KaraSec~', 'Root/KaraSec~', true, 1, 'r'),
      makeNode('f2-new', 'Sub.cs', 'Root/KaraSec~/Sub.cs', false, 2, 'k2-new'),
    ];

    const reconciled = reconcileFileTree({
      oldNodes,
      newScannedNodes: newSubtreeNodes,
      targetSubtreeRootPath: 'Root/KaraSec~',
      globalSettings: DEFAULT_GLOBAL_SETTINGS,
      localFilters: makeLocalFilters(),
    });

    const computed = computeNodes({
      nodes: reconciled.reconciledNodes,
      globalSettings: { ...DEFAULT_GLOBAL_SETTINGS, useGitignore: true },
      localFilters: makeLocalFilters(),
      gitignoreScopes: {},
      sourceMode: 'browser-fs',
      compiledCustomMatchers: [],
    });

    const subFile = computed.find((n) => n.relativePath === 'Root/KaraSec~/Sub.cs')!;
    expect(subFile.isIgnored).toBe(false);
    expect(subFile.isSelected).toBe(true);
  });
});