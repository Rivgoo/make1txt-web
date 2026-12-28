import type { SerializedFileMetaData } from '@/core/services/CSharpAnalyzer';
import type { AsmdefMetaData } from '@/core/services/csharp/CSharpMetaIndexEngine';

export interface FileCacheSignature {
  sizeBytes: number;
  lastModified: number;
  contentHash?: string;
}

export interface CachedCSharpMetaEntry extends FileCacheSignature {
  meta: SerializedFileMetaData;
}

export interface CachedAsmdefMetaEntry extends FileCacheSignature {
  meta: AsmdefMetaData;
}

const textEncoder = new TextEncoder();

/**
 * Fast synchronous 32-bit FNV-1a hex hash used to detect string content changes
 * in `ide-sync` workspaces where OS `File.lastModified` is unavailable.
 */
export function computeFnv1a32Hex(text: string): string {
  const bytes = textEncoder.encode(text);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.byteLength; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function isSignatureMatch(
  cached: FileCacheSignature,
  probe: FileCacheSignature,
): boolean {
  if (cached.sizeBytes !== probe.sizeBytes) return false;
  if (probe.contentHash !== undefined || cached.contentHash !== undefined) {
    return (
      probe.contentHash !== undefined &&
      cached.contentHash === probe.contentHash
    );
  }
  return cached.lastModified === probe.lastModified;
}

/**
 * Session-scoped incremental AST metadata cache keyed by `FileNode.relativePath`.
 * Enables sub-15ms `compact <-> full` toggles and incremental resyncs without re-parsing unchanged `.cs` files.
 */
export class CSharpMetaCache {
  private readonly csharpEntries = new Map<string, CachedCSharpMetaEntry>();
  private readonly asmdefEntries = new Map<string, CachedAsmdefMetaEntry>();

  getCSharp(
    relativePath: string,
    signature: FileCacheSignature,
  ): SerializedFileMetaData | null {
    const entry = this.csharpEntries.get(relativePath);
    if (!entry) return null;
    return isSignatureMatch(entry, signature) ? entry.meta : null;
  }

  setCSharp(relativePath: string, entry: CachedCSharpMetaEntry): void {
    this.csharpEntries.set(relativePath, entry);
  }

  getAsmdef(
    relativePath: string,
    signature: FileCacheSignature,
  ): AsmdefMetaData | null {
    const entry = this.asmdefEntries.get(relativePath);
    if (!entry) return null;
    return isSignatureMatch(entry, signature) ? entry.meta : null;
  }

  setAsmdef(relativePath: string, entry: CachedAsmdefMetaEntry): void {
    this.asmdefEntries.set(relativePath, entry);
  }

  /**
   * Surgically evicts only dirty or deleted paths after `resyncWorkspace` / `resyncSubtree`.
   */
  invalidatePaths(paths: Iterable<string>): number {
    let evicted = 0;
    for (const p of paths) {
      if (this.csharpEntries.delete(p)) evicted++;
      if (this.asmdefEntries.delete(p)) evicted++;
    }
    return evicted;
  }

  clear(): void {
    this.csharpEntries.clear();
    this.asmdefEntries.clear();
  }

  getStats(): { csharpEntries: number; asmdefEntries: number } {
    return {
      csharpEntries: this.csharpEntries.size,
      asmdefEntries: this.asmdefEntries.size,
    };
  }
}