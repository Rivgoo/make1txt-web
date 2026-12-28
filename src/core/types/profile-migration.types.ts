import type { GlobalSettings, SavedLocalFilters } from './file.types';

export type DirectoryHealthStatus =
  | 'unbound'
  | 'healthy'
  | 'needs-permission'
  | 'missing'
  | 'denied';

export interface ProfileHealthRecord {
  profileId: string;
  status: DirectoryHealthStatus;
  checkedAt: number;
  errorMessage?: string;
}

export interface PathRebaseSummary {
  oldRootName: string | null;
  newRootName: string;
  rebasedOutputOverrides: number;
  rebasedCSharpOverrides: number;
  rebasedExactPatterns: number;
  rebasedGlobPatterns: number;
  rebasedAiFilterRules?: number;
}

export interface MigrationCompatibilityReport {
  oldRootName: string | null;
  newRootName: string;
  matchedPaths: string[];
  orphanedPaths: string[];
  compatibilityRatio: number; // 0..1
}

export type RuleCategoryKey =
  | 'globalSettings'
  | 'extensions'
  | 'customPatterns'
  | 'outputModeOverrides'
  | 'optimizationRules'
  | 'csharpCompression'
  | 'viewAndTreeToggles'
  | 'aiFilterRules';

export const ALL_RULE_CATEGORIES: RuleCategoryKey[] = [
  'globalSettings',
  'extensions',
  'customPatterns',
  'outputModeOverrides',
  'optimizationRules',
  'csharpCompression',
  'viewAndTreeToggles',
  'aiFilterRules',
];

export type RuleImportStrategy = 'replace' | 'merge';

export interface PortableRulesBundle {
  format: 'make1txt-rules-v1';
  exportedAt: number;
  sourceProfileName?: string;
  sourceRootName?: string;
  categories: RuleCategoryKey[];
  /** Present if 'globalSettings' is in categories */
  settings?: Partial<GlobalSettings>;
  /** All path keys inside localFilters are stored in ROOT-AGNOSTIC canonical form */
  localFilters: Partial<SavedLocalFilters>;
}

export interface PortableProfileItem {
  name: string;
  lastUsed: number;
  /** Informational hint only; FileSystemDirectoryHandle cannot be JSON-serialized */
  directoryName?: string;
  settings: GlobalSettings;
  /** All path keys inside localFilters are stored in ROOT-AGNOSTIC canonical form */
  localFilters: SavedLocalFilters;
}

export interface PortableProfileExport {
  format: 'make1txt-profiles-v1';
  exportedAt: number;
  profiles: PortableProfileItem[];
}