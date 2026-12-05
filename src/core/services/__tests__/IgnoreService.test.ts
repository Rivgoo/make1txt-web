import { describe, it, expect } from 'vitest';
import {
  compileCustomPatternMatcher,
  evaluateGitignoreFullPath,
  getProjectRelativePath,
  isPathGloballyIgnored,
  matchCustomPatterns,
  matchGlobalIgnoredPath,
  parseGitignoreContent,
} from '../IgnoreService';

describe('IgnoreService — gitignore(5) & KaraSec~ regression invariants', () => {
  it('honors !KaraSec~/ negation against *~ while keeping backup file exclusion', () => {
    const gitignore = [
      '# Backup tilde files',
      '*~',
      '!KaraSec~/',
    ].join('\n');

    const scopes = { '': parseGitignoreContent(gitignore, '', '.gitignore') };

    expect(evaluateGitignoreFullPath(scopes, 'KaraSec', true).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~', true).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~/App.cs', false).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~/sub/notes.txt~', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'old.cs~', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'Temp~', true).ignored).toBe(true);
  });

  it('supports directory-only !*~/ negation so all tilde directories remain included', () => {
    const gitignore = ['*~', '!*~/'].join('\n');
    const scopes = { '': parseGitignoreContent(gitignore, '', '.gitignore') };

    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~', true).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, 'Samples~', true).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, 'Samples~/Demo.cs', false).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, 'KaraSec~', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'backup.txt~', false).ignored).toBe(true);
  });

  it('distinguishes trailing-slash dir-only patterns from files of the same name', () => {
    const scopes = { '': parseGitignoreContent('build/\n', '', '.gitignore') };

    expect(evaluateGitignoreFullPath(scopes, 'build', true).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'src/build', true).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'build', false).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, 'src/build', false).ignored).toBe(false);
  });

  it('handles UTF-8 BOM, leading spaces, escaped #/!, backslash space parity, and bracket classes', () => {
    const gitignore = [
      '\uFEFF# BOM comment',
      '  leadingSpace.txt',
      '\\#hashfile',
      '\\!bangfile',
      'trailingSpace\\   ',
      '**~',
      'a/**/**/b',
      '[!a]c',
      '[]x]',
    ].join('\n');

    const scopes = { '': parseGitignoreContent(gitignore, '', '.gitignore') };

    expect(evaluateGitignoreFullPath(scopes, 'BOM comment', false).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, '  leadingSpace.txt', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'leadingSpace.txt', false).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, '#hashfile', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, '!bangfile', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'trailingSpace ', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'trailingSpace', false).ignored).toBe(false);
    // Non-boundary '**~' must not cross '/'
    expect(evaluateGitignoreFullPath(scopes, 'foo~', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'dir/foo~', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'a/x/y/b', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'a/b', false).ignored).toBe(true);
    // Bracket expression must never match '/'
    expect(evaluateGitignoreFullPath(scopes, 'bc', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'ac', false).ignored).toBe(false);
    expect(evaluateGitignoreFullPath(scopes, 'dir/c', false).ignored).toBe(false);
    // POSIX literal ']' inside []x]
    expect(evaluateGitignoreFullPath(scopes, ']', false).ignored).toBe(true);
    expect(evaluateGitignoreFullPath(scopes, 'x', false).ignored).toBe(true);
  });

  it('provides exact provenance (sourceFile, lineNumber, rawPattern) on match', () => {
    const gitignore = ['# line 1', '', '*~'].join('\n');
    const scopes = { '': parseGitignoreContent(gitignore, '', '.gitignore') };

    const res = evaluateGitignoreFullPath(scopes, 'KaraSec~', true);
    expect(res.ignored).toBe(true);
    expect(res.matchedRule?.sourceFile).toBe('.gitignore');
    expect(res.matchedRule?.lineNumber).toBe(3);
    expect(res.matchedRule?.rawPattern).toBe('*~');
  });

  it('supports single-segment and multi-segment global ignoredPaths and excludes root', () => {
    expect(isPathGloballyIgnored('', ['build', 'node_modules'])).toBe(false);
    expect(matchGlobalIgnoredPath('Assets/Generated/Mesh.cs', ['Assets/Generated'])).toBe('Assets/Generated');
    expect(matchGlobalIgnoredPath('src/node_modules/pkg', ['node_modules'])).toBe('node_modules');
    expect(matchGlobalIgnoredPath('KaraSec~/App.cs', ['KaraSec'])).toBeNull();
  });

  it('projects browser-fs and ide-sync paths identically and handles exact custom patterns safely', () => {
    expect(
      getProjectRelativePath({ relativePath: 'KaraSec~', depth: 0 }, 'KaraSec~', 'browser-fs'),
    ).toBe('');
    expect(
      getProjectRelativePath({ relativePath: 'Root/KaraSec~/App.cs', depth: 2 }, 'Root', 'browser-fs'),
    ).toBe('KaraSec~/App.cs');
    expect(
      getProjectRelativePath({ relativePath: 'KaraSec~/App.cs', depth: 2 }, 'Root', 'ide-sync'),
    ).toBe('KaraSec~/App.cs');

    const exactMatcher = compileCustomPatternMatcher(
      { id: '1', pattern: 'Root/Tests [v2]', isActive: true, matchType: 'exact' },
      'Root',
    );
    expect(matchCustomPatterns([exactMatcher], 'Root/Tests [v2]/Spec.cs', 'Tests [v2]/Spec.cs')).not.toBeNull();
    expect(matchCustomPatterns([exactMatcher], 'Root/Tests v/Spec.cs', 'Tests v/Spec.cs')).toBeNull();
  });
});