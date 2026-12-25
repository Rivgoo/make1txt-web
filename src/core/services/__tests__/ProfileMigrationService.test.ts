import { describe, it, expect } from 'vitest';
import type { GlobalSettings, Profile, SavedLocalFilters } from '@/core/types/file.types';
import { DEFAULT_GLOBAL_SETTINGS } from '@/store/constants';
import { DEFAULT_CSHARP_COMPRESSION_OPTIONS } from '@/core/constants/csharp-compression.constants';
import {
  anchorCanonicalPath,
  analyzeMigrationCompatibility,
  applyRulesBundleToFilters,
  canonicalizeSavedLocalFilters,
  exportProfilesToJsonString,
  exportRulesToBundle,
  parseAndValidateRulesBundle,
  parseImportedProfilesJson,
  rebasePath,
  rebaseSavedLocalFilters,
  stripRootPrefix,
} from '../ProfileMigrationService';

function createSampleFilters(root = 'MyGame'): SavedLocalFilters {
  return {
    hiddenExtensions: ['.log', '.tmp'],
    customPatterns: [
      { id: 'p1', pattern: `${root}/Assets/Temp`, isActive: true, matchType: 'exact' },
      { id: 'p2', pattern: '*.spec.ts', isActive: true, matchType: 'glob' },
      { id: 'p3', pattern: `${root}/Packages/Cache`, isActive: false, matchType: 'glob' },
    ],
    outputModeOverrides: {
      [`${root}/Assets/ThirdParty`]: 'structure-only',
      [`${root}/Assets/ThirdParty/Keep`]: 'full',
    },
    showGloballyIgnored: false,
    showLocallyIgnored: true,
    showEmptyFolders: false,
    generateTree: true,
    treeIncludeIgnored: false,
    isOptimizationEnabled: true,
    optimizationRules: [
      {
        id: 'r1',
        name: 'Strip Logs',
        category: 'custom',
        pattern: 'console\\.log',
        flags: 'g',
        replacement: '',
        isActive: true,
        isPredefined: false,
      },
    ],
    enableCSharpAnalysis: true,
    isCSharpCompressionEnabled: true,
    defaultCSharpCompressionLevel: 'compact',
    csharpCompressionOverrides: {
      [`${root}/Assets/Scripts/Core`]: 'clean',
      [`${root}/Assets/Scripts/Legacy`]: 'skeleton',
    },
    csharpCompressionOptions: { ...DEFAULT_CSHARP_COMPRESSION_OPTIONS },
  };
}

function createSampleSettings(): GlobalSettings {
  return {
    ...DEFAULT_GLOBAL_SETTINGS,
    maxFileSizeKb: 2048,
    useGitignore: false,
  };
}

describe('ProfileMigrationService', () => {
  describe('path algebra', () => {
    it('strips root prefix accurately including root itself', () => {
      expect(stripRootPrefix('MyGame/Assets/Scripts', 'MyGame')).toBe('Assets/Scripts');
      expect(stripRootPrefix('MyGame', 'MyGame')).toBe('');
      expect(stripRootPrefix('OtherRoot/src', 'MyGame')).toBe('OtherRoot/src');
      expect(stripRootPrefix('Assets/Scripts', null)).toBe('Assets/Scripts');
      expect(stripRootPrefix('MyGame\\Assets\\Scripts', 'MyGame')).toBe('Assets/Scripts');
    });

    it('anchors canonical path to target root', () => {
      expect(anchorCanonicalPath('Assets/Scripts', 'MyGame_v2')).toBe('MyGame_v2/Assets/Scripts');
      expect(anchorCanonicalPath('', 'MyGame_v2')).toBe('MyGame_v2');
      expect(anchorCanonicalPath('MyGame_v2', 'MyGame_v2')).toBe('MyGame_v2/MyGame_v2');
    });

    it('satisfies identity when oldRoot === newRoot', () => {
      expect(rebasePath('MyGame/Assets/Player.cs', 'MyGame', 'MyGame')).toBe(
        'MyGame/Assets/Player.cs',
      );
      expect(rebasePath('MyGame', 'MyGame', 'MyGame')).toBe('MyGame');
    });

    it('rebases across renamed roots and from null (unbound)', () => {
      expect(rebasePath('MyGame/Assets/Player.cs', 'MyGame', 'MyGame_2026')).toBe(
        'MyGame_2026/Assets/Player.cs',
      );
      expect(rebasePath('Assets/Player.cs', null, 'MyGame_2026')).toBe(
        'MyGame_2026/Assets/Player.cs',
      );
    });
  });

  describe('rebaseSavedLocalFilters', () => {
    it('rebases overrides, exact patterns, and prefixed globs while preserving agnostic globs', () => {
      const original = createSampleFilters('MyGame');
      const { filters, summary } = rebaseSavedLocalFilters(original, 'MyGame', 'MyGame_v2');

      expect(filters.outputModeOverrides).toEqual({
        'MyGame_v2/Assets/ThirdParty': 'structure-only',
        'MyGame_v2/Assets/ThirdParty/Keep': 'full',
      });
      expect(filters.csharpCompressionOverrides).toEqual({
        'MyGame_v2/Assets/Scripts/Core': 'clean',
        'MyGame_v2/Assets/Scripts/Legacy': 'skeleton',
      });
      expect(filters.customPatterns).toEqual([
        { id: 'p1', pattern: 'MyGame_v2/Assets/Temp', isActive: true, matchType: 'exact' },
        { id: 'p2', pattern: '*.spec.ts', isActive: true, matchType: 'glob' },
        { id: 'p3', pattern: 'MyGame_v2/Packages/Cache', isActive: false, matchType: 'glob' },
      ]);
      expect(summary).toEqual({
        oldRootName: 'MyGame',
        newRootName: 'MyGame_v2',
        rebasedOutputOverrides: 2,
        rebasedCSharpOverrides: 2,
        rebasedExactPatterns: 1,
        rebasedGlobPatterns: 1,
      });

      // Must not mutate original object
      expect(original.outputModeOverrides?.['MyGame/Assets/ThirdParty']).toBe('structure-only');
    });

    it('preserves identity counts as zero when root name does not change', () => {
      const original = createSampleFilters('SameRoot');
      const { summary } = rebaseSavedLocalFilters(original, 'SameRoot', 'SameRoot');
      expect(summary.rebasedOutputOverrides).toBe(0);
      expect(summary.rebasedCSharpOverrides).toBe(0);
      expect(summary.rebasedExactPatterns).toBe(0);
      expect(summary.rebasedGlobPatterns).toBe(0);
    });
  });

  describe('analyzeMigrationCompatibility', () => {
    it('computes matched, orphaned, and compatibility ratio accurately', () => {
      const rebased = rebaseSavedLocalFilters(
        createSampleFilters('Old'),
        'Old',
        'New',
      ).filters;

      const existingPaths = new Set([
        'New/Assets/ThirdParty',
        'New/Assets/Scripts/Core',
        'New/Assets/Temp',
      ]);

      const report = analyzeMigrationCompatibility(rebased, existingPaths, 'Old', 'New');
      expect(report.matchedPaths).toEqual([
        'New/Assets/Scripts/Core',
        'New/Assets/Temp',
        'New/Assets/ThirdParty',
      ]);
      expect(report.orphanedPaths).toEqual([
        'New/Assets/Scripts/Legacy',
        'New/Assets/ThirdParty/Keep',
      ]);
      expect(report.compatibilityRatio).toBeCloseTo(3 / 5);
    });

    it('returns ratio 1.0 when there are no path-bound rules', () => {
      const emptyFilters: SavedLocalFilters = {
        ...createSampleFilters('Old'),
        outputModeOverrides: {},
        csharpCompressionOverrides: {},
        customPatterns: [],
      };
      const report = analyzeMigrationCompatibility(emptyFilters, new Set(), 'Old', 'New');
      expect(report.compatibilityRatio).toBe(1);
      expect(report.matchedPaths).toEqual([]);
      expect(report.orphanedPaths).toEqual([]);
    });
  });

  describe('canonicalization and portable rule bundles', () => {
    it('canonicalizes paths to root-agnostic form and preserves root-anchored globs', () => {
      const canonical = canonicalizeSavedLocalFilters(createSampleFilters('RepoA'), 'RepoA');
      expect(canonical.outputModeOverrides).toEqual({
        'Assets/ThirdParty': 'structure-only',
        'Assets/ThirdParty/Keep': 'full',
      });
      expect(canonical.csharpCompressionOverrides).toEqual({
        'Assets/Scripts/Core': 'clean',
        'Assets/Scripts/Legacy': 'skeleton',
      });
      expect(canonical.customPatterns[0].pattern).toBe('Assets/Temp');
      expect(canonical.customPatterns[1].pattern).toBe('*.spec.ts');
      expect(canonical.customPatterns[2].pattern).toBe('/Packages/Cache');
    });

    it('exports selective category bundle, validates JSON, and merges into target profile', () => {
      const bundle = exportRulesToBundle(
        {
          settings: createSampleSettings(),
          localFilters: createSampleFilters('Alpha'),
          rootName: 'Alpha',
          profileName: 'Alpha Profile',
        },
        ['csharpCompression'],
      );

      const json = JSON.stringify(bundle);
      const parsed = parseAndValidateRulesBundle(json);
      expect(parsed.format).toBe('make1txt-rules-v1');
      expect(parsed.categories).toEqual(['csharpCompression']);
      expect(parsed.settings).toBeUndefined();
      expect(parsed.localFilters.csharpCompressionOverrides).toEqual({
        'Assets/Scripts/Core': 'clean',
        'Assets/Scripts/Legacy': 'skeleton',
      });

      const targetFilters = createSampleFilters('Beta');
      targetFilters.hiddenExtensions = ['.bak'];
      targetFilters.csharpCompressionOverrides = {
        'Beta/Assets/Scripts/UI': 'contract',
        'Beta/Assets/Scripts/Core': 'none',
      };

      const applied = applyRulesBundleToFilters(
        { settings: DEFAULT_GLOBAL_SETTINGS, localFilters: targetFilters },
        parsed,
        'Beta',
        'merge',
      );

      // Merged C# overrides re-anchored to Beta; incoming wins conflict
      expect(applied.localFilters.csharpCompressionOverrides).toEqual({
        'Beta/Assets/Scripts/UI': 'contract',
        'Beta/Assets/Scripts/Core': 'clean',
        'Beta/Assets/Scripts/Legacy': 'skeleton',
      });
      // Untouched categories remain intact
      expect(applied.localFilters.hiddenExtensions).toEqual(['.bak']);
      expect(applied.settings.maxFileSizeKb).toBe(DEFAULT_GLOBAL_SETTINGS.maxFileSizeKb);
    });

    it('replaces selected categories cleanly with Replace strategy', () => {
      const bundle = exportRulesToBundle(
        {
          settings: createSampleSettings(),
          localFilters: createSampleFilters('Alpha'),
          rootName: 'Alpha',
        },
        ['extensions', 'outputModeOverrides'],
      );

      const targetFilters = createSampleFilters('Beta');
      targetFilters.hiddenExtensions = ['.bak'];
      targetFilters.outputModeOverrides = { 'Beta/Old': 'structure-only' };

      const applied = applyRulesBundleToFilters(
        { settings: DEFAULT_GLOBAL_SETTINGS, localFilters: targetFilters },
        bundle,
        'Beta',
        'replace',
      );

      expect(applied.localFilters.hiddenExtensions).toEqual(['.log', '.tmp']);
      expect(applied.localFilters.outputModeOverrides).toEqual({
        'Beta/Assets/ThirdParty': 'structure-only',
        'Beta/Assets/ThirdParty/Keep': 'full',
      });
    });

    it('rejects malformed or wrong-format rules bundles', () => {
      expect(() => parseAndValidateRulesBundle('not-json')).toThrow();
      expect(() => parseAndValidateRulesBundle(JSON.stringify({ format: 'wrong' }))).toThrow();
      expect(() =>
        parseAndValidateRulesBundle(
          JSON.stringify({ format: 'make1txt-rules-v1', categories: [], localFilters: {} }),
        ),
      ).toThrow();
      expect(() =>
        parseAndValidateRulesBundle(
          JSON.stringify({
            format: 'make1txt-rules-v1',
            categories: ['bogus'],
            localFilters: {},
          }),
        ),
      ).toThrow();
    });
  });

  describe('profile export/import JSON', () => {
    it('exports canonicalized profiles and parses them back with directoryName hint', () => {
      const profile: Profile = {
        id: 'id-1',
        name: 'Unity Combat',
        lastUsed: 1700000000000,
        directoryName: 'CombatRepo',
        settings: createSampleSettings(),
        localFilters: createSampleFilters('CombatRepo'),
      };

      const json = exportProfilesToJsonString([profile]);
      const imported = parseImportedProfilesJson(json);

      expect(imported).toHaveLength(1);
      expect(imported[0].name).toBe('Unity Combat');
      expect(imported[0].directoryName).toBe('CombatRepo');
      expect(imported[0].settings.maxFileSizeKb).toBe(2048);
      expect(imported[0].localFilters.outputModeOverrides).toEqual({
        'Assets/ThirdParty': 'structure-only',
        'Assets/ThirdParty/Keep': 'full',
      });
    });

    it('rejects invalid profile exports', () => {
      expect(() => parseImportedProfilesJson('{bad')).toThrow();
      expect(() => parseImportedProfilesJson(JSON.stringify({ format: 'v0' }))).toThrow();
      expect(() =>
        parseImportedProfilesJson(
          JSON.stringify({ format: 'make1txt-profiles-v1', profiles: [] }),
        ),
      ).toThrow();
    });
  });
});
