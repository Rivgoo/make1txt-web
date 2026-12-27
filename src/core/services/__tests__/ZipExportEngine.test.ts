import { describe, it, expect, vi } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { runBundleGeneration } from '../BundleGeneratorEngine';
import { treeSitterCSharpRuntime } from '../csharp/TreeSitterCSharpRuntime';
import {
  isBinaryContent,
  resolveZipEntryPath,
  resolveZipPathCollision,
  sanitizeZipPath,
} from '@/core/utils/zip-path.utils';
import { DEFAULT_TREE_SYMBOLS, DEFAULT_ZIP_EXPORT_SETTINGS } from '@/store/constants';
import { DEFAULT_CSHARP_COMPRESSION_OPTIONS } from '@/core/constants/csharp-compression.constants';
import { PREDEFINED_OPTIMIZATION_RULES } from '@/core/constants/optimization.constants';
import type { TreeNodeSnapshot } from '@/core/types/zip-export.types';

describe('ZipExport Path Algebra & Security', () => {
  it('neutralizes Zip-Slip traversal, Windows drives, and backslashes', () => {
    expect(sanitizeZipPath('..\\..\\Windows\\System32\\cmd.exe')).toBe('Windows/System32/cmd.exe');
    expect(sanitizeZipPath('C:\\Projects\\MyApp\\src\\index.ts')).toBe('Projects/MyApp/src/index.ts');
    expect(sanitizeZipPath('/leading/./slash//file.txt')).toBe('leading/slash/file.txt');
  });

  it('projects browser-fs and ide-sync paths consistently for strip-root and preserve-root', () => {
    expect(resolveZipEntryPath('MyRepo/src/App.tsx', 'MyRepo', 'browser-fs', 'strip-root')).toBe('src/App.tsx');
    expect(resolveZipEntryPath('MyRepo/src/App.tsx', 'MyRepo', 'browser-fs', 'preserve-root')).toBe('MyRepo/src/App.tsx');
    expect(resolveZipEntryPath('src/App.tsx', 'MyRepo', 'ide-sync', 'strip-root')).toBe('src/App.tsx');
    expect(resolveZipEntryPath('src/App.tsx', 'MyRepo', 'ide-sync', 'preserve-root')).toBe('MyRepo/src/App.tsx');
  });

  it('resolves case-insensitive collisions deterministically', () => {
    const used = new Set<string>();
    expect(resolveZipPathCollision('src/Readme.md', used)).toEqual({
      resolvedPath: 'src/Readme.md',
      collided: false,
    });
    expect(resolveZipPathCollision('src/README.md', used)).toEqual({
      resolvedPath: 'src/README (1).md',
      collided: true,
    });
    expect(resolveZipPathCollision('DIRECTORY_STRUCTURE.txt', new Set(['directory_structure.txt']), true)).toEqual({
      resolvedPath: 'DIRECTORY_STRUCTURE.generated.txt',
      collided: true,
    });
  });

  it('detects binary content via extension and NUL-byte heuristic', () => {
    expect(isBinaryContent(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'logo.png')).toBe(true);
    expect(isBinaryContent(new Uint8Array([0x41, 0x00, 0x42]), 'data.custom')).toBe(true);
    expect(isBinaryContent(new TextEncoder().encode('export const x = 42;\n'), 'index.ts')).toBe(false);
  });
});

describe('BundleGeneratorEngine — Selective ZIP Export Pipeline', () => {
  const treeNodes: TreeNodeSnapshot[] = [
    {
      id: 'root',
      name: 'DemoProj',
      relativePath: 'DemoProj',
      isDirectory: true,
      parentId: null,
      isSelected: true,
      isIgnored: false,
      outputMode: 'full',
      outputModeSource: 'default',
    },
    {
      id: 'dir-src',
      name: 'src',
      relativePath: 'DemoProj/src',
      isDirectory: true,
      parentId: 'root',
      isSelected: true,
      isIgnored: false,
      outputMode: 'full',
      outputModeSource: 'default',
    },
    {
      id: 'f-cs',
      name: 'Fighter.cs',
      relativePath: 'DemoProj/src/Fighter.cs',
      isDirectory: false,
      parentId: 'dir-src',
      isSelected: true,
      isIgnored: false,
      outputMode: 'full',
      outputModeSource: 'default',
    },
    {
      id: 'f-meta',
      name: 'MetaOnly.cs',
      relativePath: 'DemoProj/src/MetaOnly.cs',
      isDirectory: false,
      parentId: 'dir-src',
      isSelected: true,
      isIgnored: false,
      outputMode: 'structure-only',
      outputModeSource: 'direct',
    },
  ];

  const fighterCs = `
using System;
namespace Demo {
  public class Fighter {
    // Strip this comment
    public void Attack(int dmg) {
      Console.WriteLine(dmg);
    }
  }
}`;

  const metaOnlyCs = `
namespace Demo {
  public interface IWeapon {
    int Power { get; }
  }
}`;

  it('packs DIRECTORY_STRUCTURE.txt with C# meta-analysis, compresses full .cs, and omits structure-only bodies', async () => {
    const res = await runBundleGeneration({
      exportFormat: 'zip',
      zipSettings: { ...DEFAULT_ZIP_EXPORT_SETTINGS },
      rootName: 'DemoProj',
      sourceMode: 'browser-fs',
      files: [
        {
          handle: null,
          path: 'DemoProj/src/Fighter.cs',
          content: fighterCs,
          outputMode: 'full',
          csharpCompressionLevel: 'compact',
        },
        {
          handle: null,
          path: 'DemoProj/src/MetaOnly.cs',
          content: metaOnlyCs,
          outputMode: 'structure-only',
          csharpCompressionLevel: 'none',
        },
      ],
      template: '{{path}}\n{{content}}',
      maxFileSizeBytes: 1024 * 1024,
      enableCSharpAnalysis: true,
      isCSharpCompressionEnabled: true,
      csharpCompressionOptions: DEFAULT_CSHARP_COMPRESSION_OPTIONS,
      treeInput: {
        generateTree: true,
        includeIgnored: false,
        showEmptyFolders: false,
        symbols: DEFAULT_TREE_SYMBOLS,
        treeWrapper: 'Directory Structure:\n\n{{tree}}',
        nodes: treeNodes,
      },
    });

    expect(res.zipManifest).toBeDefined();
    expect(res.zipManifest!.structureFileName).toBe('DIRECTORY_STRUCTURE.txt');
    expect(res.zipManifest!.totalFiles).toBe(1);
    expect(res.zipManifest!.structureOnlyOmittedFiles).toBe(1);
    expect(res.zipManifest!.optimizedFilesCount).toBe(1);

    const unzipped = unzipSync(new Uint8Array(await res.blob.arrayBuffer()));
    const keys = Object.keys(unzipped).sort();
    expect(keys).toEqual(['DIRECTORY_STRUCTURE.txt', 'src/Fighter.cs']);

    const treeText = strFromU8(unzipped['DIRECTORY_STRUCTURE.txt']);
    expect(treeText).toContain('Fighter.cs -> [ Classes: Fighter');
    expect(treeText).toContain('MetaOnly.cs -> [ Interfaces: IWeapon');

    const packedFighter = strFromU8(unzipped['src/Fighter.cs']);
    expect(packedFighter).toContain('public class Fighter');
    expect(packedFighter).not.toContain('Strip this comment');
  });

  it('preserves raw originals when zipSettings.applyOptimizations is false', async () => {
    const rules = PREDEFINED_OPTIMIZATION_RULES.map((r) =>
      r.id === 'opt-c-line' ? { ...r, isActive: true } : r,
    );
    const rawTs = 'const a = 1; // keep me in raw zip\n';

    const res = await runBundleGeneration({
      exportFormat: 'zip',
      zipSettings: {
        ...DEFAULT_ZIP_EXPORT_SETTINGS,
        applyOptimizations: false,
        includeStructureFile: false,
      },
      rootName: 'DemoProj',
      sourceMode: 'ide-sync',
      files: [
        {
          handle: null,
          path: 'src/app.ts',
          content: rawTs,
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
      ],
      template: '',
      maxFileSizeBytes: 0,
      isOptimizationEnabled: true,
      optimizationRules: rules,
    });

    const unzipped = unzipSync(new Uint8Array(await res.blob.arrayBuffer()));
    expect(Object.keys(unzipped)).toEqual(['src/app.ts']);
    expect(strFromU8(unzipped['src/app.ts'])).toBe(rawTs);
    expect(res.zipManifest!.optimizedFilesCount).toBe(0);
  });

  it('resolves collision cleanly when repository already contains DIRECTORY_STRUCTURE.txt', async () => {
    const userDoc = 'User authored structure doc';
    const res = await runBundleGeneration({
      exportFormat: 'zip',
      zipSettings: { ...DEFAULT_ZIP_EXPORT_SETTINGS },
      rootName: 'DemoProj',
      sourceMode: 'ide-sync',
      files: [
        {
          handle: null,
          path: 'DIRECTORY_STRUCTURE.txt',
          content: userDoc,
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
      ],
      template: '',
      maxFileSizeBytes: 0,
      treeInput: {
        generateTree: true,
        includeIgnored: false,
        showEmptyFolders: false,
        symbols: DEFAULT_TREE_SYMBOLS,
        treeWrapper: '{{tree}}',
        nodes: [
          {
            id: 'r',
            name: 'DemoProj',
            relativePath: 'DemoProj',
            isDirectory: true,
            parentId: null,
            isSelected: true,
            isIgnored: false,
            outputMode: 'full',
            outputModeSource: 'default',
          },
          {
            id: 'f1',
            name: 'DIRECTORY_STRUCTURE.txt',
            relativePath: 'DIRECTORY_STRUCTURE.txt',
            isDirectory: false,
            parentId: 'r',
            isSelected: true,
            isIgnored: false,
            outputMode: 'full',
            outputModeSource: 'default',
          },
        ],
      },
    });

    const unzipped = unzipSync(new Uint8Array(await res.blob.arrayBuffer()));
    expect(Object.keys(unzipped).sort()).toEqual([
      'DIRECTORY_STRUCTURE.generated.txt',
      'DIRECTORY_STRUCTURE.txt',
    ]);
    expect(strFromU8(unzipped['DIRECTORY_STRUCTURE.txt'])).toBe(userDoc);
    expect(res.zipManifest!.collisions).toHaveLength(1);
    expect(res.zipManifest!.collisions[0].reason).toBe('structure-conflict');
  });

  it('preserves binary files byte-for-byte via FileSystemFileHandle fast-path', async () => {
    const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]);
    const mockHandle = {
      kind: 'file',
      name: 'icon.png',
      getFile: async () =>
        ({
          size: fakePngBytes.byteLength,
          lastModified: 1700000000000,
          arrayBuffer: async () => fakePngBytes.buffer.slice(0),
          text: async () => {
            throw new Error('Binary fast-path must NEVER call file.text()');
          },
        }) as unknown as File,
    } as unknown as FileSystemFileHandle;

    const res = await runBundleGeneration({
      exportFormat: 'zip',
      zipSettings: { ...DEFAULT_ZIP_EXPORT_SETTINGS, includeStructureFile: false },
      rootName: 'DemoProj',
      sourceMode: 'browser-fs',
      files: [
        {
          handle: mockHandle,
          path: 'DemoProj/assets/icon.png',
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
      ],
      template: '',
      maxFileSizeBytes: 1024 * 1024,
    });

    const unzipped = unzipSync(new Uint8Array(await res.blob.arrayBuffer()));
    expect(Array.from(unzipped['assets/icon.png'])).toEqual(Array.from(fakePngBytes));
    expect(res.zipManifest!.binaryFilesCount).toBe(1);
    expect(res.zipManifest!.entries[0].compressionMethod).toBe('STORE');
  });

  it('parses each .cs file only once during combined AST analysis + compression', async () => {
    const parseSpy = vi.spyOn(treeSitterCSharpRuntime, 'parse');
    try {
      const res = await runBundleGeneration({
        exportFormat: 'zip',
        zipSettings: { ...DEFAULT_ZIP_EXPORT_SETTINGS },
        rootName: 'DemoProj',
        sourceMode: 'browser-fs',
        files: [
          {
            handle: null,
            path: 'DemoProj/src/Fighter.cs',
            content: fighterCs,
            outputMode: 'full',
            csharpCompressionLevel: 'compact',
          },
          {
            handle: null,
            path: 'DemoProj/src/MetaOnly.cs',
            content: metaOnlyCs,
            outputMode: 'structure-only',
            csharpCompressionLevel: 'none',
          },
        ],
        template: '',
        maxFileSizeBytes: 1024 * 1024,
        enableCSharpAnalysis: true,
        isCSharpCompressionEnabled: true,
        csharpCompressionOptions: DEFAULT_CSHARP_COMPRESSION_OPTIONS,
        treeInput: {
          generateTree: true,
          includeIgnored: false,
          showEmptyFolders: false,
          symbols: DEFAULT_TREE_SYMBOLS,
          treeWrapper: '{{tree}}',
          nodes: treeNodes,
        },
      });

      expect(parseSpy).toHaveBeenCalledTimes(2);
      expect(res.zipManifest!.entries[0].kind).toBe('structure');
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('preserves UTF-8 / Cyrillic filenames with PKWARE Bit 11 (0x0800) set', async () => {
    const content = 'export const greeting = "Привіт, світе!";\n';
    const res = await runBundleGeneration({
      exportFormat: 'zip',
      zipSettings: { ...DEFAULT_ZIP_EXPORT_SETTINGS, includeStructureFile: false },
      rootName: 'МійПроєкт',
      sourceMode: 'ide-sync',
      files: [
        {
          handle: null,
          path: 'src/Модуль/Тест.ts',
          content,
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
      ],
      template: '',
      maxFileSizeBytes: 0,
    });

    const bytes = new Uint8Array(await res.blob.arrayBuffer());
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // Local File Header signature = 0x04034b50, General Purpose Bit Flag at offset 6
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    const generalPurposeFlags = dv.getUint16(6, true);
    expect(generalPurposeFlags & 0x0800).toBe(0x0800);

    const unzipped = unzipSync(bytes);
    expect(Object.keys(unzipped)).toEqual(['src/Модуль/Тест.ts']);
    expect(strFromU8(unzipped['src/Модуль/Тест.ts'])).toBe(content);
  });

  it('supports preserve-root layout consistently across browser-fs and ide-sync', async () => {
    const res = await runBundleGeneration({
      exportFormat: 'zip',
      zipSettings: {
        ...DEFAULT_ZIP_EXPORT_SETTINGS,
        includeStructureFile: false,
        rootLayout: 'preserve-root',
      },
      rootName: 'DemoProj',
      sourceMode: 'ide-sync',
      files: [
        {
          handle: null,
          path: 'src/index.ts',
          content: 'export {};\n',
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
      ],
      template: '',
      maxFileSizeBytes: 0,
    });

    const unzipped = unzipSync(new Uint8Array(await res.blob.arrayBuffer()));
    expect(Object.keys(unzipped)).toEqual(['DemoProj/src/index.ts']);
  });

  it('does not rename generated structure file if colliding project file was skipped by size limit', async () => {
    const res = await runBundleGeneration({
      exportFormat: 'zip',
      zipSettings: { ...DEFAULT_ZIP_EXPORT_SETTINGS },
      rootName: 'DemoProj',
      sourceMode: 'ide-sync',
      files: [
        {
          handle: null,
          path: 'DIRECTORY_STRUCTURE.txt',
          content: 'X'.repeat(500),
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
      ],
      template: '',
      maxFileSizeBytes: 100,
      treeInput: {
        generateTree: true,
        includeIgnored: false,
        showEmptyFolders: false,
        symbols: DEFAULT_TREE_SYMBOLS,
        treeWrapper: '{{tree}}',
        nodes: [
          {
            id: 'r',
            name: 'DemoProj',
            relativePath: 'DemoProj',
            isDirectory: true,
            parentId: null,
            isSelected: true,
            isIgnored: false,
            outputMode: 'full',
            outputModeSource: 'default',
          },
          {
            id: 'f1',
            name: 'DIRECTORY_STRUCTURE.txt',
            relativePath: 'DIRECTORY_STRUCTURE.txt',
            isDirectory: false,
            parentId: 'r',
            isSelected: true,
            isIgnored: false,
            outputMode: 'full',
            outputModeSource: 'default',
          },
        ],
      },
    });

    const unzipped = unzipSync(new Uint8Array(await res.blob.arrayBuffer()));
    expect(Object.keys(unzipped)).toEqual(['DIRECTORY_STRUCTURE.txt']);
    expect(res.zipManifest!.structureFileName).toBe('DIRECTORY_STRUCTURE.txt');
    expect(res.zipManifest!.skippedOversizedFiles).toBe(1);
    expect(res.zipManifest!.collisions).toHaveLength(0);
  });

  it('aborts cleanly when AbortSignal is triggered mid-generation', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      runBundleGeneration({
        exportFormat: 'zip',
        zipSettings: { ...DEFAULT_ZIP_EXPORT_SETTINGS },
        rootName: 'DemoProj',
        sourceMode: 'ide-sync',
        files: [
          {
            handle: null,
            path: 'src/a.ts',
            content: 'const a = 1;',
            outputMode: 'full',
            csharpCompressionLevel: 'none',
          },
        ],
        template: '',
        maxFileSizeBytes: 0,
        signal: controller.signal,
      }),
    ).rejects.toThrowError(/Aborted/);
  });

  it('emits explicit empty directories when includeEmptyFolders is enabled', async () => {
    const res = await runBundleGeneration({
      exportFormat: 'zip',
      zipSettings: {
        ...DEFAULT_ZIP_EXPORT_SETTINGS,
        includeStructureFile: false,
        includeEmptyFolders: true,
      },
      rootName: 'DemoProj',
      sourceMode: 'browser-fs',
      files: [
        {
          handle: null,
          path: 'DemoProj/src/main.ts',
          content: 'console.log(1);\n',
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
      ],
      emptyFolders: ['DemoProj/assets/empty'],
      template: '',
      maxFileSizeBytes: 0,
    });

    const unzipped = unzipSync(new Uint8Array(await res.blob.arrayBuffer()));
    expect(Object.keys(unzipped).sort()).toEqual(['assets/empty/', 'src/main.ts']);
    expect(res.zipManifest!.emptyFoldersCount).toBe(1);
  });

  it('writes identical LFH and CDH headers (flags, crc32, sizes, method, timestamps) with zero Data Descriptor mismatch', async () => {
    const res = await runBundleGeneration({
      exportFormat: 'zip',
      zipSettings: {
        ...DEFAULT_ZIP_EXPORT_SETTINGS,
        includeEmptyFolders: true,
      },
      rootName: 'DemoProj',
      sourceMode: 'browser-fs',
      files: [
        {
          handle: null,
          path: 'DemoProj/src/ascii.ts',
          content: 'export const x = "hello ".repeat(50);\n',
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
        {
          handle: null,
          path: 'DemoProj/src/Модуль/Кирилиця.cs',
          content: fighterCs,
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
        {
          handle: null,
          path: 'DemoProj/src/tiny.txt',
          content: 'hi',
          outputMode: 'full',
          csharpCompressionLevel: 'none',
        },
      ],
      emptyFolders: ['DemoProj/empty_dir'],
      template: '',
      maxFileSizeBytes: 0,
      treeInput: {
        generateTree: true,
        includeIgnored: false,
        showEmptyFolders: true,
        symbols: DEFAULT_TREE_SYMBOLS,
        treeWrapper: '{{tree}}',
        nodes: treeNodes,
      },
    });

    const bytes = new Uint8Array(await res.blob.arrayBuffer());
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    let eocd = bytes.byteLength - 22;
    while (eocd >= 0 && dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
    expect(eocd).toBeGreaterThanOrEqual(0);

    const total = dv.getUint16(eocd + 10, true);
    const cdSize = dv.getUint32(eocd + 12, true);
    const cdOffset = dv.getUint32(eocd + 16, true);
    expect(cdOffset + cdSize).toBe(eocd);

    let pos = cdOffset;
    for (let i = 0; i < total; i++) {
      expect(dv.getUint32(pos, true)).toBe(0x02014b50);
      const cdFlags = dv.getUint16(pos + 8, true);
      const cdMethod = dv.getUint16(pos + 10, true);
      const cdTime = dv.getUint16(pos + 12, true);
      const cdDate = dv.getUint16(pos + 14, true);
      const cdCrc = dv.getUint32(pos + 16, true);
      const cdComp = dv.getUint32(pos + 20, true);
      const cdUncomp = dv.getUint32(pos + 24, true);
      const cdNameLen = dv.getUint16(pos + 28, true);
      const cdExtraLen = dv.getUint16(pos + 30, true);
      const cdCommentLen = dv.getUint16(pos + 32, true);
      const lfhOffset = dv.getUint32(pos + 42, true);

      expect(dv.getUint32(lfhOffset, true)).toBe(0x04034b50);
      expect(dv.getUint16(lfhOffset + 6, true)).toBe(cdFlags);
      expect(cdFlags & 0x0008).toBe(0); // No Data Descriptor bit
      expect(cdFlags & 0x0800).toBe(0x0800); // UTF-8 bit set
      expect(dv.getUint16(lfhOffset + 8, true)).toBe(cdMethod);
      expect(dv.getUint16(lfhOffset + 10, true)).toBe(cdTime);
      expect(dv.getUint16(lfhOffset + 12, true)).toBe(cdDate);
      expect(dv.getUint32(lfhOffset + 14, true)).toBe(cdCrc);
      expect(dv.getUint32(lfhOffset + 18, true)).toBe(cdComp);
      expect(dv.getUint32(lfhOffset + 22, true)).toBe(cdUncomp);

      pos += 46 + cdNameLen + cdExtraLen + cdCommentLen;
    }

    expect(pos).toBe(eocd);
    expect(unzipSync(bytes)['src/tiny.txt']).toBeDefined();
  });
});