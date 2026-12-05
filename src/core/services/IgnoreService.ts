import type {
  CompiledGitignoreRule,
  CustomPattern,
  FileNode,
  GitignoreMatchResult,
  GitignoreScopeMap,
} from '../types/file.types';

export type {
  CompiledGitignoreRule,
  GitignoreMatchResult,
  GitignoreScopeMap,
};

export interface ScopeEntry {
  scopeDir: string;
  rules: CompiledGitignoreRule[];
}

export interface CompiledCustomMatcher {
  id: string;
  rawPattern: string;
  matchType: 'glob' | 'exact';
  regex?: RegExp;
  exactPath?: string;
}

export const DEFAULT_IGNORED_DIRECTORIES = [
  // Version control
  '.git', '.svn', '.hg', '.bzr',

  // Node.js / JS / Frontend
  'node_modules', 'bower_components', 'jspm_packages',
  '.npm', '.yarn', '.pnpm-store',

  // Python
  'venv', '.venv', 'env', '.env', '__pycache__', '.pytest_cache',
  '.tox', 'eggs', 'wheels', '.mypy_cache', '.ruff_cache',

  // Java / JVM / Android
  'target', '.gradle', '.m2', 'captures',

  // C# / .NET
  'bin', 'obj', 'TestResults', 'packages', '.nuget',

  // C / C++ / Rust / Go
  'Debug', 'Release', 'x64', 'x86', 'pkg',

  // Ruby / PHP
  'vendor', 'bundle',

  // Mobile (iOS / Android)
  'Pods', 'DerivedData', '.symlinks',

  // Build / Output
  'dist', 'build', 'out', 'output', 'dist-ssr',

  // Frameworks & Cache
  '.next', '.nuxt', '.svelte-kit', '.cache', '.parcel-cache',
  '.vuepress', '.serverless', '.meteor', '.expo',

  // Testing / Coverage
  'coverage', '.nyc_output', 'htmlcov',

  // IDE
  '.idea', '.vscode', '.vs', '.fleet',

  // System / Temp
  'tmp', 'temp', 'logs', 'pids',
];

export const DEFAULT_IGNORED_EXTENSIONS = [
  // Images & Design
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp', '.bmp', '.tiff',
  '.raw', '.heic', '.psd', '.ai', '.xd', '.sketch', '.fig', '.fbx', '.blend', '.stl',

  // Video
  '.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm', '.flv', '.m4v', '.3gp',

  // Audio
  '.mp3', '.wav', '.ogg', '.flac', '.aac', '.wma', '.m4a', '.mid', '.midi',

  // Archives
  '.zip', '.tar', '.gz', '.rar', '.7z', '.bz2', '.xz', '.tgz', '.iso', '.cab', '.dmg',

  // Binaries & Executables
  '.exe', '.dll', '.so', '.dylib', '.bin', '.obj', '.o', '.a', '.lib',
  '.pyc', '.pyd', '.class', '.jar', '.war', '.ear',
  '.apk', '.aab', '.ipa', '.app',
  '.sys', '.ko', '.el', '.nupkg', '.msi',

  // Documents / Office
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.rtf', '.odt', '.ods', '.odp', '.pages', '.numbers', '.key',

  // Databases
  '.sqlite', '.sqlite3', '.db', '.mdb', '.accdb', '.mdf', '.ldf', '.bson',

  // Fonts
  '.ttf', '.otf', '.woff', '.woff2', '.eot',

  // Logs, Cache, Maps, Temp
  '.log', '.lock', '.map', '.pdb', '.ilk', '.suo', '.user',
  '.cache', '.tmp', '.temp', '.bak', '.swp', '.pid', '.seed', '.meta',

  // VM / Containers
  '.vmdk', '.vdi', '.vbox', '.ova',

  // Keys & Certs
  '.keystore', '.jks', '.pfx', '.p12', '.der', '.cer', '.crt',
];

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

function countPrecedingBackslashes(str: string, beforeIndex: number): number {
  let count = 0;
  let k = beforeIndex - 1;
  while (k >= 0 && str[k] === '\\') {
    count++;
    k--;
  }
  return count;
}

function hasUnescapedSlash(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    if (str[i] === '/' && countPrecedingBackslashes(str, i) % 2 === 0) {
      return true;
    }
  }
  return false;
}

function parseBracketExpression(
  pat: string,
  startIdx: number,
): { regex: string; nextIndex: number } | null {
  const n = pat.length;
  let j = startIdx + 1;
  if (j >= n) return null;

  let isNeg = false;
  if (pat[j] === '!' || pat[j] === '^') {
    isNeg = true;
    j++;
  }

  // POSIX fnmatch: ']' immediately after '[' or '[!' is treated as literal ']'
  if (j < n && pat[j] === ']') {
    j++;
  }

  while (j < n && pat[j] !== ']') {
    if (pat[j] === '\\' && j + 1 < n) {
      j += 2;
    } else {
      j++;
    }
  }

  if (j >= n || pat[j] !== ']') {
    return null;
  }

  let inner = pat.slice(startIdx + 1, j);
  if (isNeg) {
    inner = inner.slice(1);
    if (inner.startsWith(']')) {
      inner = '\\]' + inner.slice(1);
    }
    return { regex: `(?!/)[${'^'}${inner}]`, nextIndex: j + 1 };
  }

  if (inner.startsWith(']')) {
    inner = '\\]' + inner.slice(1);
  }
  return { regex: `(?!/)[${inner}]`, nextIndex: j + 1 };
}

function compileGitignoreGlobBody(pat: string): string | null {
  let regexBody = '';
  let i = 0;
  const n = pat.length;

  while (i < n) {
    const ch = pat[i];

    if (ch === '\\') {
      if (i + 1 < n) {
        regexBody += escapeRegexChar(pat[i + 1]);
        i += 2;
        continue;
      }
      // Dangling unescaped backslash matches nothing per fnmatch(3)
      return null;
    }

    if (ch === '*') {
      const atSegmentStart =
        i === 0 || (pat[i - 1] === '/' && countPrecedingBackslashes(pat, i - 1) % 2 === 0);

      if (atSegmentStart && pat[i + 1] === '*') {
        // Case A: "**/" at start or after "/"
        if (i + 2 < n && pat[i + 2] === '/') {
          let nextIdx = i + 3;
          while (
            nextIdx + 2 < n &&
            pat[nextIdx] === '*' &&
            pat[nextIdx + 1] === '*' &&
            pat[nextIdx + 2] === '/'
          ) {
            nextIdx += 3;
          }
          regexBody += '(?:.+/)?';
          i = nextIdx;
          continue;
        }
        // Case B: "/**" at end or standalone "**"
        if (i + 2 === n) {
          regexBody += '.+';
          i += 2;
          continue;
        }
      }

      // Case C: Non-boundary "**" or "*" -> collapse run of '*' to single [^/]*
      while (i < n && pat[i] === '*') {
        i++;
      }
      regexBody += '[^/]*';
      continue;
    }

    if (ch === '?') {
      regexBody += '[^/]';
      i++;
      continue;
    }

    if (ch === '[') {
      const parsed = parseBracketExpression(pat, i);
      if (parsed) {
        regexBody += parsed.regex;
        i = parsed.nextIndex;
        continue;
      }
      regexBody += '\\[';
      i++;
      continue;
    }

    regexBody += escapeRegexChar(ch);
    i++;
  }

  return regexBody;
}

/**
 * Parses a single .gitignore line per gitignore(5) semantics.
 * Returns null for blank lines, comments, bare '!', or malformed rules.
 */
export function parseGitignoreLine(
  rawLine: string,
  lineNumber: number,
  scopeDir = '',
  sourceFile = '.gitignore',
): CompiledGitignoreRule | null {
  // Stage 1: Empty lines and column-0 '#' comments (before stripping leading spaces)
  if (rawLine.length === 0 || rawLine[0] === '#') {
    return null;
  }

  // Stage 2: Strip unescaped trailing ASCII spaces (' ') using backslash parity
  let end = rawLine.length;
  while (end > 0 && rawLine[end - 1] === ' ') {
    if (countPrecedingBackslashes(rawLine, end - 1) % 2 === 1) {
      break;
    }
    end--;
  }
  const trimmedLine = rawLine.slice(0, end);
  if (trimmedLine.length === 0) {
    return null;
  }

  // Stage 3: Negation prefix '!'
  let isNegated = false;
  let pat = trimmedLine;
  if (pat[0] === '!') {
    isNegated = true;
    pat = pat.slice(1);
  }
  if (pat.length === 0) {
    return null;
  }

  // Stage 4: Directory-only trailing '/'
  let isDirOnly = false;
  if (pat.endsWith('/') && countPrecedingBackslashes(pat, pat.length - 1) % 2 === 0) {
    isDirOnly = true;
    pat = pat.slice(0, -1);
  }
  if (pat.length === 0) {
    return null;
  }

  // Stage 5: Root/scope anchoring
  let isAnchored = false;
  if (pat[0] === '/') {
    isAnchored = true;
    pat = pat.slice(1);
  } else if (hasUnescapedSlash(pat)) {
    isAnchored = true;
  }
  if (pat.length === 0) {
    return null;
  }

  // Stage 6: Compile glob pattern to ^...$ RegExp
  const body = compileGitignoreGlobBody(pat);
  if (body === null) {
    return null;
  }

  try {
    const matcher = new RegExp(`^${body}$`);
    return {
      rawLine,
      rawPattern: trimmedLine,
      sourceFile,
      lineNumber,
      scopeDir,
      isNegated,
      isDirOnly,
      isAnchored,
      matcher,
    };
  } catch {
    return null;
  }
}

/**
 * Parses an entire .gitignore file content scoped to `scopeDir`.
 */
export function parseGitignoreContent(
  gitignoreContent: string,
  scopeDir = '',
  sourceFile = '.gitignore',
): CompiledGitignoreRule[] {
  if (!gitignoreContent) return [];
  const normalized =
    gitignoreContent.charCodeAt(0) === 0xfeff ? gitignoreContent.slice(1) : gitignoreContent;
  const rawLines = normalized.split(/\r\n|\n|\r/);
  const rules: CompiledGitignoreRule[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const compiled = parseGitignoreLine(rawLines[i], i + 1, scopeDir, sourceFile);
    if (compiled) {
      rules.push(compiled);
    }
  }

  return rules;
}

/**
 * Evaluates a candidate path against an ordered ancestor stack of .gitignore scopes.
 * Assumes proper ancestor directories have already been checked top-down.
 */
export function evaluateGitignoreOnStack(
  activeScopes: readonly ScopeEntry[],
  projectRelPath: string,
  isDirectory: boolean,
): GitignoreMatchResult {
  if (!projectRelPath || activeScopes.length === 0) {
    return { ignored: false };
  }

  const lastSlash = projectRelPath.lastIndexOf('/');
  const basename = lastSlash === -1 ? projectRelPath : projectRelPath.slice(lastSlash + 1);

  for (let s = activeScopes.length - 1; s >= 0; s--) {
    const { scopeDir, rules } = activeScopes[s];
    if (rules.length === 0) continue;

    const relToScope =
      scopeDir === '' ? projectRelPath : projectRelPath.slice(scopeDir.length + 1);

    for (let r = rules.length - 1; r >= 0; r--) {
      const rule = rules[r];
      if (rule.isDirOnly && !isDirectory) continue;

      const target = rule.isAnchored ? relToScope : basename;
      if (rule.matcher.test(target)) {
        return {
          ignored: !rule.isNegated,
          matchedRule: rule,
        };
      }
    }
  }

  return { ignored: false };
}

/**
 * Order-independent evaluator checking proper ancestor directories top-down first
 * (preserving gitignore(5) excluded-parent-directory invariant).
 */
export function evaluateGitignoreFullPath(
  scopes: GitignoreScopeMap,
  projectRelPath: string,
  isDirectory: boolean,
): GitignoreMatchResult {
  if (!projectRelPath) {
    return { ignored: false };
  }

  const segments = projectRelPath.split('/');
  const stack: ScopeEntry[] = [];

  if (scopes[''] && scopes[''].length > 0) {
    stack.push({ scopeDir: '', rules: scopes[''] });
  }

  let accPath = '';
  for (let i = 0; i < segments.length - 1; i++) {
    accPath = accPath ? `${accPath}/${segments[i]}` : segments[i];
    const ancestorResult = evaluateGitignoreOnStack(stack, accPath, true);
    if (ancestorResult.ignored) {
      return ancestorResult;
    }
    const dirRules = scopes[accPath];
    if (dirRules && dirRules.length > 0) {
      stack.push({ scopeDir: accPath, rules: dirRules });
    }
  }

  return evaluateGitignoreOnStack(stack, projectRelPath, isDirectory);
}

/**
 * Projects any FileNode relativePath into canonical workspace-relative POSIX coordinates
 * (empty string for workspace root depth === 0), unifying browser-fs and ide-sync modes.
 */
export function getProjectRelativePath(
  node: Pick<FileNode, 'relativePath' | 'depth'>,
  rootPrefix: string | null,
  sourceMode: 'browser-fs' | 'ide-sync' = 'browser-fs',
): string {
  if (node.depth === 0) return '';
  if (sourceMode === 'ide-sync' || !rootPrefix) return node.relativePath;
  const prefix = `${rootPrefix}/`;
  return node.relativePath.startsWith(prefix)
    ? node.relativePath.slice(prefix.length)
    : node.relativePath;
}

/**
 * Legacy helper retained for backward compatibility with external callers.
 */
export function createIgnoreRegexes(gitignoreContent: string): RegExp[] {
  return parseGitignoreContent(gitignoreContent)
    .filter((r) => !r.isNegated)
    .map((r) => r.matcher);
}

/**
 * Compiles a user custom exclusion glob pattern into a RegExp.
 */
export function compileGlobToRegex(pattern: string): RegExp {
  let cleaned = pattern.replace(/(?<!\\)\s+$/, '').trimStart();

  if (cleaned.startsWith('\\#') || cleaned.startsWith('\\!')) {
    cleaned = cleaned.slice(1);
  }

  if (cleaned.endsWith('/') && !cleaned.endsWith('\\/')) {
    cleaned = cleaned.slice(0, -1);
  }

  let isRootAnchored = false;
  if (cleaned.startsWith('/')) {
    isRootAnchored = true;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith('**/')) {
    cleaned = cleaned.slice(3);
  } else if (cleaned.includes('/')) {
    isRootAnchored = true;
  }

  const body = compileGitignoreGlobBody(cleaned);
  if (body === null) {
    throw new Error(`Invalid glob pattern: ${pattern}`);
  }

  const prefix = isRootAnchored ? '^(?:[^/]+/)?' : '(?:^|/)';
  return new RegExp(`${prefix}${body}(?:/|$)`);
}

export function isValidGlobOrRegex(pattern: string): boolean {
  if (!pattern.trim()) return false;
  try {
    compileGlobToRegex(pattern);
    return true;
  } catch {
    return false;
  }
}

export function compileCustomPatternMatcher(
  customPattern: CustomPattern,
  rootPrefix: string | null,
): CompiledCustomMatcher {
  if (customPattern.matchType === 'exact') {
    return {
      id: customPattern.id,
      rawPattern: customPattern.pattern,
      matchType: 'exact',
      exactPath: customPattern.pattern,
    };
  }

  // Strip workspace root prefix if pattern was saved as exact path in an older profile
  const normalizedPat =
    rootPrefix && customPattern.pattern.startsWith(`${rootPrefix}/`)
      ? `/${customPattern.pattern.slice(rootPrefix.length + 1)}`
      : customPattern.pattern;

  let cleaned = normalizedPat.replace(/(?<!\\)\s+$/, '').trimStart();
  if (cleaned.startsWith('\\#') || cleaned.startsWith('\\!')) {
    cleaned = cleaned.slice(1);
  }
  if (cleaned.endsWith('/') && countPrecedingBackslashes(cleaned, cleaned.length - 1) % 2 === 0) {
    cleaned = cleaned.slice(0, -1);
  }

  let isAnchored = false;
  if (cleaned.startsWith('/')) {
    isAnchored = true;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith('**/')) {
    cleaned = cleaned.slice(3);
  } else if (hasUnescapedSlash(cleaned)) {
    isAnchored = true;
  }

  const body = compileGitignoreGlobBody(cleaned) ?? escapeRegexChar(cleaned);
  const prefix = isAnchored ? '^' : '(?:^|/)';

  return {
    id: customPattern.id,
    rawPattern: customPattern.pattern,
    matchType: 'glob',
    regex: new RegExp(`${prefix}${body}(?:/|$)`),
  };
}

export function matchCustomPatterns(
  matchers: readonly CompiledCustomMatcher[],
  nodeRelativePath: string,
  projectRelPath: string,
): CompiledCustomMatcher | null {
  for (const m of matchers) {
    if (m.matchType === 'exact' && m.exactPath !== undefined) {
      if (
        nodeRelativePath === m.exactPath ||
        nodeRelativePath.startsWith(`${m.exactPath}/`) ||
        projectRelPath === m.exactPath ||
        projectRelPath.startsWith(`${m.exactPath}/`)
      ) {
        return m;
      }
    } else if (m.regex && m.regex.test(projectRelPath)) {
      return m;
    }
  }
  return null;
}

export function matchGlobalIgnoredPath(
  projectRelPath: string,
  ignoredDirs: string[] = DEFAULT_IGNORED_DIRECTORIES,
): string | null {
  if (!projectRelPath) return null;
  const parts = projectRelPath.split('/');

  for (const rawRule of ignoredDirs) {
    const rule = rawRule.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!rule) continue;

    if (rule.includes('/')) {
      if (
        projectRelPath === rule ||
        projectRelPath.startsWith(`${rule}/`) ||
        projectRelPath.includes(`/${rule}/`) ||
        projectRelPath.endsWith(`/${rule}`)
      ) {
        return rawRule;
      }
    } else if (parts.includes(rule)) {
      return rawRule;
    }
  }

  return null;
}

export function isPathGloballyIgnored(
  relativePath: string,
  ignoredDirs: string[] = DEFAULT_IGNORED_DIRECTORIES,
): boolean {
  return matchGlobalIgnoredPath(relativePath, ignoredDirs) !== null;
}