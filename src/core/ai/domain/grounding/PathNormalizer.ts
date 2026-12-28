import type {
  NormalizationStep,
  NormalizedAiPath,
} from '../models/grounding.types';

export interface SplitTerminalResult {
  stemLower: string;
  extLower: string;
}

/**
 * Splits a terminal filename/folder name into lowercase `(stem, ext)`.
 * Dotfiles (e.g. `.gitignore`, `.agents`) keep the entire name as stem with `ext = ""`.
 */
export function splitTerminalStemAndExt(basename: string): SplitTerminalResult {
  const lower = basename.toLowerCase();
  const lastDot = lower.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === lower.length - 1) {
    return { stemLower: lower, extLower: '' };
  }
  return {
    stemLower: lower.slice(0, lastDot),
    extLower: lower.slice(lastDot),
  };
}

export interface NormalizeRawAiPathOptions {
  /** Workspace root folder name (e.g. "Rivne"). */
  rootName: string;
  /**
   * Optional predicate returning true if a candidate path exists verbatim in the workspace
   * BEFORE stripping `rootName/`. Prevents mis-stripping a genuine nested `Rivne/Rivne/...` dir.
   */
  hasExactCanonicalPath?: (candidatePath: string) => boolean;
}

function stripOuterQuotes(value: string): string {
  let s = value.trim();
  while (s.length >= 2) {
    const first = s[0];
    const last = s[s.length - 1];
    if (
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === '`' && last === '`')
    ) {
      s = s.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return s;
}

/**
 * Stage 1 Syntactic Normalizer & Wildcard Hygiene (SPEC-04 §4).
 * Pure string/array transformations with zero dynamic RegExp construction on AI paths.
 */
export function normalizeRawAiPath(
  rawPath: string,
  options: NormalizeRawAiPathOptions,
): NormalizedAiPath {
  const steps: NormalizationStep[] = [];
  let working = rawPath;

  // 1. Trim, unquote, and strip accidental trailing commas/semicolons
  const unquoted = stripOuterQuotes(working).replace(/[,;]+$/, '').trim();
  if (unquoted !== working) {
    working = unquoted;
    steps.push('trimmed_and_unquoted');
  }

  // 2. Convert Windows backslashes `\` -> POSIX `/`
  if (working.includes('\\')) {
    working = working.replace(/\\/g, '/');
    steps.push('converted_backslashes');
  }

  // 3. Collapse consecutive slashes `//` -> `/`
  if (working.includes('//')) {
    working = working.replace(/\/{2,}/g, '/');
    steps.push('collapsed_slashes');
  }

  // 4. Strip leading `./` and `/`
  const beforeLeading = working;
  while (working.startsWith('./') || working.startsWith('/')) {
    if (working.startsWith('./')) {
      working = working.slice(2);
    } else if (working.startsWith('/')) {
      working = working.slice(1);
    }
  }
  if (working !== beforeLeading) {
    steps.push('stripped_leading_dot_or_slash');
  }

  let explicitDirHint = false;
  let containsUnsupportedGlob = false;

  // 5. Wildcard suffix & glob detection
  if (working.endsWith('/**') || working.endsWith('/*')) {
    while (working.endsWith('/**') || working.endsWith('/*')) {
      working = working.endsWith('/**')
        ? working.slice(0, -3)
        : working.slice(0, -2);
    }
    explicitDirHint = true;
    steps.push('stripped_wildcard_suffix');
  }

  // Detect extension-filtered or embedded globs (e.g. `Assets/Tests/**/*.cs`, `**/*.asset`, `Foo?.cs`)
  if (working.includes('*') || working.includes('?')) {
    containsUnsupportedGlob = true;
    const rawSegs = working.split('/').filter((s) => s.length > 0);
    const cleanPrefixSegs: string[] = [];
    for (const seg of rawSegs) {
      if (seg.includes('*') || seg.includes('?')) {
        break;
      }
      cleanPrefixSegs.push(seg);
    }
    working = cleanPrefixSegs.join('/');
    if (working.length > 0) {
      explicitDirHint = true;
    }
    if (!steps.includes('stripped_wildcard_suffix')) {
      steps.push('stripped_wildcard_suffix');
    }
  }

  // 6. Strip trailing slash while recording explicit directory hint
  if (working.endsWith('/')) {
    working = working.replace(/\/+$/, '');
    explicitDirHint = true;
    steps.push('stripped_trailing_slash');
  }

  // 7. Strip redundant workspace root prefix (with nested same-name folder guard, G1)
  const cleanRoot = options.rootName
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .trim();

  if (cleanRoot.length > 0) {
    const prefix = `${cleanRoot}/`;
    const startsWithRoot =
      working.length > prefix.length &&
      working.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase();

    if (startsWithRoot) {
      const existsUnstripped = options.hasExactCanonicalPath?.(working) ?? false;
      if (!existsUnstripped) {
        working = working.slice(prefix.length);
        steps.push('stripped_root_prefix');
      }
    }
  }

  // Reject bare `.` or empty paths cleanly
  if (working === '.') {
    working = '';
  }

  const lowerPath = working.toLowerCase();
  const segments = lowerPath.length > 0 ? lowerPath.split('/') : [];
  const parentSegments = segments.length > 1 ? segments.slice(0, -1) : [];
  const basenameLower = segments.length > 0 ? segments[segments.length - 1] : '';
  const { stemLower, extLower } = splitTerminalStemAndExt(basenameLower);

  return {
    raw: rawPath,
    normalized: working,
    lowerPath,
    segments,
    parentSegments,
    basenameLower,
    stemLower,
    extLower,
    explicitDirHint,
    containsUnsupportedGlob,
    steps,
  };
}