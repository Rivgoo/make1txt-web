import {
  csharpAnalyzer,
  serializeFileMetaData,
  type SerializedFileMetaData,
} from '@/core/services/CSharpAnalyzer';
import {
  parseAsmdefStructured,
  type AsmdefMetaData,
} from '@/core/services/csharp/CSharpMetaIndexEngine';
import { treeSitterCSharpRuntime } from '@/core/services/csharp/TreeSitterCSharpRuntime';

export interface SnapshotWorkerFileItem {
  relativePath: string;
  canonicalPath: string;
  kind: 'cs' | 'asmdef';
  sizeBytes: number;
  lastModified: number;
  contentHash?: string;
  handle: FileSystemFileHandle | null;
  content?: string;
}

export interface StructureSnapshotWorkerInput {
  runId: number;
  files: SnapshotWorkerFileItem[];
  maxParseSizeBytes: number;
}

export interface ExtractedCSharpWorkerEntry {
  sizeBytes: number;
  lastModified: number;
  contentHash?: string;
  meta: SerializedFileMetaData;
}

export interface ExtractedAsmdefWorkerEntry {
  sizeBytes: number;
  lastModified: number;
  contentHash?: string;
  meta: AsmdefMetaData;
}

export type StructureSnapshotWorkerOutput =
  | { type: 'progress'; runId: number; processed: number; total: number }
  | {
      type: 'done';
      runId: number;
      csharpResults: Record<string, ExtractedCSharpWorkerEntry>;
      asmdefResults: Record<string, ExtractedAsmdefWorkerEntry>;
      skippedOversized: number;
    }
  | { type: 'error'; runId: number; error: string };

const PROGRESS_BATCH_INTERVAL = 10;

self.onmessage = async (e: MessageEvent<StructureSnapshotWorkerInput>) => {
  const { runId, files, maxParseSizeBytes } = e.data;
  const total = files.length;

  if (total === 0) {
    self.postMessage({
      type: 'done',
      runId,
      csharpResults: {},
      asmdefResults: {},
      skippedOversized: 0,
    } satisfies StructureSnapshotWorkerOutput);
    return;
  }

  try {
    const needsWasm = files.some(
      (f) => f.kind === 'cs' && f.sizeBytes <= maxParseSizeBytes,
    );

    if (needsWasm && !treeSitterCSharpRuntime.ready) {
      await treeSitterCSharpRuntime.init();
    }

    const csharpResults: Record<string, ExtractedCSharpWorkerEntry> = {};
    const asmdefResults: Record<string, ExtractedAsmdefWorkerEntry> = {};
    let skippedOversized = 0;
    let processed = 0;

    for (const item of files) {
      try {
        let size = item.sizeBytes;
        let lastModified = item.lastModified;
        let rawText: string | null = null;

        if (item.content !== undefined) {
          rawText = item.content;
        } else if (item.handle) {
          const file = await item.handle.getFile();
          size = file.size;
          lastModified = file.lastModified;
          if (size > maxParseSizeBytes) {
            skippedOversized++;
            processed++;
            if (processed % PROGRESS_BATCH_INTERVAL === 0 || processed === total) {
              self.postMessage({
                type: 'progress',
                runId,
                processed,
                total,
              } satisfies StructureSnapshotWorkerOutput);
            }
            continue;
          }
          rawText = await file.text();
        }

        if (size > maxParseSizeBytes) {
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
        // Isolate single-file read/parse failures so remaining files still index cleanly
        console.warn(
          `[StructureSnapshotWorker] Skipped ${item.relativePath}:`,
          err,
        );
      }

      processed++;
      if (processed % PROGRESS_BATCH_INTERVAL === 0 || processed === total) {
        self.postMessage({
          type: 'progress',
          runId,
          processed,
          total,
        } satisfies StructureSnapshotWorkerOutput);
      }
    }

    self.postMessage({
      type: 'done',
      runId,
      csharpResults,
      asmdefResults,
      skippedOversized,
    } satisfies StructureSnapshotWorkerOutput);
  } catch (err) {
    self.postMessage({
      type: 'error',
      runId,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to extract C# metadata in StructureSnapshotWorker.',
    } satisfies StructureSnapshotWorkerOutput);
  }
};