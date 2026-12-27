import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import type { ZipCompressionLevel } from '../types/zip-export.types';
import { isPrecompressedExtension, sanitizeZipPath } from '../utils/zip-path.utils';

export interface ZipEntryWriteOptions {
  compressionLevel: ZipCompressionLevel;
  mtime?: Date | number;
  forceStore?: boolean;
}

export interface ZipFinalizeResult {
  blob: Blob;
  archiveSizeBytes: number;
}

/**
 * Streaming PKWARE ZIP archive builder backed by `fflate`.
 * Captures immutable `Uint8Array<ArrayBuffer>` chunks so no contiguous giant buffer
 * is ever allocated and TypeScript 5.9 `BlobPart` strictness is satisfied.
 */
export class ZipArchiveBuilder {
  private readonly zip: Zip;
  private readonly chunks: Uint8Array<ArrayBuffer>[] = [];
  private totalArchiveBytes = 0;
  private streamError: Error | null = null;
  private isFinalized = false;

  constructor() {
    this.zip = new Zip((err, data) => {
      if (err) {
        this.streamError = err instanceof Error ? err : new Error(String(err));
        return;
      }
      if (data && data.byteLength > 0) {
        // Copy chunk into a fresh ArrayBuffer so fflate buffer reuse cannot corrupt output
        const copy = new Uint8Array(data.byteLength);
        copy.set(data);
        this.chunks.push(copy);
        this.totalArchiveBytes += copy.byteLength;
      }
    });
  }

  /**
   * Appends a file entry to the ZIP stream and returns the compression method actually used.
   */
  addFile(
    archivePath: string,
    bytes: Uint8Array,
    options: ZipEntryWriteOptions,
  ): 'STORE' | 'DEFLATE' {
    if (this.isFinalized) {
      throw new Error('Cannot add files to a finalized ZipArchiveBuilder.');
    }
    if (this.streamError) {
      throw this.streamError;
    }

    const safePath = sanitizeZipPath(archivePath);
    if (!safePath) {
      throw new Error(`Invalid empty archive path for entry: "${archivePath}"`);
    }

    const useStore =
      options.forceStore === true ||
      options.compressionLevel === 0 ||
      bytes.byteLength === 0 ||
      isPrecompressedExtension(safePath);

    const entry = useStore
      ? new ZipPassThrough(safePath)
      : new ZipDeflate(safePath, { level: options.compressionLevel });

    if (options.mtime !== undefined) {
      entry.mtime = options.mtime instanceof Date ? options.mtime : new Date(options.mtime);
    }

    this.zip.add(entry);
    entry.push(bytes, true);

    if (this.streamError) {
      throw this.streamError;
    }

    return useStore ? 'STORE' : 'DEFLATE';
  }

  /**
   * Appends an explicit empty directory entry (`path/`) to the ZIP archive.
   */
  addEmptyDirectory(dirPath: string): void {
    if (this.isFinalized) {
      throw new Error('Cannot add directories to a finalized ZipArchiveBuilder.');
    }
    if (this.streamError) {
      throw this.streamError;
    }

    const clean = sanitizeZipPath(dirPath);
    if (!clean) return;

    const entry = new ZipPassThrough(`${clean}/`);
    this.zip.add(entry);
    entry.push(new Uint8Array(0), true);
  }

  /**
   * Writes the Central Directory and EOCD records and seals the ZIP Blob.
   */
  finalize(): ZipFinalizeResult {
    if (!this.isFinalized) {
      this.zip.end();
      this.isFinalized = true;
    }
    if (this.streamError) {
      throw this.streamError;
    }
    const blob = new Blob(this.chunks, { type: 'application/zip' });
    return {
      blob,
      archiveSizeBytes: this.totalArchiveBytes,
    };
  }
}