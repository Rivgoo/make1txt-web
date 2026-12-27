import { deflateSync } from 'fflate';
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

interface CentralDirectoryRecord {
  nameBytes: Uint8Array;
  method: 0 | 8;
  flags: number;
  dosTime: number;
  dosDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  externalAttributes: number;
}

// PKWARE APPNOTE 4.4.4 General Purpose Bit Flag: Bit 11 = UTF-8 filename/comment encoding.
// Bit 3 (Data Descriptor) is intentionally NOT set because CRC-32 and sizes are written
// directly in both the Local File Header and Central Directory Header, avoiding the
// fflate.Zip streaming flag mismatch (LFH=0x0008 vs CDH=0x0000) that triggers 7-Zip
// "Headers Error" warnings on every entry.
const UTF8_FLAG = 0x0800;
const ZIP_VERSION = 20; // 2.0 (DEFLATE & directories)
const DOS_DIR_ATTR = 0x10;

const LFH_SIGNATURE = 0x04034b50;
const CDH_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

const textEncoder = new TextEncoder();

// Precomputed IEEE 802.3 CRC-32 lookup table (reversed polynomial 0xEDB88320).
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeDosDateTime(mtime?: Date | number): { dosTime: number; dosDate: number } {
  const date =
    mtime instanceof Date
      ? mtime
      : typeof mtime === 'number' && Number.isFinite(mtime)
        ? new Date(mtime)
        : new Date();

  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function toArrayBufferBytes(view: Uint8Array): Uint8Array<ArrayBuffer> {
  if (view.buffer instanceof ArrayBuffer && view.byteOffset === 0 && view.byteLength === view.buffer.byteLength) {
    return view as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy;
}

/**
 * Streaming, PKWARE-APPNOTE-compliant ZIP archive builder backed by `fflate.deflateSync`.
 * Writes exact CRC-32, compressed size, uncompressed size, and identical flags (0x0800)
 * in both Local File Headers and Central Directory Headers so 7-Zip, Windows Explorer,
 * macOS Archive Utility, and Linux unzip extract with zero header errors.
 */
export class ZipArchiveBuilder {
  private readonly chunks: Uint8Array<ArrayBuffer>[] = [];
  private readonly records: CentralDirectoryRecord[] = [];
  private currentOffset = 0;
  private isFinalized = false;

  private pushChunk(chunk: Uint8Array<ArrayBuffer>): void {
    if (chunk.byteLength === 0) return;
    this.chunks.push(chunk);
    this.currentOffset += chunk.byteLength;
  }

  private writeLocalHeader(record: CentralDirectoryRecord): void {
    const header = new Uint8Array(30 + record.nameBytes.byteLength);
    const dv = new DataView(header.buffer);

    dv.setUint32(0, LFH_SIGNATURE, true);
    dv.setUint16(4, ZIP_VERSION, true);
    dv.setUint16(6, record.flags, true);
    dv.setUint16(8, record.method, true);
    dv.setUint16(10, record.dosTime, true);
    dv.setUint16(12, record.dosDate, true);
    dv.setUint32(14, record.crc32, true);
    dv.setUint32(18, record.compressedSize, true);
    dv.setUint32(22, record.uncompressedSize, true);
    dv.setUint16(26, record.nameBytes.byteLength, true);
    dv.setUint16(28, 0, true); // extra field length
    header.set(record.nameBytes, 30);

    this.pushChunk(header);
  }

  /**
   * Appends a file entry directly to the output chunk stream and returns the compression method used.
   */
  addFile(
    archivePath: string,
    bytes: Uint8Array,
    options: ZipEntryWriteOptions,
  ): 'STORE' | 'DEFLATE' {
    if (this.isFinalized) {
      throw new Error('Cannot add files to a finalized ZipArchiveBuilder.');
    }

    const safePath = sanitizeZipPath(archivePath);
    if (!safePath) {
      throw new Error(`Invalid empty archive path for entry: "${archivePath}"`);
    }

    const nameBytes = textEncoder.encode(safePath);
    const crc32 = computeCrc32(bytes);
    const { dosTime, dosDate } = encodeDosDateTime(options.mtime);

    const forceStore =
      options.forceStore === true ||
      options.compressionLevel === 0 ||
      bytes.byteLength === 0 ||
      isPrecompressedExtension(safePath);

    let method: 0 | 8 = 0;
    let payload: Uint8Array<ArrayBuffer>;

    if (forceStore) {
      payload = toArrayBufferBytes(bytes);
    } else {
      const deflated = deflateSync(bytes, { level: options.compressionLevel });
      if (deflated.byteLength < bytes.byteLength) {
        method = 8;
        payload = toArrayBufferBytes(deflated);
      } else {
        // Store verbatim if DEFLATE does not reduce size (avoids negative compression)
        method = 0;
        payload = toArrayBufferBytes(bytes);
      }
    }

    const record: CentralDirectoryRecord = {
      nameBytes,
      method,
      flags: UTF8_FLAG,
      dosTime,
      dosDate,
      crc32,
      compressedSize: payload.byteLength,
      uncompressedSize: bytes.byteLength,
      localHeaderOffset: this.currentOffset,
      externalAttributes: 0,
    };

    this.writeLocalHeader(record);
    this.pushChunk(payload);
    this.records.push(record);

    return method === 0 ? 'STORE' : 'DEFLATE';
  }

  /**
   * Appends an explicit empty directory entry (`path/`) to the ZIP archive.
   */
  addEmptyDirectory(dirPath: string): void {
    if (this.isFinalized) {
      throw new Error('Cannot add directories to a finalized ZipArchiveBuilder.');
    }

    const clean = sanitizeZipPath(dirPath);
    if (!clean) return;

    const nameBytes = textEncoder.encode(`${clean}/`);
    const { dosTime, dosDate } = encodeDosDateTime(Date.now());

    const record: CentralDirectoryRecord = {
      nameBytes,
      method: 0,
      flags: UTF8_FLAG,
      dosTime,
      dosDate,
      crc32: 0,
      compressedSize: 0,
      uncompressedSize: 0,
      localHeaderOffset: this.currentOffset,
      externalAttributes: DOS_DIR_ATTR,
    };

    this.writeLocalHeader(record);
    this.records.push(record);
  }

  /**
   * Writes the Central Directory and EOCD records and seals the ZIP Blob.
   */
  finalize(): ZipFinalizeResult {
    if (!this.isFinalized) {
      const centralDirOffset = this.currentOffset;
      let centralDirSize = 0;

      for (const record of this.records) {
        const entry = new Uint8Array(46 + record.nameBytes.byteLength);
        const dv = new DataView(entry.buffer);

        dv.setUint32(0, CDH_SIGNATURE, true);
        dv.setUint16(4, ZIP_VERSION, true); // version made by
        dv.setUint16(6, ZIP_VERSION, true); // version needed to extract
        dv.setUint16(8, record.flags, true);
        dv.setUint16(10, record.method, true);
        dv.setUint16(12, record.dosTime, true);
        dv.setUint16(14, record.dosDate, true);
        dv.setUint32(16, record.crc32, true);
        dv.setUint32(20, record.compressedSize, true);
        dv.setUint32(24, record.uncompressedSize, true);
        dv.setUint16(28, record.nameBytes.byteLength, true);
        dv.setUint16(30, 0, true); // extra field length
        dv.setUint16(32, 0, true); // file comment length
        dv.setUint16(34, 0, true); // disk number start
        dv.setUint16(36, 0, true); // internal file attributes
        dv.setUint32(38, record.externalAttributes, true);
        dv.setUint32(42, record.localHeaderOffset, true);
        entry.set(record.nameBytes, 46);

        this.pushChunk(entry);
        centralDirSize += entry.byteLength;
      }

      const eocd = new Uint8Array(22);
      const dv = new DataView(eocd.buffer);
      dv.setUint32(0, EOCD_SIGNATURE, true);
      dv.setUint16(4, 0, true); // disk number
      dv.setUint16(6, 0, true); // disk with central directory
      dv.setUint16(8, this.records.length, true);
      dv.setUint16(10, this.records.length, true);
      dv.setUint32(12, centralDirSize, true);
      dv.setUint32(16, centralDirOffset, true);
      dv.setUint16(20, 0, true); // archive comment length

      this.pushChunk(eocd);
      this.isFinalized = true;
    }

    const blob = new Blob(this.chunks, { type: 'application/zip' });
    return {
      blob,
      archiveSizeBytes: this.currentOffset,
    };
  }
}
