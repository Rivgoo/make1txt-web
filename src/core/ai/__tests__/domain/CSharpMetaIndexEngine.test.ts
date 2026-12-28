import { describe, it, expect } from 'vitest';
import {
  CSharpMetaIndexSession,
  computeUbiquitousTypes,
  extractFileStem,
  formatAsmdefMeta,
  parseAsmdefStructured,
} from '@/core/services/csharp/CSharpMetaIndexEngine';
import {
  csharpAnalyzer,
  deserializeFileMetaData,
  serializeFileMetaData,
  type FileMetaData,
} from '@/core/services/CSharpAnalyzer';
import { treeSitterCSharpRuntime } from '@/core/services/csharp/TreeSitterCSharpRuntime';

function makeSyntheticMeta(ownClass: string, usedTypes: string[]): FileMetaData {
  return {
    classes: [{ name: ownClass, baseClass: null, interfaces: [] }],
    interfaces: [],
    structs: [],
    records: [],
    enums: [],
    delegates: [],
    publicMethods: [],
    publicProperties: [],
    publicFields: [],
    usedTypes: new Set([ownClass, ...usedTypes]),
  };
}

describe('CSharpMetaIndexEngine — Shared Indexer, Compact Formatting & IDF Pruning', () => {
  it('parses .asmdef JSON with C-style comments and filters GUID references', () => {
    const raw = `
    // Unity World Application assembly definition
    {
      "name": "Rivne.World.Application",
      /* Multi-line comment with "quotes" inside */
      "references": [
        "GUID:a1b2c3d4e5f6",
        "Rivne.Base.Core",
        "Assets/Modules/Rivne.World.Domain"
      ]
    }`;

    const parsed = parseAsmdefStructured(raw);
    expect(parsed).toEqual({
      moduleName: 'Rivne.World.Application',
      references: ['Rivne.Base.Core', 'Rivne.World.Domain'],
    });

    expect(formatAsmdefMeta(parsed!, 'full')).toBe(
      ' -> [ Module: Rivne.World.Application ✦ Refs: Rivne.Base.Core, Rivne.World.Domain ]',
    );
    expect(formatAsmdefMeta(parsed!, 'compact')).toBe(
      ' | M:Rivne.World.Application->Rivne.Base.Core,Rivne.World.Domain',
    );
    expect(formatAsmdefMeta({ moduleName: 'Rivne.Base.Core', references: [] }, 'compact')).toBe(
      ' | M:Rivne.Base.Core',
    );
    expect(parseAsmdefStructured('{ malformed json')).toBeNull();
  });

  it('computes IDF ubiquitous types accurately while excluding self-dependencies', () => {
    const registry = new Set<string>(['ILogger', 'Result', 'HydroNode']);
    const metas: FileMetaData[] = [];

    // 16 files referencing ILogger and Result (df = 16 >= max(15, ceil(0.15 * 20)) = 15)
    for (let i = 0; i < 16; i++) {
      const cls = `Worker${i}`;
      registry.add(cls);
      const deps = ['ILogger', 'Result'];
      if (i < 3) deps.push('HydroNode');
      metas.push(makeSyntheticMeta(cls, deps));
    }

    // 4 files declaring ILogger/Result/HydroNode/Extra without referencing ILogger/Result externally
    metas.push(makeSyntheticMeta('ILogger', []));
    metas.push(makeSyntheticMeta('Result', []));
    metas.push(makeSyntheticMeta('HydroNode', []));
    registry.add('ExtraType');
    metas.push(makeSyntheticMeta('ExtraType', []));

    const res = computeUbiquitousTypes(metas, registry);
    expect(res.totalCSharpFiles).toBe(20);
    expect(res.frequencies.get('ILogger')).toBe(16);
    expect(res.frequencies.get('Result')).toBe(16);
    expect(res.frequencies.get('HydroNode')).toBe(3);
    expect(res.ubiquitousTypes.has('ILogger')).toBe(true);
    expect(res.ubiquitousTypes.has('Result')).toBe(true);
    expect(res.ubiquitousTypes.has('HydroNode')).toBe(false);
  });

  it('elides matching filename stem, prunes ubiquitous deps, and preserves full legacy parity via Tree-sitter', () => {
    const session = new CSharpMetaIndexSession();

    const hydroServiceCode = `
namespace Rivne.World.Application.Hydrology {
  public class HydrologyQueryService : BaseQuery, IHydrologyQueryService {
    public int MaxDepth;
    public bool IsReady { get; }
    public HydroNode Query(WaterBodyId id, ILogger log) {
      return default;
    }
  }
  public enum QueryStatus { Ok, Missing }
}`;

    const tree = treeSitterCSharpRuntime.parse(hydroServiceCode)!;
    expect(tree).not.toBeNull();
    try {
      session.ingestCSharpTree(
        'Assets/_Project/Scripts/Code/World/Application/Hydrology/HydrologyQueryService.cs',
        tree,
      );
    } finally {
      tree.delete();
    }

    // Register referenced project types + make ILogger ubiquitous across 15 other files
    session.ingestFileMeta('Base/ILogger.cs', makeSyntheticMeta('ILogger', []));
    session.ingestFileMeta('Hydro/HydroNode.cs', makeSyntheticMeta('HydroNode', []));
    session.ingestFileMeta('Hydro/WaterBodyId.cs', makeSyntheticMeta('WaterBodyId', []));
    session.ingestFileMeta('Hydro/Helper.cs', makeSyntheticMeta('Helper', ['WaterBodyId']));
    for (let i = 0; i < 15; i++) {
      session.ingestFileMeta(`Other/Service${i}.cs`, makeSyntheticMeta(`Service${i}`, ['ILogger']));
    }

    const targetPath =
      'Assets/_Project/Scripts/Code/World/Application/Hydrology/HydrologyQueryService.cs';

    // Compact format: stem elided (`:BaseQuery(IHydrologyQueryService)`), extra enum kept,
    // ubiquitous `ILogger` pruned, rarest dep `HydroNode` (df=1) sorted ahead of `WaterBodyId` (df=2).
    const compactRes = session.finalize({
      verbosity: 'compact',
      targetPaths: [targetPath],
    });
    expect(compactRes.ubiquitousTypes).toEqual(['ILogger']);
    expect(compactRes.formattedMetaMap[targetPath]).toBe(
      ' | T::BaseQuery(IHydrologyQueryService),QueryStatus | D:HydroNode,WaterBodyId',
    );
    expect(compactRes.formattedMetaMap[targetPath]).not.toContain('Methods:');
    expect(compactRes.formattedMetaMap[targetPath]).not.toContain('ILogger');

    // Full format: byte-identical legacy export syntax
    const fullRes = session.finalize({
      verbosity: 'full',
      targetPaths: [targetPath],
    });
    expect(fullRes.formattedMetaMap[targetPath]).toContain(
      'Classes: HydrologyQueryService : BaseQuery (IHydrologyQueryService)',
    );
    expect(fullRes.formattedMetaMap[targetPath]).toContain('Enums: QueryStatus');
    expect(fullRes.formattedMetaMap[targetPath]).toContain('Fields: int MaxDepth');
    expect(fullRes.formattedMetaMap[targetPath]).toContain('Props: bool IsReady');
    expect(fullRes.formattedMetaMap[targetPath]).toContain('Methods: HydroNode Query');
    expect(fullRes.formattedMetaMap[targetPath]).toContain('ILogger');
  });

  it('caps compact dependencies at maxCompactDeps with +N overflow indicator', () => {
    const session = new CSharpMetaIndexSession();
    const depNames: string[] = [];

    for (let i = 0; i < 15; i++) {
      const dep = `DepType${String(i).padStart(2, '0')}`;
      depNames.push(dep);
      session.ingestFileMeta(`Types/${dep}.cs`, makeSyntheticMeta(dep, []));
    }

    session.ingestFileMeta('Orchestrator.cs', makeSyntheticMeta('Orchestrator', depNames));

    const res = session.finalize({
      verbosity: 'compact',
      maxCompactDeps: 12,
      targetPaths: ['Orchestrator.cs'],
    });

    // Stem "Orchestrator" matches filename with no inheritance -> T: completely elided!
    expect(res.formattedMetaMap['Orchestrator.cs']).toMatch(/^ \| D:DepType00,.*,\+3$/);
    expect(res.formattedMetaMap['Orchestrator.cs']).not.toContain('T:');
  });

  it('round-trips FileMetaData serialization cleanly and extracts stems safely', () => {
    const parsed = csharpAnalyzer.parseFile('public interface IFoo { int X { get; } }')!;
    const serialized = serializeFileMetaData(parsed);
    expect(Array.isArray(serialized.usedTypes)).toBe(true);

    const restored = deserializeFileMetaData(serialized);
    expect(restored.usedTypes instanceof Set).toBe(true);
    expect(restored.interfaces[0].name).toBe('IFoo');

    expect(extractFileStem('Assets/_Project/World/HydroNode.cs')).toBe('HydroNode');
    expect(extractFileStem('Rivne\\Assets\\MyFile.asmdef')).toBe('MyFile');
    expect(extractFileStem('.gitignore')).toBe('.gitignore');
  });
});