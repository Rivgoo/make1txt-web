import type { WorkerInput } from '../types/worker.types';
import type {
  ZipArchiveManifest,
  ZipExportSettings,
  ZipManifestEntry,
  ZipPathCollision,
} from '../types/zip-export.types';
import { getEffectiveRegexRulesForFile, optimizeText } from '../utils/optimization.utils';
import { generateTextTree } from '../utils/tree.utils';
import {
  isBinaryContent,
  resolveZipEntryPath,
  resolveZipPathCollision,
  sanitizeStructureFileName,
} from '../utils/zip-path.utils';
import { csharpAnalyzer, type FileMetaData } from './CSharpAnalyzer';
import { treeSitterCSharpRuntime } from './csharp/TreeSitterCSharpRuntime';
import { csharpCompressor } from './csharp/CSharpCompressor';
import { ZipArchiveBuilder } from './ZipArchiveBuilder';
import { DEFAULT_CSHARP_COMPRESSION_OPTIONS } from '../constants/csharp-compression.constants';

const MAX_PARSE_SIZE = 5 * 1024 * 1024; // 5 MB
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

const FALLBACK_ZIP_SETTINGS: ZipExportSettings = {
  includeStructureFile: true,
  structureFileName: 'DIRECTORY_STRUCTURE.txt',
  compressionLevel: 6,
  rootLayout: 'strip-root',
  applyOptimizations: true,
  includeEmptyFolders: false,
};

export interface BundleGenerationParams extends WorkerInput {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  fileErrorTemplate?: string;
}

export interface BundleGenerationResult {
  blob: Blob;
  metaMap: Record<string, string>;
  zipManifest?: ZipArchiveManifest;
}

function buildMetaMap(
  files: WorkerInput['files'],
  enableCSharpAnalysis: boolean | undefined,
  fileMetaCache: Map<string, FileMetaData>,
  asmdefMetaCache: Map<string, string>,
  globalTypeRegistry: Set<string>,
): Record<string, string> {
  const formattedMetaMap: Record<string, string> = {};
  if (!enableCSharpAnalysis) return formattedMetaMap;

  for (const item of files) {
    if (fileMetaCache.has(item.path)) {
      const metaStr = csharpAnalyzer.formatTreeMetaData(
        fileMetaCache.get(item.path)!,
        globalTypeRegistry,
      );
      if (metaStr) formattedMetaMap[item.path] = metaStr;
    } else if (asmdefMetaCache.has(item.path)) {
      formattedMetaMap[item.path] = asmdefMetaCache.get(item.path)!;
    }
  }
  return formattedMetaMap;
}

function parseAsmdefMeta(rawText: string): string | null {
  try {
    const cleanJson = rawText.replace(
      /\\"|"(?:\\"|[^"])*"|(\/\/.*|\/\*[\s\S]*?\*\/)/g,
      (m, g) => (g ? '' : m),
    );
    const parsed = JSON.parse(cleanJson);
    const modName = parsed.name || 'Unknown';
    const rawRefs: string[] = parsed.references || [];
    const cleanRefs = rawRefs
      .filter((r) => !r.startsWith('GUID:'))
      .map((r) => r.split('/').pop() || r);
    let asmdefMeta = `Module: ${modName}`;
    if (cleanRefs.length > 0) asmdefMeta += ` ✦ Refs: ${cleanRefs.join(', ')}`;
    return ` -> [ ${asmdefMeta} ]`;
  } catch {
    return null;
  }
}

async function runZipBundleGeneration(
  params: BundleGenerationParams,
): Promise<BundleGenerationResult> {
  const {
    files,
    maxFileSizeBytes,
    isOptimizationEnabled = false,
    optimizationRules = [],
    isCSharpCompressionEnabled = false,
    csharpCompressionOptions = DEFAULT_CSHARP_COMPRESSION_OPTIONS,
    enableCSharpAnalysis = false,
    zipSettings = FALLBACK_ZIP_SETTINGS,
    rootName = 'project',
    sourceMode = 'browser-fs',
    treeInput,
    emptyFolders = [],
    onProgress,
    signal,
  } = params;

  const allowOpt = zipSettings.applyOptimizations;
  const effOptEnabled = allowOpt && isOptimizationEnabled;
  const effCsCompEnabled = allowOpt && isCSharpCompressionEnabled;

  // Lazy-init shared C# Tree-sitter WASM if analysis OR compression is needed for any .cs file
  const needsCSharpWasm = files.some((f) => {
    if (!f.path.toLowerCase().endsWith('.cs')) return false;
    if (enableCSharpAnalysis) return true;
    return effCsCompEnabled && f.outputMode === 'full' && f.csharpCompressionLevel !== 'none';
  });

  if (needsCSharpWasm && !treeSitterCSharpRuntime.ready) {
    try {
      await treeSitterCSharpRuntime.init();
    } catch (err) {
      console.warn('[BundleEngine/ZIP] TreeSitterCSharpRuntime init failed; continuing without AST.', err);
    }
  }

  const builder = new ZipArchiveBuilder();
  const usedLowerPaths = new Set<string>();
  const collisions: ZipPathCollision[] = [];
  const entries: ZipManifestEntry[] = [];
  const fileMetaCache = new Map<string, FileMetaData>();
  const asmdefMetaCache = new Map<string, string>();
  const globalTypeRegistry = new Set<string>();

  const totalSteps = Math.max(1, files.length + 1);
  let processed = 0;
  let totalUncompressedBytes = 0;
  let totalFiles = 0;
  let structureOnlyOmittedFiles = 0;
  let skippedOversizedFiles = 0;
  let optimizedFilesCount = 0;
  let binaryFilesCount = 0;
  let emptyFoldersCount = 0;

  const streamFileEntry = (
    item: WorkerInput['files'][number],
    bytes: Uint8Array,
    rawBytes: number,
    isOptimized: boolean,
    isBinary: boolean,
    mtime?: number,
  ) => {
    const desired = resolveZipEntryPath(item.path, rootName, sourceMode, zipSettings.rootLayout);
    const { resolvedPath, collided } = resolveZipPathCollision(desired, usedLowerPaths, false);

    if (collided) {
      collisions.push({
        originalPath: desired,
        resolvedPath,
        reason: 'duplicate-path',
      });
    }

    const method = builder.addFile(resolvedPath, bytes, {
      compressionLevel: zipSettings.compressionLevel,
      mtime,
    });

    totalFiles++;
    totalUncompressedBytes += bytes.byteLength;
    if (isOptimized) optimizedFilesCount++;
    if (isBinary) binaryFilesCount++;

    entries.push({
      archivePath: resolvedPath,
      sourceRelativePath: item.path,
      kind: 'file',
      rawBytes,
      processedBytes: bytes.byteLength,
      isOptimized,
      isBinary,
      compressionMethod: method,
      csharpLevel:
        effCsCompEnabled && item.path.toLowerCase().endsWith('.cs')
          ? item.csharpCompressionLevel
          : 'none',
    });
  };

  const recordSkippedEntry = (
    item: WorkerInput['files'][number],
    reason: 'size-limit' | 'read-error',
    rawBytes: number,
  ) => {
    const intended = resolveZipEntryPath(item.path, rootName, sourceMode, zipSettings.rootLayout);
    if (reason === 'size-limit') skippedOversizedFiles++;
    entries.push({
      archivePath: intended || item.path,
      sourceRelativePath: item.path,
      kind: 'skipped',
      rawBytes,
      processedBytes: 0,
      isOptimized: false,
      isBinary: false,
      compressionMethod: 'NONE',
      csharpLevel: item.csharpCompressionLevel,
      skippedReason: reason,
    });
  };

  // PASS 1: Read bytes (binary-safe), run C# AST indexing & optional text transforms,
  // and stream full entries directly into fflate so raw file buffers are immediately eligible for GC.
  for (const item of files) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const isStructureOnly = item.outputMode === 'structure-only';
    const lowerPath = item.path.toLowerCase();
    const isCSharp = lowerPath.endsWith('.cs');
    const isAsmdef = lowerPath.endsWith('.asmdef');

    if (isStructureOnly) {
      structureOnlyOmittedFiles++;
      // FAST PATH: Non-analyzed files in structure-only mode require ZERO disk I/O
      if (!enableCSharpAnalysis || (!isCSharp && !isAsmdef)) {
        processed++;
        if (processed % 10 === 0) {
          onProgress?.(Math.min(99, Math.round((processed / totalSteps) * 100)));
          await new Promise((r) => setTimeout(r, 0));
        }
        continue;
      }
    }

    try {
      let rawBytes: Uint8Array;
      let size = 0;
      let mtime: number | undefined;

      if (item.content !== undefined) {
        rawBytes = textEncoder.encode(item.content);
        size = rawBytes.byteLength;
      } else if (item.handle) {
        const file = await item.handle.getFile();
        size = file.size;
        mtime = file.lastModified;
        if (maxFileSizeBytes > 0 && size > maxFileSizeBytes) {
          if (!isStructureOnly) {
            recordSkippedEntry(item, 'size-limit', size);
          }
          processed++;
          if (processed % 10 === 0) {
            onProgress?.(Math.min(99, Math.round((processed / totalSteps) * 100)));
            await new Promise((r) => setTimeout(r, 0));
          }
          continue;
        }
        rawBytes = new Uint8Array(await file.arrayBuffer());
      } else {
        rawBytes = new Uint8Array(0);
      }

      if (maxFileSizeBytes > 0 && size > maxFileSizeBytes) {
        if (!isStructureOnly) {
          recordSkippedEntry(item, 'size-limit', size);
        }
        processed++;
        continue;
      }

      const isBinary = item.content === undefined && isBinaryContent(rawBytes, item.path);

      if (isBinary) {
        // Binary Fast-Path: zero UTF-8 decoding, zero regex/AST mutation
        if (!isStructureOnly) {
          streamFileEntry(item, rawBytes, size, false, true, mtime);
        }
      } else {
        const shouldCompressCSharp =
          !isStructureOnly &&
          isCSharp &&
          effCsCompEnabled &&
          item.csharpCompressionLevel !== 'none' &&
          size <= MAX_PARSE_SIZE;

        const effRules = !isStructureOnly
          ? getEffectiveRegexRulesForFile(
              item.path,
              effOptEnabled,
              optimizationRules,
              effCsCompEnabled,
              item.csharpCompressionLevel,
            )
          : [];

        const needsAstAnalysis =
          enableCSharpAnalysis && ((isCSharp && size <= MAX_PARSE_SIZE) || isAsmdef);

        // Zero-allocation raw passthrough when neither analysis nor transforms are needed
        if (!needsAstAnalysis && !shouldCompressCSharp && effRules.length === 0) {
          if (!isStructureOnly) {
            streamFileEntry(item, rawBytes, size, false, false, mtime);
          }
        } else {
          const rawText = item.content !== undefined ? item.content : textDecoder.decode(rawBytes);
          let bodyText = rawText;
          let wasTransformed = false;

          if (
            isCSharp &&
            size <= MAX_PARSE_SIZE &&
            (enableCSharpAnalysis || shouldCompressCSharp) &&
            treeSitterCSharpRuntime.ready
          ) {
            const tree = treeSitterCSharpRuntime.parse(rawText);
            if (tree) {
              try {
                if (enableCSharpAnalysis) {
                  const meta = csharpAnalyzer.extractMetaFromTree(tree);
                  meta.classes.forEach((c) => globalTypeRegistry.add(c.name));
                  meta.interfaces.forEach((i) => globalTypeRegistry.add(i.name));
                  meta.structs.forEach((s) => globalTypeRegistry.add(s.name));
                  meta.records.forEach((r) => globalTypeRegistry.add(r.name));
                  meta.enums.forEach((e) => globalTypeRegistry.add(e));
                  meta.delegates.forEach((d) => globalTypeRegistry.add(d));
                  fileMetaCache.set(item.path, meta);
                }

                if (shouldCompressCSharp) {
                  const compRes = csharpCompressor.compressFromTree(tree, rawText, {
                    level: item.csharpCompressionLevel,
                    options: csharpCompressionOptions,
                  });
                  bodyText = compRes.compressedText;
                  wasTransformed = bodyText !== rawText;
                }
              } finally {
                tree.delete();
              }
            }
          } else if (enableCSharpAnalysis && isAsmdef) {
            const asmdefMeta = parseAsmdefMeta(rawText);
            if (asmdefMeta) asmdefMetaCache.set(item.path, asmdefMeta);
          }

          if (!isStructureOnly) {
            if (effRules.length > 0) {
              const optRes = optimizeText(bodyText, effRules, false);
              if (optRes.optimizedText !== bodyText) {
                bodyText = optRes.optimizedText;
                wasTransformed = true;
              }
            }

            // Preserve original raw bytes verbatim if analysis ran without transforming text
            const finalBytes = wasTransformed ? textEncoder.encode(bodyText) : rawBytes;
            streamFileEntry(item, finalBytes, size, wasTransformed, false, mtime);
          }
        }
      }
    } catch (err) {
      console.warn(`[BundleEngine/ZIP] Error reading ${item.path}:`, err);
      if (!isStructureOnly) {
        recordSkippedEntry(item, 'read-error', 0);
      }
    }

    processed++;
    if (processed % 10 === 0) {
      onProgress?.(Math.min(99, Math.round((processed / totalSteps) * 100)));
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // PASS 2: Build MetaMap from complete globalTypeRegistry, emit root structure file as final stream entry
  const formattedMetaMap = buildMetaMap(
    files,
    enableCSharpAnalysis,
    fileMetaCache,
    asmdefMetaCache,
    globalTypeRegistry,
  );

  let structureFileName: string | null = null;
  let structureText: string | null = null;

  const shouldEmitStructure =
    zipSettings.includeStructureFile && (treeInput?.generateTree ?? true);

  if (shouldEmitStructure && treeInput && treeInput.nodes.length > 0) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const rawTree = generateTextTree(treeInput.nodes, {
      includeIgnored: treeInput.includeIgnored,
      symbols: treeInput.symbols,
      showEmptyFolders: treeInput.showEmptyFolders,
      metaMap: formattedMetaMap,
    });

    if (rawTree) {
      structureText = treeInput.treeWrapper.replace('{{tree}}', () => rawTree);
      const desiredStructureName = sanitizeStructureFileName(zipSettings.structureFileName);
      const { resolvedPath: finalStructureName, collided } = resolveZipPathCollision(
        desiredStructureName,
        usedLowerPaths,
        true,
      );

      if (collided) {
        collisions.push({
          originalPath: desiredStructureName,
          resolvedPath: finalStructureName,
          reason: 'structure-conflict',
        });
      }

      structureFileName = finalStructureName;

      const treeBytes = textEncoder.encode(structureText);
      const method = builder.addFile(finalStructureName, treeBytes, {
        compressionLevel: zipSettings.compressionLevel,
        mtime: Date.now(),
      });

      totalUncompressedBytes += treeBytes.byteLength;
      entries.unshift({
        archivePath: finalStructureName,
        sourceRelativePath: null,
        kind: 'structure',
        rawBytes: treeBytes.byteLength,
        processedBytes: treeBytes.byteLength,
        isOptimized: false,
        isBinary: false,
        compressionMethod: method,
        csharpLevel: 'none',
      });
    }
  }

  // 2C. Emit optional explicit empty directory entries
  if (zipSettings.includeEmptyFolders && emptyFolders.length > 0) {
    const emittedDirs = new Set<string>();
    for (const folderRelPath of emptyFolders) {
      const resolvedDir = resolveZipEntryPath(
        folderRelPath,
        rootName,
        sourceMode,
        zipSettings.rootLayout,
      );
      if (!resolvedDir) continue;
      const lowerDir = resolvedDir.toLowerCase();
      if (emittedDirs.has(lowerDir)) continue;
      emittedDirs.add(lowerDir);
      builder.addEmptyDirectory(resolvedDir);
      emptyFoldersCount++;
    }
  }

  const { blob, archiveSizeBytes } = builder.finalize();
  const compressionRatio =
    totalUncompressedBytes > 0
      ? Math.max(0, Math.round((1 - archiveSizeBytes / totalUncompressedBytes) * 100))
      : 0;

  onProgress?.(100);

  return {
    blob,
    metaMap: formattedMetaMap,
    zipManifest: {
      entries,
      structureFileName,
      structureText,
      totalFiles,
      structureOnlyOmittedFiles,
      skippedOversizedFiles,
      optimizedFilesCount,
      binaryFilesCount,
      emptyFoldersCount,
      totalUncompressedBytes,
      archiveSizeBytes,
      compressionRatio,
      collisions,
      generatedAt: Date.now(),
    },
  };
}

export async function runBundleGeneration(
  params: BundleGenerationParams,
): Promise<BundleGenerationResult> {
  if (params.exportFormat === 'zip') {
    return runZipBundleGeneration(params);
  }

  const {
    files,
    template,
    maxFileSizeBytes,
    isOptimizationEnabled = false,
    optimizationRules = [],
    isCSharpCompressionEnabled = false,
    csharpCompressionOptions = DEFAULT_CSHARP_COMPRESSION_OPTIONS,
    enableCSharpAnalysis,
    onProgress,
    signal,
    fileErrorTemplate = '[Error reading file: {{path}}]',
  } = params;

  if (files.length === 0) {
    return {
      blob: new Blob([], { type: 'text/plain;charset=utf-8' }),
      metaMap: {},
    };
  }

  // Lazy-init shared C# Tree-sitter WASM if analysis OR compression is needed for any .cs file
  const needsCSharpWasm = files.some((f) => {
    if (!f.path.toLowerCase().endsWith('.cs')) return false;
    if (enableCSharpAnalysis) return true;
    return isCSharpCompressionEnabled && f.outputMode === 'full' && f.csharpCompressionLevel !== 'none';
  });

  if (needsCSharpWasm && !treeSitterCSharpRuntime.ready) {
    try {
      await treeSitterCSharpRuntime.init();
    } catch (err) {
      console.warn('[BundleEngine] TreeSitterCSharpRuntime init failed; continuing without AST.', err);
    }
  }

  const fileTextCache = new Map<string, Blob>();
  const fileMetaCache = new Map<string, FileMetaData>();
  const asmdefMetaCache = new Map<string, string>();
  const globalTypeRegistry = new Set<string>();

  const totalSteps = files.length * 2;
  let processed = 0;

  // PASS 1: Read, AST Index, Cache Full Bodies
  for (const item of files) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const isStructureOnly = item.outputMode === 'structure-only';
    const lowerPath = item.path.toLowerCase();
    const isCSharp = lowerPath.endsWith('.cs');
    const isAsmdef = lowerPath.endsWith('.asmdef');

    // FAST PATH: Non-analyzed files in structure-only mode require ZERO disk I/O
    if (isStructureOnly && (!enableCSharpAnalysis || (!isCSharp && !isAsmdef))) {
      processed++;
      if (processed % 10 === 0) {
        onProgress?.(Math.round((processed / totalSteps) * 100));
        await new Promise((r) => setTimeout(r, 0));
      }
      continue;
    }

    try {
      let rawText = '';
      let size = 0;

      if (item.content !== undefined) {
        rawText = item.content;
        size = textEncoder.encode(rawText).byteLength;
      } else if (item.handle) {
        const file = await item.handle.getFile();
        size = file.size;
        if (maxFileSizeBytes <= 0 || size <= maxFileSizeBytes) {
          rawText = await file.text();
        }
      }

      const exceedsLimit = maxFileSizeBytes > 0 && size > maxFileSizeBytes;

      if (exceedsLimit) {
        if (!isStructureOnly) {
          fileTextCache.set(
            item.path,
            new Blob([`[Skipped — file exceeds size limit: ${item.path}]\n`], {
              type: 'text/plain;charset=utf-8',
            }),
          );
        }
      } else {
        // 1. Single-Parse Tree Sharing for .cs files (AST Meta-Analysis + AST Compression)
        let bodyText = rawText;
        const shouldCompressCSharp =
          !isStructureOnly &&
          isCSharp &&
          isCSharpCompressionEnabled &&
          item.csharpCompressionLevel !== 'none' &&
          size <= MAX_PARSE_SIZE;

        if (
          isCSharp &&
          size <= MAX_PARSE_SIZE &&
          (enableCSharpAnalysis || shouldCompressCSharp) &&
          treeSitterCSharpRuntime.ready
        ) {
          const tree = treeSitterCSharpRuntime.parse(rawText);
          if (tree) {
            try {
              if (enableCSharpAnalysis) {
                const meta = csharpAnalyzer.extractMetaFromTree(tree);
                meta.classes.forEach((c) => globalTypeRegistry.add(c.name));
                meta.interfaces.forEach((i) => globalTypeRegistry.add(i.name));
                meta.structs.forEach((s) => globalTypeRegistry.add(s.name));
                meta.records.forEach((r) => globalTypeRegistry.add(r.name));
                meta.enums.forEach((e) => globalTypeRegistry.add(e));
                meta.delegates.forEach((d) => globalTypeRegistry.add(d));
                fileMetaCache.set(item.path, meta);
              }

              if (shouldCompressCSharp) {
                bodyText = csharpCompressor.compressFromTree(tree, rawText, {
                  level: item.csharpCompressionLevel,
                  options: csharpCompressionOptions,
                }).compressedText;
              }
            } finally {
              tree.delete();
            }
          }
        } else if (enableCSharpAnalysis && isAsmdef) {
          const asmdefMeta = parseAsmdefMeta(rawText);
          if (asmdefMeta) asmdefMetaCache.set(item.path, asmdefMeta);
        }

        // 2. Apply effective regex rules & Cache Body ONLY for 'full' files
        if (!isStructureOnly) {
          const effRules = getEffectiveRegexRulesForFile(
            item.path,
            isOptimizationEnabled,
            optimizationRules,
            isCSharpCompressionEnabled,
            item.csharpCompressionLevel,
          );
          if (effRules.length > 0) {
            bodyText = optimizeText(bodyText, effRules, false).optimizedText;
          }
          fileTextCache.set(
            item.path,
            new Blob([bodyText], { type: 'text/plain;charset=utf-8' }),
          );
        }
      }
    } catch (err) {
      console.warn(`[BundleEngine] Error reading ${item.path}:`, err);
      if (!isStructureOnly) {
        const msg = fileErrorTemplate.replace(/\{\{path\}\}/g, () => item.path) + '\n';
        fileTextCache.set(item.path, new Blob([msg], { type: 'text/plain;charset=utf-8' }));
      }
    }

    processed++;
    if (processed % 10 === 0) {
      onProgress?.(Math.round((processed / totalSteps) * 100));
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // PASS 2: Format MetaMap & Emit Full Bodies Only
  const chunks: Blob[] = [];
  const formattedMetaMap = buildMetaMap(
    files,
    enableCSharpAnalysis,
    fileMetaCache,
    asmdefMetaCache,
    globalTypeRegistry,
  );

  for (const item of files) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    // Suppress source body for structure-only files
    if (item.outputMode === 'full') {
      const cachedBlob = fileTextCache.get(item.path);
      if (cachedBlob) {
        const text = await cachedBlob.text();
        const extMatch = item.path.match(/\.([^.]+)$/);
        const fileExt = extMatch ? extMatch[1].toLowerCase() : '';

        // Function replacers avoid $&, $', $`, $$ substitution corruption
        const finalBlock = template
          .replace(/\{\{path\}\}/g, () => item.path)
          .replace(/\{\{ext\}\}/g, () => fileExt)
          .replace(/\{\{content\}\}/g, () => text);

        chunks.push(new Blob([finalBlock], { type: 'text/plain;charset=utf-8' }));
      }
    }

    processed++;
    if (processed % 10 === 0) {
      onProgress?.(Math.round((processed / totalSteps) * 100));
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  onProgress?.(100);
  return {
    blob: new Blob(chunks, { type: 'text/plain;charset=utf-8' }),
    metaMap: formattedMetaMap,
  };
}