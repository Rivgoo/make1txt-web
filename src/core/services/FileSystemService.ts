import type {
  FileNode,
  GitignoreScopeMap,
  PrunedScanEntry,
  ScanErrorEntry,
} from '../types/file.types';
import type { DirectoryHealthStatus } from '../types/profile-migration.types';
import {
  evaluateGitignoreOnStack,
  matchGlobalIgnoredPath,
  parseGitignoreContent,
  type ScopeEntry,
} from './IgnoreService';
import { getFileExtension } from '../utils/stats.utils';
import { DEFAULT_FILE_NODE_AI_FIELDS } from '../utils/node-eligibility.utils';

const MAX_DEPTH = 100;
const MAX_GITIGNORE_BYTES = 512 * 1024;
const MAX_PRUNED_ENTRIES_LOG = 500;

export async function requestDirectoryAccess(): Promise<FileSystemDirectoryHandle> {
  try {
    return await window.showDirectoryPicker({ mode: 'read' });
  } catch {
    throw new Error('CANCELLED');
  }
}

export async function verifyDirectoryPermission(
  directoryHandle: FileSystemDirectoryHandle,
): Promise<boolean> {
  const permission = await directoryHandle.queryPermission({ mode: 'read' });
  if (permission === 'granted') return true;

  const result = await directoryHandle.requestPermission({ mode: 'read' });
  return result === 'granted';
}

/**
 * Non-intrusive O(1) health probe for a persisted directory handle.
 * Never triggers an OS permission prompt (only reads disk if already 'granted').
 */
export async function probeDirectoryHandleHealth(
  directoryHandle?: FileSystemDirectoryHandle | null,
): Promise<{ status: DirectoryHealthStatus; errorMessage?: string }> {
  if (!directoryHandle) {
    return { status: 'unbound' };
  }

  try {
    const permission = await directoryHandle.queryPermission({ mode: 'read' });
    if (permission === 'denied') {
      return { status: 'denied' };
    }
    if (permission === 'prompt') {
      return { status: 'needs-permission' };
    }

    // Permission is 'granted' — execute a zero-allocation probe against the OS filesystem.
    const iter = directoryHandle.values();
    await iter.next();
    return { status: 'healthy' };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    const message = err instanceof Error ? err.message : 'Directory probe failed';

    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return { status: 'denied', errorMessage: message };
    }
    // NotFoundError, InvalidStateError, or other stale handle errors require relink.
    return { status: 'missing', errorMessage: message };
  }
}

/**
 * Requests/verifies read permission AND probes physical directory existence on disk.
 * Throws explicit error codes: 'NO_PERMISSION' or 'DIR_NOT_FOUND'.
 */
export async function verifyAndProbeDirectory(
  directoryHandle: FileSystemDirectoryHandle,
): Promise<void> {
  let hasPermission: boolean;
  try {
    hasPermission = await verifyDirectoryPermission(directoryHandle);
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotFoundError' || name === 'InvalidStateError') {
      throw new Error('DIR_NOT_FOUND');
    }
    throw new Error('NO_PERMISSION');
  }

  if (!hasPermission) {
    throw new Error('NO_PERMISSION');
  }

  try {
    const iter = directoryHandle.values();
    await iter.next();
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      throw new Error('NO_PERMISSION');
    }
    throw new Error('DIR_NOT_FOUND');
  }
}

interface ScanState {
  count: number;
}

export interface DirectoryScanContext {
  useGitignore: boolean;
  pruneIgnoredOnRead: boolean;
  ignoredPaths: string[];
  ignoredExtensions: string[];
  gitignoreSources: Record<string, string>;
  gitignoreScopes: GitignoreScopeMap;
  prunedEntries: PrunedScanEntry[];
  scanErrors: ScanErrorEntry[];
}

export async function readDirectoryRecursively(
  directoryHandle: FileSystemDirectoryHandle,
  onProgress?: (count: number) => void,
  signal?: AbortSignal,
  scanContext?: DirectoryScanContext,
  state: ScanState = { count: 0 },
  currentPath = '',
  depth = 0,
  parentId: string | null = null,
  currentScopeDir = '',
  ancestorScopes: readonly ScopeEntry[] = [],
): Promise<FileNode[]> {
  if (depth > MAX_DEPTH) return [];

  const nodes: FileNode[] = [];
  const entries: FileSystemHandle[] = [];

  try {
    for await (const entry of directoryHandle.values()) {
      if (signal?.aborted) throw new Error('Scanning cancelled');
      entries.push(entry);
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'Scanning cancelled') {
      throw err;
    }
    scanContext?.scanErrors.push({
      relativePath: currentPath || directoryHandle.name,
      message: err instanceof Error ? err.message : 'Failed to enumerate directory',
    });
    return [];
  }

  // Eagerly discover and compile .gitignore in this directory BEFORE sorting/skipping/recursing
  let dirScopeStack = ancestorScopes;
  if (scanContext) {
    const gitignoreEntry = entries.find(
      (e) => e.kind === 'file' && e.name === '.gitignore',
    );
    if (gitignoreEntry) {
      const sourceFile = currentScopeDir ? `${currentScopeDir}/.gitignore` : '.gitignore';
      try {
        const giFile = await (gitignoreEntry as FileSystemFileHandle).getFile();
        if (giFile.size <= MAX_GITIGNORE_BYTES) {
          const giText = await giFile.text();
          scanContext.gitignoreSources[currentScopeDir] = giText;
          const compiledRules = parseGitignoreContent(giText, currentScopeDir, sourceFile);
          scanContext.gitignoreScopes[currentScopeDir] = compiledRules;
          if (compiledRules.length > 0) {
            dirScopeStack = [...ancestorScopes, { scopeDir: currentScopeDir, rules: compiledRules }];
          }
        }
      } catch (err) {
        scanContext.scanErrors.push({
          relativePath: currentPath ? `${currentPath}/.gitignore` : '.gitignore',
          message: err instanceof Error ? err.message : 'Failed to read .gitignore',
        });
      }
    }
  }

  entries.sort((a, b) => {
    if (a.kind === b.kind) return a.name.localeCompare(b.name);
    return a.kind === 'directory' ? -1 : 1;
  });

  for (const entry of entries) {
    if (signal?.aborted) throw new Error('Scanning cancelled');

    const relativePath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
    const projectRelPath = currentScopeDir ? `${currentScopeDir}/${entry.name}` : entry.name;
    const isDirectory = entry.kind === 'directory';

    if (scanContext?.pruneIgnoredOnRead) {
      const matchedGlobalDir = matchGlobalIgnoredPath(
        projectRelPath,
        scanContext.ignoredPaths,
      );
      if (matchedGlobalDir !== null) {
        if (isDirectory && scanContext.prunedEntries.length < MAX_PRUNED_ENTRIES_LOG) {
          scanContext.prunedEntries.push({
            relativePath,
            name: entry.name,
            isDirectory: true,
            ignoreInfo: { reason: 'global-dir', rule: matchedGlobalDir },
          });
        }
        continue;
      }

      if (!isDirectory) {
        const ext = getFileExtension(entry.name);
        if (scanContext.ignoredExtensions.includes(ext)) {
          continue;
        }
      }

      if (scanContext.useGitignore && dirScopeStack.length > 0) {
        const gitMatch = evaluateGitignoreOnStack(dirScopeStack, projectRelPath, isDirectory);
        if (gitMatch.ignored && gitMatch.matchedRule) {
          if (scanContext.prunedEntries.length < MAX_PRUNED_ENTRIES_LOG) {
            scanContext.prunedEntries.push({
              relativePath,
              name: entry.name,
              isDirectory,
              ignoreInfo: {
                reason: 'gitignore',
                rule: gitMatch.matchedRule.rawPattern,
                sourceFile: gitMatch.matchedRule.sourceFile,
                lineNumber: gitMatch.matchedRule.lineNumber,
              },
            });
          }
          continue;
        }
      }
    }

    state.count++;

    if (state.count % 5 === 0) {
      onProgress?.(state.count);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    const nodeId = crypto.randomUUID();

    if (isDirectory) {
      const dirHandle = entry as FileSystemDirectoryHandle;

      nodes.push({
        id: nodeId,
        name: entry.name,
        relativePath,
        isDirectory: true,
        sizeBytes: 0,
        handle: dirHandle,
        depth,
        parentId,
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
      });

      const children = await readDirectoryRecursively(
        dirHandle,
        onProgress,
        signal,
        scanContext,
        state,
        relativePath,
        depth + 1,
        nodeId,
        projectRelPath,
        dirScopeStack,
      );
      nodes.push(...children);
    } else {
      try {
        const fileHandle = entry as FileSystemFileHandle;
        const file = await fileHandle.getFile();

        nodes.push({
          id: nodeId,
          name: entry.name,
          relativePath,
          isDirectory: false,
          sizeBytes: file.size,
          handle: fileHandle,
          depth,
          parentId,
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
        });
      } catch (err) {
        scanContext?.scanErrors.push({
          relativePath,
          message: err instanceof Error ? err.message : 'Failed to read file metadata',
        });
      }
    }
  }

  return nodes;
}