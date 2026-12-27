import type { ZipRootLayout } from '../types/zip-export.types';

/** Binary extensions that must bypass UTF-8 text decoding and optimization passes. */
const KNOWN_BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tiff', '.tif', '.avif', '.heic',
  '.psd', '.ai', '.sketch', '.fig', '.fbx', '.blend', '.glb', '.gltf', '.stl', '.3ds',
  '.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm', '.flv', '.m4v',
  '.mp3', '.wav', '.ogg', '.flac', '.aac', '.wma', '.m4a', '.mid', '.midi',
  '.zip', '.tar', '.gz', '.tgz', '.rar', '.7z', '.bz2', '.xz', '.zst', '.lz4', '.cab', '.iso', '.dmg',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.o', '.a', '.lib', '.pdb', '.wasm', '.pyc', '.class', '.jar', '.apk', '.ipa', '.nupkg',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp',
  '.sqlite', '.sqlite3', '.db', '.mdb', '.bson',
  '.ttf', '.otf', '.woff', '.woff2', '.eot',
  '.unitypackage', '.asset',
]);

/** Already-compressed formats where DEFLATE wastes CPU and can inflate size -> use STORE (level 0). */
const PRECOMPRESSED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.heic',
  '.mp4', '.mkv', '.mov', '.webm', '.m4v',
  '.mp3', '.ogg', '.flac', '.aac', '.m4a',
  '.zip', '.gz', '.tgz', '.rar', '.7z', '.bz2', '.xz', '.zst', '.lz4', '.jar', '.apk', '.ipa', '.nupkg', '.docx', '.xlsx', '.pptx',
  '.woff', '.woff2', '.pdf', '.wasm', '.br',
]);

const BINARY_PROBE_LIMIT = 8192;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/g;
const WINDOWS_DRIVE_REGEX = /^[a-zA-Z]:[\\/]?/;

function getLowerExt(filePath: string): string {
  const slashIdx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  const base = slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx).toLowerCase();
}

/**
 * Sanitizes any candidate path into a PKWARE-compliant, Zip-Slip-proof relative POSIX path.
 * - Normalizes backslashes to `/`
 * - Strips Windows drive prefixes (e.g. `C:\`) and leading slashes
 * - Drops `.` and `..` traversal segments and ASCII control characters
 */
export function sanitizeZipPath(rawPath: string): string {
  const normalized = rawPath
    .replace(CONTROL_CHAR_REGEX, '')
    .replace(WINDOWS_DRIVE_REGEX, '')
    .replace(/\\/g, '/');

  const cleanSegments: string[] = [];
  for (const rawSeg of normalized.split('/')) {
    const seg = rawSeg.trim();
    if (!seg || seg === '.' || seg === '..') continue;
    cleanSegments.push(seg);
  }

  return cleanSegments.join('/');
}

/**
 * Sanitizes the configured root structure file name (must be a single filename at archive root).
 */
export function sanitizeStructureFileName(rawName: string): string {
  const cleaned = rawName
    .replace(CONTROL_CHAR_REGEX, '')
    .replace(/[\\/]/g, '_')
    .replace(/[<>:"|?*]/g, '_')
    .trim();

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'DIRECTORY_STRUCTURE.txt';
  }
  return cleaned;
}

/**
 * Projects a FileNode relativePath into its target ZIP archive path according to `sourceMode` and `rootLayout`.
 */
export function resolveZipEntryPath(
  nodeRelativePath: string,
  rootName: string,
  sourceMode: 'browser-fs' | 'ide-sync',
  rootLayout: ZipRootLayout,
): string {
  const cleanNodePath = sanitizeZipPath(nodeRelativePath);
  const cleanRoot = sanitizeZipPath(rootName);

  // Compute canonical project-relative path (without leading root folder name)
  let canonicalRel = cleanNodePath;
  if (sourceMode === 'browser-fs' && cleanRoot) {
    if (cleanNodePath === cleanRoot) {
      canonicalRel = '';
    } else if (cleanNodePath.startsWith(`${cleanRoot}/`)) {
      canonicalRel = cleanNodePath.slice(cleanRoot.length + 1);
    }
  }

  if (rootLayout === 'preserve-root' && cleanRoot) {
    return canonicalRel ? `${cleanRoot}/${canonicalRel}` : cleanRoot;
  }

  return canonicalRel || cleanNodePath;
}

/**
 * Deterministic case-insensitive path collision resolver (safe for Windows/macOS extractors).
 * Mutates `usedLowerPaths` by registering the winning lowercase path.
 */
export function resolveZipPathCollision(
  desiredPath: string,
  usedLowerPaths: Set<string>,
  isStructureFile = false,
): { resolvedPath: string; collided: boolean } {
  const normalized = sanitizeZipPath(desiredPath) || 'unnamed_file';
  const lower = normalized.toLowerCase();

  if (!usedLowerPaths.has(lower)) {
    usedLowerPaths.add(lower);
    return { resolvedPath: normalized, collided: false };
  }

  const lastSlash = normalized.lastIndexOf('/');
  const dir = lastSlash >= 0 ? normalized.slice(0, lastSlash + 1) : '';
  const base = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';

  if (isStructureFile) {
    const preferred = `${dir}${stem}.generated${ext}`;
    if (!usedLowerPaths.has(preferred.toLowerCase())) {
      usedLowerPaths.add(preferred.toLowerCase());
      return { resolvedPath: preferred, collided: true };
    }
  }

  let counter = 1;
  while (counter < 10000) {
    const candidate = `${dir}${stem} (${counter})${ext}`;
    const candidateLower = candidate.toLowerCase();
    if (!usedLowerPaths.has(candidateLower)) {
      usedLowerPaths.add(candidateLower);
      return { resolvedPath: candidate, collided: true };
    }
    counter++;
  }

  const fallback = `${dir}${stem}_${Date.now()}${ext}`;
  usedLowerPaths.add(fallback.toLowerCase());
  return { resolvedPath: fallback, collided: true };
}

/**
 * Determines if raw bytes represent a binary file using extension whitelist + Git NUL-byte heuristic.
 */
export function isBinaryContent(bytes: Uint8Array, filePath: string): boolean {
  const ext = getLowerExt(filePath);
  if (ext && KNOWN_BINARY_EXTENSIONS.has(ext)) {
    return true;
  }

  if (bytes.byteLength === 0) {
    return false;
  }

  // Allow UTF-16 BOM text files to be treated as binary passthrough so UTF-8 decoder won't corrupt them
  if (
    bytes.byteLength >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  ) {
    return true;
  }

  const limit = Math.min(bytes.byteLength, BINARY_PROBE_LIMIT);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0x00) {
      return true;
    }
  }

  return false;
}

/**
 * Returns true if the file extension is already compressed (DEFLATE yields ~0% savings).
 */
export function isPrecompressedExtension(filePath: string): boolean {
  const ext = getLowerExt(filePath);
  return ext !== '' && PRECOMPRESSED_EXTENSIONS.has(ext);
}