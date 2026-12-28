import {
  csharpAnalyzer,
  deserializeFileMetaData,
  type CSharpMetaFormatOptions,
  type FileMetaData,
  type SerializedFileMetaData,
} from '../CSharpAnalyzer';
import type { FullSyntaxTree } from './TreeSitterCSharpRuntime';

export interface AsmdefMetaData {
  moduleName: string;
  references: string[];
}

export interface UbiquitousTypesResult {
  frequencies: Map<string, number>;
  ubiquitousTypes: Set<string>;
  totalCSharpFiles: number;
}

export interface CSharpMetaIndexFinalizeOptions {
  verbosity: 'full' | 'compact';
  maxCompactDeps?: number;
  /** Optional ordered subset of paths to emit; defaults to all ingested paths. */
  targetPaths?: readonly string[];
}

export interface CSharpMetaIndexFinalizeResult {
  formattedMetaMap: Record<string, string>;
  ubiquitousTypes: string[];
  csharpFilesIndexed: number;
  asmdefFilesIndexed: number;
}

/**
 * Extracts the filename stem (without extension) from any POSIX or Windows path.
 */
export function extractFileStem(filePath: string): string {
  const slashIdx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  const base = slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) return base;
  return base.slice(0, dotIdx);
}

/**
 * Parses Unity `.asmdef` JSON (tolerating C-style `//` and `/* * /` comments outside strings)
 * and strips opaque `GUID:` references.
 */
export function parseAsmdefStructured(rawText: string): AsmdefMetaData | null {
  try {
    const cleanJson = rawText.replace(
      /\\"|"(?:\\"|[^"])*"|(\/\/.*|\/\*[\s\S]*?\*\/)/g,
      (match, commentGroup) => (commentGroup ? '' : match),
    );
    const parsed: unknown = JSON.parse(cleanJson);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }

    const record = parsed as Record<string, unknown>;
    const moduleName =
      typeof record.name === 'string' && record.name.trim().length > 0
        ? record.name.trim()
        : 'Unknown';

    const rawRefs = Array.isArray(record.references) ? record.references : [];
    const references = rawRefs
      .filter((r): r is string => typeof r === 'string' && !r.startsWith('GUID:'))
      .map((r) => (r.split('/').pop() || r).trim())
      .filter((r) => r.length > 0);

    return { moduleName, references };
  } catch {
    return null;
  }
}

/**
 * Formats parsed `.asmdef` metadata in either legacy `'full'` or compact `'compact'` wire form.
 */
export function formatAsmdefMeta(
  meta: AsmdefMetaData,
  verbosity: 'full' | 'compact' = 'full',
): string {
  if (verbosity === 'compact') {
    return meta.references.length > 0
      ? ` | M:${meta.moduleName}->${meta.references.join(',')}`
      : ` | M:${meta.moduleName}`;
  }

  let asmdefMeta = `Module: ${meta.moduleName}`;
  if (meta.references.length > 0) {
    asmdefMeta += ` ✦ Refs: ${meta.references.join(', ')}`;
  }
  return ` -> [ ${asmdefMeta} ]`;
}

/**
 * Computes per-type dependency document frequency df(tau) across all indexed C# files
 * and identifies ubiquitous cross-cutting hub types where df(tau) >= max(15, ceil(0.15 * N_cs)).
 */
export function computeUbiquitousTypes(
  fileMetaEntries: Iterable<FileMetaData>,
  globalRegistry: ReadonlySet<string>,
): UbiquitousTypesResult {
  const frequencies = new Map<string, number>();
  let totalCSharpFiles = 0;

  for (const meta of fileMetaEntries) {
    totalCSharpFiles++;

    const ownTypes = new Set<string>([
      ...meta.classes.map((c) => c.name),
      ...meta.interfaces.map((i) => i.name),
      ...meta.structs.map((s) => s.name),
      ...meta.records.map((r) => r.name),
      ...meta.enums,
      ...meta.delegates,
    ]);

    for (const used of meta.usedTypes) {
      if (globalRegistry.has(used) && !ownTypes.has(used)) {
        frequencies.set(used, (frequencies.get(used) ?? 0) + 1);
      }
    }
  }

  const threshold = Math.max(15, Math.ceil(0.15 * totalCSharpFiles));
  const ubiquitousTypes = new Set<string>();

  for (const [typeName, df] of frequencies.entries()) {
    if (df >= threshold) {
      ubiquitousTypes.add(typeName);
    }
  }

  return { frequencies, ubiquitousTypes, totalCSharpFiles };
}

/**
 * Shared two-pass C# & Unity `.asmdef` metadata indexer used by both
 * `BundleGeneratorEngine` (streaming single-parse exports) and `StructureSnapshotService`
 * (standalone cached AI structure snapshots).
 */
export class CSharpMetaIndexSession {
  private readonly fileMetaMap = new Map<string, FileMetaData>();
  private readonly asmdefMetaMap = new Map<string, AsmdefMetaData>();
  private readonly globalTypeRegistry = new Set<string>();

  /**
   * Ingests an already-parsed Tree-sitter `FullSyntaxTree` (preserving zero duplicate WASM parses).
   * Caller retains ownership of `tree` and must invoke `tree.delete()`.
   */
  ingestCSharpTree(path: string, tree: FullSyntaxTree): FileMetaData {
    const meta = csharpAnalyzer.extractMetaFromTree(tree);
    this.ingestFileMeta(path, meta);
    return meta;
  }

  /**
   * Ingests an extracted `FileMetaData` record and registers all declared types globally.
   */
  ingestFileMeta(path: string, meta: FileMetaData): void {
    for (const c of meta.classes) this.globalTypeRegistry.add(c.name);
    for (const i of meta.interfaces) this.globalTypeRegistry.add(i.name);
    for (const s of meta.structs) this.globalTypeRegistry.add(s.name);
    for (const r of meta.records) this.globalTypeRegistry.add(r.name);
    for (const e of meta.enums) this.globalTypeRegistry.add(e);
    for (const d of meta.delegates) this.globalTypeRegistry.add(d);
    this.fileMetaMap.set(path, meta);
  }

  /**
   * Ingests a Worker/cache-transferred `SerializedFileMetaData` record.
   */
  ingestSerializedMeta(path: string, serialized: SerializedFileMetaData): void {
    this.ingestFileMeta(path, deserializeFileMetaData(serialized));
  }

  /**
   * Parses and ingests a raw `.asmdef` JSON file string.
   */
  ingestAsmdefRaw(path: string, rawText: string): AsmdefMetaData | null {
    const parsed = parseAsmdefStructured(rawText);
    if (parsed) {
      this.asmdefMetaMap.set(path, parsed);
    }
    return parsed;
  }

  /**
   * Ingests an already-parsed `.asmdef` metadata record (e.g., from cache/Worker).
   */
  ingestAsmdefMeta(path: string, meta: AsmdefMetaData): void {
    this.asmdefMetaMap.set(path, meta);
  }

  get csharpCount(): number {
    return this.fileMetaMap.size;
  }

  get asmdefCount(): number {
    return this.asmdefMetaMap.size;
  }

  get typeRegistrySize(): number {
    return this.globalTypeRegistry.size;
  }

  /**
   * Pass 2: Resolves cross-file type dependencies (plus IDF ubiquity pruning in compact mode)
   * and formats per-path metadata strings.
   */
  finalize(options: CSharpMetaIndexFinalizeOptions): CSharpMetaIndexFinalizeResult {
    const { verbosity, maxCompactDeps, targetPaths } = options;
    const formattedMetaMap: Record<string, string> = {};

    let frequencies: Map<string, number> | undefined;
    let ubiquitousTypes: Set<string> | undefined;

    if (verbosity === 'compact' && this.fileMetaMap.size > 0) {
      const ubiq = computeUbiquitousTypes(
        this.fileMetaMap.values(),
        this.globalTypeRegistry,
      );
      frequencies = ubiq.frequencies;
      ubiquitousTypes = ubiq.ubiquitousTypes;
    }

    const pathsToEmit: Iterable<string> =
      targetPaths ??
      new Set<string>([...this.fileMetaMap.keys(), ...this.asmdefMetaMap.keys()]);

    for (const filePath of pathsToEmit) {
      const csMeta = this.fileMetaMap.get(filePath);
      if (csMeta) {
        const formatOpts: CSharpMetaFormatOptions =
          verbosity === 'compact'
            ? {
                verbosity: 'compact',
                fileStem: extractFileStem(filePath),
                ubiquitousTypes,
                typeDocumentFrequencies: frequencies,
                maxCompactDeps,
              }
            : { verbosity: 'full' };

        const metaStr = csharpAnalyzer.formatTreeMetaData(
          csMeta,
          this.globalTypeRegistry,
          formatOpts,
        );
        if (metaStr) {
          formattedMetaMap[filePath] = metaStr;
        }
        continue;
      }

      const asmdefMeta = this.asmdefMetaMap.get(filePath);
      if (asmdefMeta) {
        formattedMetaMap[filePath] = formatAsmdefMeta(asmdefMeta, verbosity);
      }
    }

    return {
      formattedMetaMap,
      ubiquitousTypes: ubiquitousTypes
        ? Array.from(ubiquitousTypes).sort((a, b) => a.localeCompare(b))
        : [],
      csharpFilesIndexed: this.fileMetaMap.size,
      asmdefFilesIndexed: this.asmdefMetaMap.size,
    };
  }
}