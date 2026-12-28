import { getProjectRelativePath } from '@/core/services/IgnoreService';
import {
  csharpAnalyzer,
  serializeFileMetaData,
} from '@/core/services/CSharpAnalyzer';
import {
  CSharpMetaIndexSession,
  parseAsmdefStructured,
} from '@/core/services/csharp/CSharpMetaIndexEngine';
import { treeSitterCSharpRuntime } from '@/core/services/csharp/TreeSitterCSharpRuntime';
import { estimateTokenCount } from '@/core/utils/stats.utils';
import type {
  CSharpMetaModeForAi,
  SnapshotBuildProgress,
  SnapshotNodeInput,
  SnapshotScopeMode,
  StructureSnapshot,
} from '../domain/models/snapshot.types';
import { encodeWorkspaceToAiWire } from '../domain/prompting/AiTreeEncoder';
import {
  CSharpMetaCache,
  computeFnv1a32Hex,
} from '../infrastructure/cache/CSharpMetaCache';
import type {
  ExtractedAsmdefWorkerEntry,
  ExtractedCSharpWorkerEntry,
  SnapshotWorkerFileItem,
  StructureSnapshotWorkerInput,
  StructureSnapshotWorkerOutput,
} from '../infrastructure/workers/structure-snapshot.worker';

const MAX_PARSE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB WASM OOM guard
const HYDRATION_BATCH_SIZE = 16;
const textEncoder = new TextEncoder();

/**
 * Structurally compatible subset of `FileNode` (decoupled from Zustand & AI filter fields).
 */
export interface SnapshotWorkspaceNode {
  id: string;
  name: string;
  relativePath: string;
  isDirectory: boolean;
  sizeBytes: number;
  depth: number;
  isSelected: boolean;
  isIgnored: boolean;
  isGloballyIgnored: boolean;
  isLocallyIgnored: boolean;
  handle: { readonly kind: 'file' | 'directory'; readonly name: string } | null;
  content?: string;
}

export interface BuildStructureSnapshotParams {
  nodes: readonly SnapshotWorkspaceNode[];
  rootName: string;
  sourceMode: 'browser-fs' | 'ide-sync';
  scopeMode: SnapshotScopeMode;
  metaMode: CSharpMetaModeForAi;
  isRestoredFromProfile: boolean;
  baseMetricsMap?: Readonly<
    Record<string, { bytes: number; exactTokens: number | null }>
  >;
  signal?: AbortSignal;
  onProgress?: (progress: SnapshotBuildProgress) => void;
}

export interface BuildStructureSnapshotOptions {
  /** Override Worker execution (defaults to true when browser Worker API exists). */
  useWorker?: boolean;
  maxParseSizeBytes?: number;
  nowImpl?: () => number;
}

interface BatchExtractionResult {
  csharpResults: Record<string, ExtractedCSharpWorkerEntry>;
  asmdefResults: Record<string, ExtractedAsmdefWorkerEntry>;
  skippedOversized: number;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
}

function isFileHandle(
  handle: SnapshotWorkspaceNode['handle'],
): handle is FileSystemFileHandle {
  return (
    handle !== null &&
    handle.kind === 'file' &&
    typeof (handle as FileSystemFileHandle).getFile === 'function'
  );
}

/**
 * Standalone Structure Snapshot builder:
 *  - `metaMode === 'off'`: zero disk I/O, zero WASM init (<15ms)
 *  - `metaMode === 'compact' | 'full'`: incremental AST cache + Worker extraction
 *    (with Chromium F9 main-thread hydration guard for IndexedDB-restored profile handles).
 */
export class BuildStructureSnapshotUseCase {
  private readonly cache: CSharpMetaCache;
  private readonly useWorker: boolean;
  private readonly maxParseSizeBytes: number;
  private readonly nowImpl: () => number;
  private nextRunId = 1;

  constructor(
    cache: CSharpMetaCache,
    options: BuildStructureSnapshotOptions = {},
  ) {
    this.cache = cache;
    this.useWorker =
      options.useWorker ?? typeof globalThis.Worker !== 'undefined';
    this.maxParseSizeBytes = options.maxParseSizeBytes ?? MAX_PARSE_SIZE_BYTES;
    this.nowImpl = options.nowImpl ?? (() => Date.now());
  }

  async execute(
    params: BuildStructureSnapshotParams,
  ): Promise<StructureSnapshot> {
    const startedAt = this.nowImpl();
    const {
      nodes,
      rootName,
      sourceMode,
      scopeMode,
      metaMode,
      isRestoredFromProfile,
      baseMetricsMap,
      signal,
      onProgress,
    } = params;

    throwIfAborted(signal);
    onProgress?.({ phase: 'projecting', processed: 0, total: nodes.length });

    const activeFiles: SnapshotNodeInput[] = [];
    const directoryPathMap = new Map<string, string>();
    const rootNodePath =
      nodes.find((n) => n.depth === 0)?.relativePath ?? rootName;

    for (const node of nodes) {
      if (node.depth === 0) continue;

      // Respect Global (L1) & Local (L2) ignores while staying independent of prior AI verdicts.
      if (node.isGloballyIgnored || node.isLocallyIgnored) continue;

      const canonicalPath = getProjectRelativePath(
        node,
        rootNodePath,
        sourceMode,
      );
      if (!canonicalPath) continue;

      if (node.isDirectory) {
        directoryPathMap.set(canonicalPath, node.relativePath);
        continue;
      }

      if (scopeMode === 'selected_only' && !node.isSelected) {
        continue;
      }

      const cachedMetric = baseMetricsMap?.[node.id];
      const effectiveBytes = cachedMetric?.bytes ?? node.sizeBytes;
      const estimatedBodyTokens =
        cachedMetric?.exactTokens !== null &&
        cachedMetric?.exactTokens !== undefined
          ? cachedMetric.exactTokens
          : estimateTokenCount(effectiveBytes);

      activeFiles.push({
        id: node.id,
        name: node.name,
        relativePath: node.relativePath,
        canonicalPath,
        isDirectory: false,
        sizeBytes: effectiveBytes,
        estimatedBodyTokens,
        handle: isFileHandle(node.handle) ? node.handle : null,
        content: node.content,
      });
    }

    const csharpFiles = activeFiles.filter((f) =>
      f.name.toLowerCase().endsWith('.cs'),
    );
    const asmdefFiles = activeFiles.filter((f) =>
      f.name.toLowerCase().endsWith('.asmdef'),
    );

    // FAST PATH: metaMode === 'off' or zero C#/.asmdef files -> ZERO disk I/O & ZERO WASM!
    if (
      metaMode === 'off' ||
      (csharpFiles.length === 0 && asmdefFiles.length === 0)
    ) {
      onProgress?.({ phase: 'encoding', processed: 1, total: 1 });
      const now = this.nowImpl();
      return encodeWorkspaceToAiWire({
        rootName,
        sourceMode,
        scopeMode,
        metaMode,
        activeFiles,
        directoryPathMap,
        csharpFilesTotal: csharpFiles.length,
        builtAtEpochMs: now,
        buildDurationMs: Math.max(0, now - startedAt),
      });
    }

    // META PATH: Probe cache & hydrate misses (respecting F9 IndexedDB profile handle guard)
    const indexableFiles: Array<{
      file: SnapshotNodeInput;
      kind: 'cs' | 'asmdef';
    }> = [
      ...csharpFiles.map((file) => ({ file, kind: 'cs' as const })),
      ...asmdefFiles.map((file) => ({ file, kind: 'asmdef' as const })),
    ];

    const session = new CSharpMetaIndexSession();
    const misses: SnapshotWorkerFileItem[] = [];
    let skippedOversized = 0;

    for (let i = 0; i < indexableFiles.length; i += HYDRATION_BATCH_SIZE) {
      throwIfAborted(signal);
      const batch = indexableFiles.slice(i, i + HYDRATION_BATCH_SIZE);

      await Promise.all(
        batch.map(async ({ file, kind }) => {
          if (file.content !== undefined) {
            const bytes = textEncoder.encode(file.content).byteLength;
            if (bytes > this.maxParseSizeBytes) {
              skippedOversized++;
              return;
            }
            const contentHash = computeFnv1a32Hex(file.content);
            const sig = { sizeBytes: bytes, lastModified: 0, contentHash };

            if (kind === 'cs') {
              const hit = this.cache.getCSharp(file.relativePath, sig);
              if (hit) {
                session.ingestSerializedMeta(file.relativePath, hit);
                return;
              }
            } else {
              const hit = this.cache.getAsmdef(file.relativePath, sig);
              if (hit) {
                session.ingestAsmdefMeta(file.relativePath, hit);
                return;
              }
            }

            misses.push({
              relativePath: file.relativePath,
              canonicalPath: file.canonicalPath,
              kind,
              sizeBytes: bytes,
              lastModified: 0,
              contentHash,
              handle: null,
              content: file.content,
            });
            return;
          }

          if (!file.handle) return;

          try {
            const diskFile = await file.handle.getFile();
            const size = diskFile.size;
            const lastModified = diskFile.lastModified;

            if (size > this.maxParseSizeBytes) {
              skippedOversized++;
              return;
            }

            const sig = { sizeBytes: size, lastModified };

            if (kind === 'cs') {
              const hit = this.cache.getCSharp(file.relativePath, sig);
              if (hit) {
                session.ingestSerializedMeta(file.relativePath, hit);
                return;
              }
            } else {
              const hit = this.cache.getAsmdef(file.relativePath, sig);
              if (hit) {
                session.ingestAsmdefMeta(file.relativePath, hit);
                return;
              }
            }

            // F9 Chromium Guard: hydrate text on main thread for IndexedDB-restored handles
            const hydratedContent = isRestoredFromProfile
              ? await diskFile.text()
              : undefined;

            misses.push({
              relativePath: file.relativePath,
              canonicalPath: file.canonicalPath,
              kind,
              sizeBytes: size,
              lastModified,
              handle: hydratedContent !== undefined ? null : file.handle,
              content: hydratedContent,
            });
          } catch (err) {
            console.warn(
              `[BuildStructureSnapshotUseCase] Failed reading metadata for ${file.relativePath}:`,
              err,
            );
          }
        }),
      );

      onProgress?.({
        phase: 'hydrating_handles',
        processed: Math.min(indexableFiles.length, i + batch.length),
        total: indexableFiles.length,
      });

      if (i + HYDRATION_BATCH_SIZE < indexableFiles.length) {
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }

    throwIfAborted(signal);

    // Parse cache misses via dedicated Worker (or inline fallback in Node/Vitest)
    if (misses.length > 0) {
      const extracted = this.useWorker
        ? await this.extractInWorker(misses, signal, onProgress)
        : await this.extractInline(misses, signal, onProgress);

      skippedOversized += extracted.skippedOversized;

      for (const [relPath, entry] of Object.entries(extracted.csharpResults)) {
        this.cache.setCSharp(relPath, entry);
        session.ingestSerializedMeta(relPath, entry.meta);
      }

      for (const [relPath, entry] of Object.entries(extracted.asmdefResults)) {
        this.cache.setAsmdef(relPath, entry);
        session.ingestAsmdefMeta(relPath, entry.meta);
      }
    }

    throwIfAborted(signal);
    onProgress?.({ phase: 'encoding', processed: 1, total: 1 });

    const finalized = session.finalize({
      verbosity: metaMode,
      targetPaths: indexableFiles.map((item) => item.file.relativePath),
    });

    const now = this.nowImpl();
    return encodeWorkspaceToAiWire({
      rootName,
      sourceMode,
      scopeMode,
      metaMode,
      activeFiles,
      directoryPathMap,
      formattedMetaMap: finalized.formattedMetaMap,
      ubiquitousTypesPruned: finalized.ubiquitousTypes,
      csharpFilesTotal: csharpFiles.length,
      csharpFilesParsed: finalized.csharpFilesIndexed,
      csharpFilesSkippedOversized: skippedOversized,
      asmdefFilesParsed: finalized.asmdefFilesIndexed,
      builtAtEpochMs: now,
      buildDurationMs: Math.max(0, now - startedAt),
    });
  }

  private extractInWorker(
    files: SnapshotWorkerFileItem[],
    signal?: AbortSignal,
    onProgress?: (progress: SnapshotBuildProgress) => void,
  ): Promise<BatchExtractionResult> {
    throwIfAborted(signal);

    const runId = this.nextRunId++;

    return new Promise<BatchExtractionResult>((resolve, reject) => {
      const worker = new Worker(
        new URL(
          '../infrastructure/workers/structure-snapshot.worker.ts',
          import.meta.url,
        ),
        { type: 'module' },
      );

      let settled = false;

      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
        worker.terminate();
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new DOMException('Aborted', 'AbortError'));
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      worker.onmessage = (e: MessageEvent<StructureSnapshotWorkerOutput>) => {
        if (settled) return;
        const msg = e.data;
        if (msg.runId !== runId) return;

        if (msg.type === 'progress') {
          onProgress?.({
            phase: 'extracting_csharp_meta',
            processed: msg.processed,
            total: msg.total,
          });
        } else if (msg.type === 'done') {
          settled = true;
          cleanup();
          resolve({
            csharpResults: msg.csharpResults,
            asmdefResults: msg.asmdefResults,
            skippedOversized: msg.skippedOversized,
          });
        } else if (msg.type === 'error') {
          settled = true;
          cleanup();
          reject(new Error(msg.error));
        }
      };

      worker.onerror = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(
          new Error(err.message || 'StructureSnapshotWorker encountered an error.'),
        );
      };

      worker.postMessage({
        runId,
        files,
        maxParseSizeBytes: this.maxParseSizeBytes,
      } satisfies StructureSnapshotWorkerInput);
    });
  }

  private async extractInline(
    files: SnapshotWorkerFileItem[],
    signal?: AbortSignal,
    onProgress?: (progress: SnapshotBuildProgress) => void,
  ): Promise<BatchExtractionResult> {
    const needsWasm = files.some(
      (f) => f.kind === 'cs' && f.sizeBytes <= this.maxParseSizeBytes,
    );

    if (needsWasm && !treeSitterCSharpRuntime.ready) {
      await treeSitterCSharpRuntime.init();
    }

    const csharpResults: Record<string, ExtractedCSharpWorkerEntry> = {};
    const asmdefResults: Record<string, ExtractedAsmdefWorkerEntry> = {};
    let skippedOversized = 0;

    for (let i = 0; i < files.length; i++) {
      throwIfAborted(signal);
      const item = files[i];

      try {
        let size = item.sizeBytes;
        let lastModified = item.lastModified;
        let rawText: string | null = null;

        if (item.content !== undefined) {
          rawText = item.content;
        } else if (item.handle) {
          const diskFile = await item.handle.getFile();
          size = diskFile.size;
          lastModified = diskFile.lastModified;
          if (size > this.maxParseSizeBytes) {
            skippedOversized++;
            continue;
          }
          rawText = await diskFile.text();
        }

        if (size > this.maxParseSizeBytes) {
          skippedOversized++;
        } else if (rawText !== null) {
          if (item.kind === 'cs' && treeSitterCSharpRuntime.ready) {
            const tree = treeSitterCSharpRuntime.parse(rawText);
            if (tree) {
              try {
                const meta = csharpAnalyzer.extractMetaFromTree(tree);
                csharpResults[item.relativePath] = {
                  sizeBytes: size,
                  lastModified,
                  ...(item.contentHash ? { contentHash: item.contentHash } : {}),
                  meta: serializeFileMetaData(meta),
                };
              } finally {
                tree.delete();
              }
            }
          } else if (item.kind === 'asmdef') {
            const parsed = parseAsmdefStructured(rawText);
            if (parsed) {
              asmdefResults[item.relativePath] = {
                sizeBytes: size,
                lastModified,
                ...(item.contentHash ? { contentHash: item.contentHash } : {}),
                meta: parsed,
              };
            }
          }
        }
      } catch (err) {
        console.warn(
          `[BuildStructureSnapshotUseCase] Inline parse skipped ${item.relativePath}:`,
          err,
        );
      }

      if ((i + 1) % 10 === 0 || i + 1 === files.length) {
        onProgress?.({
          phase: 'extracting_csharp_meta',
          processed: i + 1,
          total: files.length,
        });
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }

    return { csharpResults, asmdefResults, skippedOversized };
  }
}