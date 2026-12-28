import type {
  CustomPattern,
  GlobalSettings,
  OutputMode,
  Profile,
  SavedLocalFilters,
} from '../types/file.types';
import type { CSharpCompressionLevel } from '../types/csharp-compression.types';
import type { OptimizationRule, RuleCategory } from '../types/optimization.types';
import {
  DEFAULT_AI_DISPOSITION_POLICY,
  type AiDispositionPolicy,
  type AiExcludeDisposition,
  type AiReviewDisposition,
  type AiReviewLeaning,
  type AiVerdictTier,
} from '../ai/domain/models/curation.types';
import type { SavedAiFilterState } from '../ai/domain/models/session.types';
import {
  ALL_RULE_CATEGORIES,
  type MigrationCompatibilityReport,
  type PathRebaseSummary,
  type PortableProfileExport,
  type PortableProfileItem,
  type PortableRulesBundle,
  type RuleCategoryKey,
  type RuleImportStrategy,
} from '../types/profile-migration.types';
import { DEFAULT_GLOBAL_SETTINGS } from '@/store/constants';
import { DEFAULT_CSHARP_COMPRESSION_OPTIONS } from '@/core/constants/csharp-compression.constants';
import { PREDEFINED_OPTIMIZATION_RULES } from '@/core/constants/optimization.constants';

const VALID_RULE_CATEGORIES = new Set<RuleCategoryKey>(ALL_RULE_CATEGORIES);
const VALID_OUTPUT_MODES = new Set<OutputMode>(['full', 'structure-only']);
const VALID_CS_LEVELS = new Set<CSharpCompressionLevel>([
  'none',
  'clean',
  'compact',
  'skeleton',
  'contract',
]);
const VALID_AI_VERDICTS = new Set<AiVerdictTier>(['keep', 'review', 'exclude']);
const VALID_AI_LEANINGS = new Set<AiReviewLeaning>(['likely_keep', 'likely_exclude']);
const VALID_AI_EXCL_DISP = new Set<AiExcludeDisposition>([
  'exclude_from_selection',
  'demote_to_meta_only',
]);
const VALID_AI_REVIEW_DISP = new Set<AiReviewDisposition>([
  'keep_full',
  'demote_to_meta_only',
  'exclude_from_selection',
]);

function normalizePosixSlashes(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/**
 * Safe deep clone for plain JSON-serializable settings/filter objects.
 */
function cloneJson<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Root-Stripping Projection π_R:
 * Converts a workspace-bound relative path into a root-agnostic canonical path.
 */
export function stripRootPrefix(path: string, rootName: string | null): string {
  const normalized = normalizePosixSlashes(path);
  if (!rootName) return normalized;

  const cleanRoot = normalizePosixSlashes(rootName);
  if (!cleanRoot) return normalized;

  if (normalized === cleanRoot) return '';
  if (normalized.startsWith(`${cleanRoot}/`)) {
    return normalized.slice(cleanRoot.length + 1);
  }
  return normalized;
}

/**
 * Root-Anchoring Injection ι_R':
 * Converts a root-agnostic canonical path into a workspace-bound relative path.
 */
export function anchorCanonicalPath(canonicalPath: string, targetRoot: string): string {
  const cleanRoot = normalizePosixSlashes(targetRoot);
  const cleanCanonical = normalizePosixSlashes(canonicalPath);
  if (!cleanCanonical) return cleanRoot;
  if (!cleanRoot) return cleanCanonical;
  return `${cleanRoot}/${cleanCanonical}`;
}

/**
 * Path Rebasing Operator Φ_{oldRoot -> newRoot}(p) = ι_{newRoot}(π_{oldRoot}(p)).
 */
export function rebasePath(path: string, oldRoot: string | null, newRoot: string): string {
  const canonical = stripRootPrefix(path, oldRoot);
  return anchorCanonicalPath(canonical, newRoot);
}

/**
 * Rewrites a glob pattern only if it explicitly starts with the old root prefix.
 * Root-agnostic globs (e.g. `*.spec.ts`, `/tests/`, globstar prefixes) are preserved verbatim.
 */
function transformGlobPatternPrefix(
  pattern: string,
  oldRoot: string | null,
  newRoot: string | null,
): { pattern: string; changed: boolean } {
  if (!oldRoot) {
    return { pattern, changed: false };
  }
  const cleanOld = normalizePosixSlashes(oldRoot);
  if (!cleanOld) {
    return { pattern, changed: false };
  }

  const normalizedPat = pattern.replace(/\\/g, '/');
  if (normalizedPat === cleanOld) {
    if (!newRoot) {
      return { pattern: '/', changed: true };
    }
    const cleanNew = normalizePosixSlashes(newRoot);
    return { pattern: cleanNew, changed: cleanNew !== normalizedPat };
  }

  if (normalizedPat.startsWith(`${cleanOld}/`)) {
    const tail = normalizedPat.slice(cleanOld.length + 1);
    if (!newRoot) {
      // Preserve root-anchoring in IgnoreService when stored canonically
      return { pattern: `/${tail}`, changed: true };
    }
    const cleanNew = normalizePosixSlashes(newRoot);
    const next = `${cleanNew}/${tail}`;
    return { pattern: next, changed: next !== pattern };
  }

  return { pattern, changed: false };
}

function mapRecordKeys<T>(
  record: Readonly<Record<string, T>>,
  transformKey: (key: string) => string,
): { mapped: Record<string, T>; changedCount: number } {
  const mapped: Record<string, T> = {};
  let changedCount = 0;
  for (const [k, v] of Object.entries(record)) {
    const nextKey = transformKey(k);
    if (nextKey !== k) changedCount++;
    mapped[nextKey] = v;
  }
  return { mapped, changedCount };
}

function canonicalizeSavedAiFilterState(
  aiState: SavedAiFilterState,
  rootName: string | null,
): SavedAiFilterState {
  const strip = (k: string) => stripRootPrefix(k, rootName);
  return {
    isActive: aiState.isActive,
    defaultVerdict: aiState.defaultVerdict,
    ruleMap: mapRecordKeys(aiState.ruleMap ?? {}, strip).mapped,
    ruleReasons: mapRecordKeys(aiState.ruleReasons ?? {}, strip).mapped,
    reviewLeanings: mapRecordKeys(aiState.reviewLeanings ?? {}, strip).mapped,
    userOverrides: mapRecordKeys(aiState.userOverrides ?? {}, strip).mapped,
    dispositionPolicy: {
      ...DEFAULT_AI_DISPOSITION_POLICY,
      ...(aiState.dispositionPolicy ?? {}),
    },
    showAiExcludedInTree: aiState.showAiExcludedInTree ?? true,
    ...(aiState.taskSummary ? { taskSummary: aiState.taskSummary } : {}),
    ...(aiState.modelId ? { modelId: aiState.modelId } : {}),
  };
}

function rebaseSavedAiFilterState(
  aiState: SavedAiFilterState,
  oldRoot: string | null,
  newRoot: string,
): { state: SavedAiFilterState; rebasedCount: number } {
  const rebase = (k: string) => rebasePath(k, oldRoot, newRoot);
  const ruleMapRes = mapRecordKeys(aiState.ruleMap ?? {}, rebase);
  const reasonsRes = mapRecordKeys(aiState.ruleReasons ?? {}, rebase);
  const leaningsRes = mapRecordKeys(aiState.reviewLeanings ?? {}, rebase);
  const overridesRes = mapRecordKeys(aiState.userOverrides ?? {}, rebase);

  return {
    state: {
      isActive: aiState.isActive,
      defaultVerdict: aiState.defaultVerdict,
      ruleMap: ruleMapRes.mapped,
      ruleReasons: reasonsRes.mapped,
      reviewLeanings: leaningsRes.mapped,
      userOverrides: overridesRes.mapped,
      dispositionPolicy: {
        ...DEFAULT_AI_DISPOSITION_POLICY,
        ...(aiState.dispositionPolicy ?? {}),
      },
      showAiExcludedInTree: aiState.showAiExcludedInTree ?? true,
      ...(aiState.taskSummary ? { taskSummary: aiState.taskSummary } : {}),
      ...(aiState.modelId ? { modelId: aiState.modelId } : {}),
    },
    rebasedCount: ruleMapRes.changedCount + overridesRes.changedCount,
  };
}

/**
 * Converts a SavedLocalFilters object to root-agnostic canonical form (for export/clipboard/templates).
 */
export function canonicalizeSavedLocalFilters(
  filters: SavedLocalFilters,
  rootName: string | null,
): SavedLocalFilters {
  const cloned = cloneJson(filters);

  const canonicalOutputOverrides: Record<string, OutputMode> = {};
  for (const [key, val] of Object.entries(cloned.outputModeOverrides ?? {})) {
    const canonicalKey = stripRootPrefix(key, rootName);
    canonicalOutputOverrides[canonicalKey] = val;
  }

  const canonicalCsOverrides: Record<string, CSharpCompressionLevel> = {};
  for (const [key, val] of Object.entries(cloned.csharpCompressionOverrides ?? {})) {
    const canonicalKey = stripRootPrefix(key, rootName);
    canonicalCsOverrides[canonicalKey] = val;
  }

  const canonicalPatterns: CustomPattern[] = (cloned.customPatterns ?? []).map((p) => {
    if (p.matchType === 'exact') {
      return {
        ...p,
        pattern: stripRootPrefix(p.pattern, rootName),
      };
    }
    const res = transformGlobPatternPrefix(p.pattern, rootName, null);
    return res.changed ? { ...p, pattern: res.pattern } : p;
  });

  const canonicalAiState = cloned.aiFilterState
    ? canonicalizeSavedAiFilterState(cloned.aiFilterState, rootName)
    : undefined;

  return {
    ...cloned,
    outputModeOverrides: canonicalOutputOverrides,
    csharpCompressionOverrides: canonicalCsOverrides,
    customPatterns: canonicalPatterns,
    ...(canonicalAiState ? { aiFilterState: canonicalAiState } : {}),
  };
}

/**
 * Rebases all path-bound rules in SavedLocalFilters from `oldRoot` to `newRoot`.
 * Non-path rules are deep-cloned verbatim.
 */
export function rebaseSavedLocalFilters(
  filters: SavedLocalFilters,
  oldRoot: string | null,
  newRoot: string,
): { filters: SavedLocalFilters; summary: PathRebaseSummary } {
  const cloned = cloneJson(filters);
  const summary: PathRebaseSummary = {
    oldRootName: oldRoot,
    newRootName: newRoot,
    rebasedOutputOverrides: 0,
    rebasedCSharpOverrides: 0,
    rebasedExactPatterns: 0,
    rebasedGlobPatterns: 0,
  };

  const rebasedOutputOverrides: Record<string, OutputMode> = {};
  for (const [key, val] of Object.entries(cloned.outputModeOverrides ?? {})) {
    const nextKey = rebasePath(key, oldRoot, newRoot);
    if (nextKey !== key) summary.rebasedOutputOverrides++;
    rebasedOutputOverrides[nextKey] = val;
  }

  const rebasedCsOverrides: Record<string, CSharpCompressionLevel> = {};
  for (const [key, val] of Object.entries(cloned.csharpCompressionOverrides ?? {})) {
    const nextKey = rebasePath(key, oldRoot, newRoot);
    if (nextKey !== key) summary.rebasedCSharpOverrides++;
    rebasedCsOverrides[nextKey] = val;
  }

  const rebasedPatterns: CustomPattern[] = (cloned.customPatterns ?? []).map((p) => {
    if (p.matchType === 'exact') {
      const nextPattern = rebasePath(p.pattern, oldRoot, newRoot);
      if (nextPattern !== p.pattern) summary.rebasedExactPatterns++;
      return { ...p, pattern: nextPattern };
    }
    const res = transformGlobPatternPrefix(p.pattern, oldRoot, newRoot);
    if (res.changed) {
      summary.rebasedGlobPatterns++;
      return { ...p, pattern: res.pattern };
    }
    return p;
  });

  let rebasedAiState: SavedAiFilterState | undefined;
  if (cloned.aiFilterState) {
    const aiRes = rebaseSavedAiFilterState(cloned.aiFilterState, oldRoot, newRoot);
    rebasedAiState = aiRes.state;
    if (aiRes.rebasedCount > 0) {
      summary.rebasedAiFilterRules = aiRes.rebasedCount;
    }
  }

  return {
    filters: {
      ...cloned,
      outputModeOverrides: rebasedOutputOverrides,
      csharpCompressionOverrides: rebasedCsOverrides,
      customPatterns: rebasedPatterns,
      ...(rebasedAiState ? { aiFilterState: rebasedAiState } : {}),
    },
    summary,
  };
}

/**
 * Compares rebased path-bound rules against discovered workspace paths
 * to report matched vs orphaned paths without silently deleting user rules.
 */
export function analyzeMigrationCompatibility(
  rebasedFilters: SavedLocalFilters,
  existingPaths: Set<string>,
  oldRoot: string | null,
  newRoot: string,
): MigrationCompatibilityReport {
  const pathBoundKeys = new Set<string>();

  for (const key of Object.keys(rebasedFilters.outputModeOverrides ?? {})) {
    pathBoundKeys.add(key);
  }
  for (const key of Object.keys(rebasedFilters.csharpCompressionOverrides ?? {})) {
    pathBoundKeys.add(key);
  }
  for (const pat of rebasedFilters.customPatterns ?? []) {
    if (pat.matchType === 'exact' && pat.pattern) {
      pathBoundKeys.add(pat.pattern);
    }
  }
  if (rebasedFilters.aiFilterState) {
    for (const key of Object.keys(rebasedFilters.aiFilterState.ruleMap ?? {})) {
      pathBoundKeys.add(key);
    }
    for (const key of Object.keys(rebasedFilters.aiFilterState.userOverrides ?? {})) {
      pathBoundKeys.add(key);
    }
  }

  const matchedPaths: string[] = [];
  const orphanedPaths: string[] = [];

  for (const key of pathBoundKeys) {
    if (existingPaths.has(key)) {
      matchedPaths.push(key);
    } else {
      orphanedPaths.push(key);
    }
  }

  matchedPaths.sort((a, b) => a.localeCompare(b));
  orphanedPaths.sort((a, b) => a.localeCompare(b));

  const total = pathBoundKeys.size;
  return {
    oldRootName: oldRoot,
    newRootName: newRoot,
    matchedPaths,
    orphanedPaths,
    compatibilityRatio: total === 0 ? 1 : matchedPaths.length / total,
  };
}

/**
 * Serializes selected rule categories into a root-agnostic, strictly secret-free
 * `make1txt-rules-v1` bundle.
 */
export function exportRulesToBundle(
  source: {
    settings: GlobalSettings;
    localFilters: SavedLocalFilters;
    rootName: string | null;
    profileName?: string;
  },
  categories: RuleCategoryKey[],
): PortableRulesBundle {
  const uniqueCategories = Array.from(new Set(categories)).filter((c) =>
    VALID_RULE_CATEGORIES.has(c),
  );
  const canonical = canonicalizeSavedLocalFilters(source.localFilters, source.rootName);
  const localFilters: Partial<SavedLocalFilters> = {};
  let settings: Partial<GlobalSettings> | undefined;

  for (const category of uniqueCategories) {
    switch (category) {
      case 'globalSettings':
        settings = cloneJson(source.settings);
        break;
      case 'extensions':
        localFilters.hiddenExtensions = [...(canonical.hiddenExtensions ?? [])];
        break;
      case 'customPatterns':
        localFilters.customPatterns = cloneJson(canonical.customPatterns ?? []);
        break;
      case 'outputModeOverrides':
        localFilters.outputModeOverrides = cloneJson(canonical.outputModeOverrides ?? {});
        break;
      case 'optimizationRules':
        localFilters.isOptimizationEnabled = canonical.isOptimizationEnabled ?? false;
        localFilters.optimizationRules = cloneJson(
          canonical.optimizationRules ?? PREDEFINED_OPTIMIZATION_RULES,
        );
        break;
      case 'csharpCompression':
        localFilters.enableCSharpAnalysis = canonical.enableCSharpAnalysis ?? true;
        localFilters.isCSharpCompressionEnabled = canonical.isCSharpCompressionEnabled ?? false;
        localFilters.defaultCSharpCompressionLevel =
          canonical.defaultCSharpCompressionLevel ?? 'compact';
        localFilters.csharpCompressionOverrides = cloneJson(
          canonical.csharpCompressionOverrides ?? {},
        );
        localFilters.csharpCompressionOptions = {
          ...DEFAULT_CSHARP_COMPRESSION_OPTIONS,
          ...(canonical.csharpCompressionOptions ?? {}),
        };
        break;
      case 'viewAndTreeToggles':
        localFilters.showGloballyIgnored = canonical.showGloballyIgnored ?? false;
        localFilters.showLocallyIgnored = canonical.showLocallyIgnored ?? true;
        localFilters.showEmptyFolders = canonical.showEmptyFolders ?? false;
        localFilters.generateTree = canonical.generateTree ?? true;
        localFilters.treeIncludeIgnored = canonical.treeIncludeIgnored ?? false;
        break;
      case 'aiFilterRules':
        if (canonical.aiFilterState) {
          localFilters.aiFilterState = cloneJson(canonical.aiFilterState);
        }
        break;
    }
  }

  return {
    format: 'make1txt-rules-v1',
    exportedAt: Date.now(),
    sourceProfileName: source.profileName,
    sourceRootName: source.rootName ?? undefined,
    categories: uniqueCategories,
    ...(settings ? { settings } : {}),
    localFilters,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeCustomPatterns(raw: unknown): CustomPattern[] {
  if (!Array.isArray(raw)) return [];
  const result: CustomPattern[] = [];
  for (const item of raw) {
    if (!isPlainObject(item) || typeof item.pattern !== 'string') continue;
    result.push({
      id: typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID(),
      pattern: item.pattern,
      isActive: typeof item.isActive === 'boolean' ? item.isActive : true,
      matchType: item.matchType === 'exact' ? 'exact' : 'glob',
    });
  }
  return result;
}

function sanitizeOutputModeOverrides(raw: unknown): Record<string, OutputMode> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, OutputMode> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && VALID_OUTPUT_MODES.has(v as OutputMode)) {
      result[k] = v as OutputMode;
    }
  }
  return result;
}

function sanitizeCSharpOverrides(raw: unknown): Record<string, CSharpCompressionLevel> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, CSharpCompressionLevel> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && VALID_CS_LEVELS.has(v as CSharpCompressionLevel)) {
      result[k] = v as CSharpCompressionLevel;
    }
  }
  return result;
}

function sanitizeAiVerdictMap(raw: unknown): Record<string, AiVerdictTier> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, AiVerdictTier> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && VALID_AI_VERDICTS.has(v as AiVerdictTier)) {
      result[k] = v as AiVerdictTier;
    }
  }
  return result;
}

function sanitizeStringMap(raw: unknown): Record<string, string> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') {
      result[k] = v;
    }
  }
  return result;
}

function sanitizeAiLeaningMap(raw: unknown): Record<string, AiReviewLeaning> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, AiReviewLeaning> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && VALID_AI_LEANINGS.has(v as AiReviewLeaning)) {
      result[k] = v as AiReviewLeaning;
    }
  }
  return result;
}

/**
 * Whitelist sanitizer for portable `SavedAiFilterState`.
 * Structurally strips any unrecognized fields so secrets can never sneak through imports.
 */
function sanitizeSavedAiFilterState(raw: unknown): SavedAiFilterState | undefined {
  if (!isPlainObject(raw)) return undefined;

  const defaultVerdict: 'keep' | 'exclude' =
    raw.defaultVerdict === 'exclude' ? 'exclude' : 'keep';

  const rawPolicy = isPlainObject(raw.dispositionPolicy)
    ? raw.dispositionPolicy
    : {};
  const dispositionPolicy: AiDispositionPolicy = {
    onExclude:
      typeof rawPolicy.onExclude === 'string' &&
      VALID_AI_EXCL_DISP.has(rawPolicy.onExclude as AiExcludeDisposition)
        ? (rawPolicy.onExclude as AiExcludeDisposition)
        : DEFAULT_AI_DISPOSITION_POLICY.onExclude,
    onUnresolvedReview:
      typeof rawPolicy.onUnresolvedReview === 'string' &&
      VALID_AI_REVIEW_DISP.has(
        rawPolicy.onUnresolvedReview as AiReviewDisposition,
      )
        ? (rawPolicy.onUnresolvedReview as AiReviewDisposition)
        : DEFAULT_AI_DISPOSITION_POLICY.onUnresolvedReview,
  };

  return {
    isActive: typeof raw.isActive === 'boolean' ? raw.isActive : true,
    defaultVerdict,
    ruleMap: sanitizeAiVerdictMap(raw.ruleMap),
    ruleReasons: sanitizeStringMap(raw.ruleReasons),
    reviewLeanings: sanitizeAiLeaningMap(raw.reviewLeanings),
    userOverrides: sanitizeAiVerdictMap(raw.userOverrides),
    dispositionPolicy,
    showAiExcludedInTree:
      typeof raw.showAiExcludedInTree === 'boolean'
        ? raw.showAiExcludedInTree
        : true,
    ...(typeof raw.taskSummary === 'string' && raw.taskSummary.trim()
      ? { taskSummary: raw.taskSummary.trim() }
      : {}),
    ...(typeof raw.modelId === 'string' && raw.modelId.trim()
      ? { modelId: raw.modelId.trim() }
      : {}),
  };
}

const VALID_OPT_RULE_CATEGORIES = new Set<RuleCategory>([
  'c-style',
  'script-style',
  'markup-style',
  'whitespace',
  'custom',
]);

function sanitizeOptimizationRules(raw: unknown): OptimizationRule[] {
  if (!Array.isArray(raw)) return cloneJson(PREDEFINED_OPTIMIZATION_RULES);
  const result: OptimizationRule[] = [];
  for (const item of raw) {
    if (
      !isPlainObject(item) ||
      typeof item.pattern !== 'string' ||
      typeof item.replacement !== 'string'
    ) {
      continue;
    }
    const category: RuleCategory =
      typeof item.category === 'string' &&
      VALID_OPT_RULE_CATEGORIES.has(item.category as RuleCategory)
        ? (item.category as RuleCategory)
        : 'custom';
    result.push({
      id: typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID(),
      name: typeof item.name === 'string' ? item.name : item.pattern,
      category,
      pattern: item.pattern,
      flags: typeof item.flags === 'string' ? item.flags : 'g',
      replacement: item.replacement,
      isActive: typeof item.isActive === 'boolean' ? item.isActive : true,
      isPredefined: typeof item.isPredefined === 'boolean' ? item.isPredefined : false,
    });
  }
  return result;
}

/**
 * Strictly parses and validates a JSON string as a `make1txt-rules-v1` bundle.
 */
export function parseAndValidateRulesBundle(jsonText: string): PortableRulesBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON format.');
  }

  if (!isPlainObject(parsed)) {
    throw new Error('Invalid rules bundle: expected a JSON object.');
  }

  if (parsed.format !== 'make1txt-rules-v1') {
    throw new Error('Unsupported rules bundle format. Expected "make1txt-rules-v1".');
  }

  if (!Array.isArray(parsed.categories) || parsed.categories.length === 0) {
    throw new Error('Invalid rules bundle: missing or empty categories list.');
  }

  const categories: RuleCategoryKey[] = [];
  for (const cat of parsed.categories) {
    if (typeof cat !== 'string' || !VALID_RULE_CATEGORIES.has(cat as RuleCategoryKey)) {
      throw new Error(`Invalid rules bundle category: ${String(cat)}`);
    }
    if (!categories.includes(cat as RuleCategoryKey)) {
      categories.push(cat as RuleCategoryKey);
    }
  }

  if (!isPlainObject(parsed.localFilters)) {
    throw new Error('Invalid rules bundle: localFilters must be an object.');
  }

  const rawFilters = parsed.localFilters;
  const localFilters: Partial<SavedLocalFilters> = {};

  if (Array.isArray(rawFilters.hiddenExtensions)) {
    localFilters.hiddenExtensions = rawFilters.hiddenExtensions.filter(
      (e): e is string => typeof e === 'string',
    );
  }
  if (rawFilters.customPatterns !== undefined) {
    localFilters.customPatterns = sanitizeCustomPatterns(rawFilters.customPatterns);
  }
  if (rawFilters.outputModeOverrides !== undefined) {
    localFilters.outputModeOverrides = sanitizeOutputModeOverrides(
      rawFilters.outputModeOverrides,
    );
  }
  if (typeof rawFilters.isOptimizationEnabled === 'boolean') {
    localFilters.isOptimizationEnabled = rawFilters.isOptimizationEnabled;
  }
  if (rawFilters.optimizationRules !== undefined) {
    localFilters.optimizationRules = sanitizeOptimizationRules(rawFilters.optimizationRules);
  }
  if (typeof rawFilters.enableCSharpAnalysis === 'boolean') {
    localFilters.enableCSharpAnalysis = rawFilters.enableCSharpAnalysis;
  }
  if (typeof rawFilters.isCSharpCompressionEnabled === 'boolean') {
    localFilters.isCSharpCompressionEnabled = rawFilters.isCSharpCompressionEnabled;
  }
  if (
    typeof rawFilters.defaultCSharpCompressionLevel === 'string' &&
    VALID_CS_LEVELS.has(rawFilters.defaultCSharpCompressionLevel as CSharpCompressionLevel)
  ) {
    localFilters.defaultCSharpCompressionLevel =
      rawFilters.defaultCSharpCompressionLevel as CSharpCompressionLevel;
  }
  if (rawFilters.csharpCompressionOverrides !== undefined) {
    localFilters.csharpCompressionOverrides = sanitizeCSharpOverrides(
      rawFilters.csharpCompressionOverrides,
    );
  }
  if (isPlainObject(rawFilters.csharpCompressionOptions)) {
    localFilters.csharpCompressionOptions = cloneJson(
      rawFilters.csharpCompressionOptions as Partial<SavedLocalFilters['csharpCompressionOptions']>,
    ) as SavedLocalFilters['csharpCompressionOptions'];
  }
  for (const toggleKey of [
    'showGloballyIgnored',
    'showLocallyIgnored',
    'showEmptyFolders',
    'generateTree',
    'treeIncludeIgnored',
  ] as const) {
    if (typeof rawFilters[toggleKey] === 'boolean') {
      localFilters[toggleKey] = rawFilters[toggleKey] as boolean;
    }
  }
  if (rawFilters.aiFilterState !== undefined) {
    const cleanAi = sanitizeSavedAiFilterState(rawFilters.aiFilterState);
    if (cleanAi) {
      localFilters.aiFilterState = cleanAi;
    }
  }

  let settings: Partial<GlobalSettings> | undefined;
  if (isPlainObject(parsed.settings)) {
    settings = cloneJson(parsed.settings as Partial<GlobalSettings>);
  }

  return {
    format: 'make1txt-rules-v1',
    exportedAt: typeof parsed.exportedAt === 'number' ? parsed.exportedAt : Date.now(),
    sourceProfileName:
      typeof parsed.sourceProfileName === 'string' ? parsed.sourceProfileName : undefined,
    sourceRootName: typeof parsed.sourceRootName === 'string' ? parsed.sourceRootName : undefined,
    categories,
    ...(settings ? { settings } : {}),
    localFilters,
  };
}

function anchorOverrideMap<T>(
  canonicalMap: Record<string, T>,
  targetRootName: string | null,
): Record<string, T> {
  if (!targetRootName) return cloneJson(canonicalMap);
  const result: Record<string, T> = {};
  for (const [k, v] of Object.entries(canonicalMap)) {
    result[anchorCanonicalPath(k, targetRootName)] = v;
  }
  return result;
}

function anchorPatterns(
  patterns: CustomPattern[],
  targetRootName: string | null,
): CustomPattern[] {
  return patterns.map((p) => {
    const freshId = p.id || crypto.randomUUID();
    if (p.matchType === 'exact') {
      return {
        ...p,
        id: freshId,
        pattern: targetRootName ? anchorCanonicalPath(p.pattern, targetRootName) : p.pattern,
      };
    }
    return { ...p, id: freshId };
  });
}

function anchorSavedAiFilterState(
  canonicalAi: SavedAiFilterState,
  targetRootName: string | null,
): SavedAiFilterState {
  return {
    ...canonicalAi,
    ruleMap: anchorOverrideMap(canonicalAi.ruleMap ?? {}, targetRootName),
    ruleReasons: anchorOverrideMap(canonicalAi.ruleReasons ?? {}, targetRootName),
    reviewLeanings: anchorOverrideMap(canonicalAi.reviewLeanings ?? {}, targetRootName),
    userOverrides: anchorOverrideMap(canonicalAi.userOverrides ?? {}, targetRootName),
    dispositionPolicy: {
      ...DEFAULT_AI_DISPOSITION_POLICY,
      ...(canonicalAi.dispositionPolicy ?? {}),
    },
  };
}

/**
 * Applies a root-agnostic `PortableRulesBundle` onto target settings/filters,
 * re-anchoring path-bound rules to `targetRootName` (if provided) with deterministic
 * Merge or Replace semantics.
 */
export function applyRulesBundleToFilters(
  current: {
    settings: GlobalSettings;
    localFilters: SavedLocalFilters;
  },
  bundle: PortableRulesBundle,
  targetRootName: string | null,
  strategy: RuleImportStrategy,
): {
  settings: GlobalSettings;
  localFilters: SavedLocalFilters;
} {
  let nextSettings: GlobalSettings = cloneJson(current.settings);
  const nextFilters: SavedLocalFilters = cloneJson(current.localFilters);

  for (const category of bundle.categories) {
    switch (category) {
      case 'globalSettings': {
        if (!bundle.settings) break;
        const incoming = cloneJson(bundle.settings);
        if (strategy === 'replace') {
          nextSettings = {
            ...DEFAULT_GLOBAL_SETTINGS,
            ...incoming,
            treeSymbols: {
              ...DEFAULT_GLOBAL_SETTINGS.treeSymbols,
              ...(incoming.treeSymbols ?? {}),
            },
            zipExport: {
              ...DEFAULT_GLOBAL_SETTINGS.zipExport,
              ...(incoming.zipExport ?? {}),
            },
          };
        } else {
          nextSettings = {
            ...nextSettings,
            ...incoming,
            treeSymbols: {
              ...nextSettings.treeSymbols,
              ...(incoming.treeSymbols ?? {}),
            },
            zipExport: {
              ...nextSettings.zipExport,
              ...(incoming.zipExport ?? {}),
            },
          };
        }
        break;
      }

      case 'extensions': {
        const incomingExts = bundle.localFilters.hiddenExtensions ?? [];
        if (strategy === 'replace') {
          nextFilters.hiddenExtensions = Array.from(new Set(incomingExts));
        } else {
          nextFilters.hiddenExtensions = Array.from(
            new Set([...(nextFilters.hiddenExtensions ?? []), ...incomingExts]),
          );
        }
        break;
      }

      case 'customPatterns': {
        const incomingPatterns = anchorPatterns(
          bundle.localFilters.customPatterns ?? [],
          targetRootName,
        );
        if (strategy === 'replace') {
          nextFilters.customPatterns = incomingPatterns.map((p) => ({
            ...p,
            id: crypto.randomUUID(),
          }));
        } else {
          const existing = [...(nextFilters.customPatterns ?? [])];
          const indexByKey = new Map<string, number>();
          existing.forEach((p, idx) => {
            indexByKey.set(`${p.matchType ?? 'glob'}::${p.pattern}`, idx);
          });
          for (const incoming of incomingPatterns) {
            const key = `${incoming.matchType ?? 'glob'}::${incoming.pattern}`;
            const existingIdx = indexByKey.get(key);
            if (existingIdx !== undefined) {
              existing[existingIdx] = {
                ...existing[existingIdx],
                isActive: incoming.isActive,
              };
            } else {
              indexByKey.set(key, existing.length);
              existing.push({ ...incoming, id: crypto.randomUUID() });
            }
          }
          nextFilters.customPatterns = existing;
        }
        break;
      }

      case 'outputModeOverrides': {
        const incomingMap = anchorOverrideMap(
          bundle.localFilters.outputModeOverrides ?? {},
          targetRootName,
        );
        if (strategy === 'replace') {
          nextFilters.outputModeOverrides = incomingMap;
        } else {
          nextFilters.outputModeOverrides = {
            ...(nextFilters.outputModeOverrides ?? {}),
            ...incomingMap,
          };
        }
        break;
      }

      case 'optimizationRules': {
        const incomingRules = cloneJson(
          bundle.localFilters.optimizationRules ?? PREDEFINED_OPTIMIZATION_RULES,
        );
        if (strategy === 'replace') {
          nextFilters.isOptimizationEnabled =
            bundle.localFilters.isOptimizationEnabled ?? nextFilters.isOptimizationEnabled;
          nextFilters.optimizationRules = incomingRules;
        } else {
          if (bundle.localFilters.isOptimizationEnabled !== undefined) {
            nextFilters.isOptimizationEnabled =
              nextFilters.isOptimizationEnabled || bundle.localFilters.isOptimizationEnabled;
          }
          const existing = [...(nextFilters.optimizationRules ?? [])];
          const indexById = new Map<string, number>();
          const indexBySig = new Map<string, number>();
          existing.forEach((r, idx) => {
            indexById.set(r.id, idx);
            indexBySig.set(`${r.pattern}::${r.flags}`, idx);
          });
          for (const incoming of incomingRules) {
            const byId = indexById.get(incoming.id);
            const bySig = indexBySig.get(`${incoming.pattern}::${incoming.flags}`);
            const targetIdx = byId ?? bySig;
            if (targetIdx !== undefined) {
              existing[targetIdx] = { ...existing[targetIdx], ...incoming };
            } else {
              indexById.set(incoming.id, existing.length);
              indexBySig.set(`${incoming.pattern}::${incoming.flags}`, existing.length);
              existing.push(incoming);
            }
          }
          nextFilters.optimizationRules = existing;
        }
        break;
      }

      case 'csharpCompression': {
        const incomingOverrides = anchorOverrideMap(
          bundle.localFilters.csharpCompressionOverrides ?? {},
          targetRootName,
        );
        if (bundle.localFilters.enableCSharpAnalysis !== undefined) {
          nextFilters.enableCSharpAnalysis = bundle.localFilters.enableCSharpAnalysis;
        }
        if (bundle.localFilters.isCSharpCompressionEnabled !== undefined) {
          nextFilters.isCSharpCompressionEnabled = bundle.localFilters.isCSharpCompressionEnabled;
        }
        if (bundle.localFilters.defaultCSharpCompressionLevel !== undefined) {
          nextFilters.defaultCSharpCompressionLevel =
            bundle.localFilters.defaultCSharpCompressionLevel;
        }
        if (strategy === 'replace') {
          nextFilters.csharpCompressionOverrides = incomingOverrides;
          nextFilters.csharpCompressionOptions = {
            ...DEFAULT_CSHARP_COMPRESSION_OPTIONS,
            ...(bundle.localFilters.csharpCompressionOptions ?? {}),
          };
        } else {
          nextFilters.csharpCompressionOverrides = {
            ...(nextFilters.csharpCompressionOverrides ?? {}),
            ...incomingOverrides,
          };
          nextFilters.csharpCompressionOptions = {
            ...DEFAULT_CSHARP_COMPRESSION_OPTIONS,
            ...(nextFilters.csharpCompressionOptions ?? {}),
            ...(bundle.localFilters.csharpCompressionOptions ?? {}),
          };
        }
        break;
      }

      case 'viewAndTreeToggles': {
        for (const toggleKey of [
          'showGloballyIgnored',
          'showLocallyIgnored',
          'showEmptyFolders',
          'generateTree',
          'treeIncludeIgnored',
        ] as const) {
          if (bundle.localFilters[toggleKey] !== undefined) {
            nextFilters[toggleKey] = bundle.localFilters[toggleKey] as boolean;
          }
        }
        break;
      }

      case 'aiFilterRules': {
        const incomingRaw = bundle.localFilters.aiFilterState;
        if (!incomingRaw) {
          if (strategy === 'replace') {
            delete nextFilters.aiFilterState;
          }
          break;
        }

        const anchoredIncoming = anchorSavedAiFilterState(
          incomingRaw,
          targetRootName,
        );

        if (strategy === 'replace' || !nextFilters.aiFilterState) {
          nextFilters.aiFilterState = anchoredIncoming;
        } else {
          const existingAi = nextFilters.aiFilterState;
          nextFilters.aiFilterState = {
            ...existingAi,
            isActive: existingAi.isActive || anchoredIncoming.isActive,
            defaultVerdict: anchoredIncoming.defaultVerdict,
            ruleMap: {
              ...existingAi.ruleMap,
              ...anchoredIncoming.ruleMap,
            },
            ruleReasons: {
              ...existingAi.ruleReasons,
              ...anchoredIncoming.ruleReasons,
            },
            reviewLeanings: {
              ...existingAi.reviewLeanings,
              ...anchoredIncoming.reviewLeanings,
            },
            userOverrides: {
              ...existingAi.userOverrides,
              ...anchoredIncoming.userOverrides,
            },
            dispositionPolicy: {
              ...existingAi.dispositionPolicy,
              ...anchoredIncoming.dispositionPolicy,
            },
            showAiExcludedInTree: anchoredIncoming.showAiExcludedInTree,
            ...(anchoredIncoming.taskSummary
              ? { taskSummary: anchoredIncoming.taskSummary }
              : existingAi.taskSummary
                ? { taskSummary: existingAi.taskSummary }
                : {}),
            ...(anchoredIncoming.modelId
              ? { modelId: anchoredIncoming.modelId }
              : existingAi.modelId
                ? { modelId: existingAi.modelId }
                : {}),
          };
        }
        break;
      }
    }
  }

  return {
    settings: nextSettings,
    localFilters: nextFilters,
  };
}

/**
 * Serializes one or more profiles into a portable, strictly secret-free
 * `make1txt-profiles-v1` JSON string. Path-bound rules are canonicalized (root-agnostic).
 */
export function exportProfilesToJsonString(profiles: Profile[]): string {
  const payload: PortableProfileExport = {
    format: 'make1txt-profiles-v1',
    exportedAt: Date.now(),
    profiles: profiles.map((p) => ({
      name: p.name,
      lastUsed: p.lastUsed,
      ...(p.directoryName ? { directoryName: p.directoryName } : {}),
      settings: cloneJson(p.settings),
      localFilters: canonicalizeSavedLocalFilters(p.localFilters, p.directoryName ?? null),
    })),
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Parses and validates a `make1txt-profiles-v1` JSON string.
 */
export function parseImportedProfilesJson(jsonText: string): PortableProfileItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON format.');
  }

  if (!isPlainObject(parsed)) {
    throw new Error('Invalid profiles export: expected a JSON object.');
  }

  if (parsed.format !== 'make1txt-profiles-v1') {
    throw new Error('Unsupported profiles format. Expected "make1txt-profiles-v1".');
  }

  if (!Array.isArray(parsed.profiles) || parsed.profiles.length === 0) {
    throw new Error('Invalid profiles export: no profiles found.');
  }

  const items: PortableProfileItem[] = [];
  for (const raw of parsed.profiles) {
    if (!isPlainObject(raw) || typeof raw.name !== 'string' || !raw.name.trim()) {
      throw new Error('Invalid profile entry: missing profile name.');
    }
    if (!isPlainObject(raw.settings) || !isPlainObject(raw.localFilters)) {
      throw new Error(`Invalid profile entry "${raw.name}": missing settings or localFilters.`);
    }

    const rawSettings = raw.settings as Partial<GlobalSettings>;
    const rawFilters = raw.localFilters as Partial<SavedLocalFilters>;

    const settings: GlobalSettings = {
      ...DEFAULT_GLOBAL_SETTINGS,
      ...cloneJson(rawSettings),
      treeSymbols: {
        ...DEFAULT_GLOBAL_SETTINGS.treeSymbols,
        ...(rawSettings.treeSymbols ?? {}),
      },
      zipExport: {
        ...DEFAULT_GLOBAL_SETTINGS.zipExport,
        ...(rawSettings.zipExport ?? {}),
      },
    };

    const sanitizedAi = sanitizeSavedAiFilterState(rawFilters.aiFilterState);

    const localFilters: SavedLocalFilters = {
      hiddenExtensions: Array.isArray(rawFilters.hiddenExtensions)
        ? rawFilters.hiddenExtensions.filter((e): e is string => typeof e === 'string')
        : [],
      customPatterns: sanitizeCustomPatterns(rawFilters.customPatterns),
      outputModeOverrides: sanitizeOutputModeOverrides(rawFilters.outputModeOverrides),
      showGloballyIgnored: Boolean(rawFilters.showGloballyIgnored),
      showLocallyIgnored:
        typeof rawFilters.showLocallyIgnored === 'boolean' ? rawFilters.showLocallyIgnored : true,
      showEmptyFolders: Boolean(rawFilters.showEmptyFolders),
      generateTree: typeof rawFilters.generateTree === 'boolean' ? rawFilters.generateTree : true,
      treeIncludeIgnored: Boolean(rawFilters.treeIncludeIgnored),
      isOptimizationEnabled: Boolean(rawFilters.isOptimizationEnabled),
      optimizationRules: sanitizeOptimizationRules(rawFilters.optimizationRules),
      enableCSharpAnalysis:
        typeof rawFilters.enableCSharpAnalysis === 'boolean'
          ? rawFilters.enableCSharpAnalysis
          : true,
      isCSharpCompressionEnabled: Boolean(rawFilters.isCSharpCompressionEnabled),
      defaultCSharpCompressionLevel:
        typeof rawFilters.defaultCSharpCompressionLevel === 'string' &&
        VALID_CS_LEVELS.has(rawFilters.defaultCSharpCompressionLevel as CSharpCompressionLevel)
          ? (rawFilters.defaultCSharpCompressionLevel as CSharpCompressionLevel)
          : 'compact',
      csharpCompressionOverrides: sanitizeCSharpOverrides(rawFilters.csharpCompressionOverrides),
      csharpCompressionOptions: {
        ...DEFAULT_CSHARP_COMPRESSION_OPTIONS,
        ...(isPlainObject(rawFilters.csharpCompressionOptions)
          ? cloneJson(rawFilters.csharpCompressionOptions)
          : {}),
      },
      ...(sanitizedAi ? { aiFilterState: sanitizedAi } : {}),
    };

    items.push({
      name: raw.name.trim(),
      lastUsed: typeof raw.lastUsed === 'number' ? raw.lastUsed : Date.now(),
      ...(typeof raw.directoryName === 'string' && raw.directoryName.trim()
        ? { directoryName: raw.directoryName.trim() }
        : {}),
      settings,
      localFilters,
    });
  }

  return items;
}