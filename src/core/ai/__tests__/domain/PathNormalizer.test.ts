import { describe, it, expect } from 'vitest';
import {
  normalizeRawAiPath,
  splitTerminalStemAndExt,
} from '@/core/ai/domain/grounding/PathNormalizer';

describe('PathNormalizer — Syntactic Cleanup, Root Stripping & Glob Detection', () => {
  it('normalizes Windows backslashes, quotes, duplicate slashes, leading ./ and @root prefix', () => {
    const res = normalizeRawAiPath(
      '  "Rivne\\Assets\\\\_Project\\Scripts\\Code\\Base\\Unity\\Infrastructure\\ConsoleIntegration\\" ',
      { rootName: 'Rivne' },
    );

    expect(res.normalized).toBe(
      'Assets/_Project/Scripts/Code/Base/Unity/Infrastructure/ConsoleIntegration',
    );
    expect(res.explicitDirHint).toBe(true);
    expect(res.containsUnsupportedGlob).toBe(false);
    expect(res.steps).toEqual([
      'trimmed_and_unquoted',
      'converted_backslashes',
      'collapsed_slashes',
      'stripped_trailing_slash',
      'stripped_root_prefix',
    ]);
  });

  it('preserves genuine nested same-name directory (Rivne/Rivne/Core) when exact path exists (G1)', () => {
    const existing = new Set(['Rivne/Core']);
    const res = normalizeRawAiPath('Rivne/Core', {
      rootName: 'Rivne',
      hasExactCanonicalPath: (p) => existing.has(p),
    });

    expect(res.normalized).toBe('Rivne/Core');
    expect(res.steps).not.toContain('stripped_root_prefix');
  });

  it('strips trailing /** cleanly while flagging extension-filtered globs as unsupported (G2)', () => {
    const cleanWildcard = normalizeRawAiPath('./Assets/_Project/Scripts/Tests/**', {
      rootName: 'Rivne',
    });
    expect(cleanWildcard.normalized).toBe('Assets/_Project/Scripts/Tests');
    expect(cleanWildcard.explicitDirHint).toBe(true);
    expect(cleanWildcard.containsUnsupportedGlob).toBe(false);
    expect(cleanWildcard.steps).toContain('stripped_wildcard_suffix');

    const extGlob = normalizeRawAiPath('Assets/_Project/Scripts/Tests/**/*.cs', {
      rootName: 'Rivne',
    });
    expect(extGlob.normalized).toBe('Assets/_Project/Scripts/Tests');
    expect(extGlob.containsUnsupportedGlob).toBe(true);
    expect(extGlob.explicitDirHint).toBe(true);
  });

  it('splits file stems & extensions accurately while keeping dotfiles intact', () => {
    expect(splitTerminalStemAndExt('RivneBasicWaterSurface.hlsl')).toEqual({
      stemLower: 'rivnebasicwatersurface',
      extLower: '.hlsl',
    });
    expect(splitTerminalStemAndExt('Rivne.World.Domain.asmdef')).toEqual({
      stemLower: 'rivne.world.domain',
      extLower: '.asmdef',
    });
    expect(splitTerminalStemAndExt('.gitignore')).toEqual({
      stemLower: '.gitignore',
      extLower: '',
    });
    expect(splitTerminalStemAndExt('ConsoleIntegration')).toEqual({
      stemLower: 'consoleintegration',
      extLower: '',
    });
  });
});