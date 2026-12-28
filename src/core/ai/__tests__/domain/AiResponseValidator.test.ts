import { describe, it, expect } from 'vitest';
import {
  extractJsonObjectString,
  stripWireAnnotations,
  validateAndCleanAiResponse,
} from '@/core/ai/domain/prompting/AiResponseValidator';

describe('AiResponseValidator — 4-Stage Parsing, Wire Stripping & Wipeout Guards', () => {
  it('validates clean structured JSON responses with zero warnings', () => {
    const raw = JSON.stringify({
      strategy_summary: 'Виключено аудіо та UI.',
      polarity: 'exclude_list',
      primary_targets: [
        { path: 'Assets/_Project/Scripts/Code/Base/Core/Gameplay/Audio', reason: 'Аудіо не потрібне' },
      ],
      exceptions: [],
      review_candidates: [
        { path: 'Assets/_Project/Scripts/Code/World/Native/Terrain/Macro', leaning: 'likely_keep', reason: 'DEM' },
      ],
    });

    const res = validateAndCleanAiResponse(raw, { rootName: 'Rivne' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.warnings).toEqual([]);
      expect(res.response.polarity).toBe('exclude_list');
      expect(res.response.primary_targets).toHaveLength(1);
      expect(res.response.review_candidates[0].leaning).toBe('likely_keep');
    }
  });

  it('extracts JSON wrapped in markdown fences and prose even when strings contain braces', () => {
    const raw = `Sure! Here is the curated scope:
\`\`\`json
{
  "strategy_summary": "Handles {braces} inside \\"quoted\\" text safely.",
  "polarity": "include_list",
  "primary_targets": [
    { "path": "Assets/_Project/Scripts/Code/World/Domain/Hydrology", "reason": "Core {domain}" }
  ],
  "exceptions": [],
  "review_candidates": []
}
\`\`\`
Hope this helps!`;

    const extracted = extractJsonObjectString(raw);
    expect(extracted.strippedFence).toBe(true);

    const res = validateAndCleanAiResponse(raw);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.warnings.some((w) => w.code === 'STRIPPED_MARKDOWN_FENCE')).toBe(true);
      expect(res.response.strategy_summary).toContain('{braces}');
      expect(res.response.primary_targets[0].path).toBe(
        'Assets/_Project/Scripts/Code/World/Domain/Hydrology',
      );
    }
  });

  it('strips wire-format annotations while preserving legitimate brackets in filenames', () => {
    expect(stripWireAnnotations('WorldPipelineOrchestrator.cs [9kt]')).toEqual({
      cleanedPath: 'WorldPipelineOrchestrator.cs',
      stripped: true,
    });
    expect(
      stripWireAnnotations(
        'HydrologyQueryService.cs | T::(IHydrologyQueryService) | D:HydroNode',
      ),
    ).toEqual({
      cleanedPath: 'HydrologyQueryService.cs',
      stripped: true,
    });
    expect(
      stripWireAnnotations('AudioService.cs -> [ Classes: AudioService ]'),
    ).toEqual({
      cleanedPath: 'AudioService.cs',
      stripped: true,
    });
    expect(
      stripWireAnnotations('Assets/_Project/Scripts/Code/Base/Core (106f, 185kt)'),
    ).toEqual({
      cleanedPath: 'Assets/_Project/Scripts/Code/Base/Core',
      stripped: true,
    });
    // Legitimate filename brackets MUST remain untouched!
    expect(stripWireAnnotations('Assets/Tests [v2]/Spec (1).cs')).toEqual({
      cleanedPath: 'Assets/Tests [v2]/Spec (1).cs',
      stripped: false,
    });
  });

  it('deduplicates intra-bucket paths and defaults malformed leaning to likely_keep (Recall-First)', () => {
    const raw = JSON.stringify({
      strategy_summary: 'Test',
      polarity: 'exclude_list',
      primary_targets: [
        { path: 'Assets/Audio [5kt]', reason: 'First reason' },
        { path: 'Assets/Audio', reason: 'Duplicate reason' },
      ],
      exceptions: [],
      review_candidates: [
        { path: 'Assets/Terrain', leaning: 'maybe_later', reason: 'Unsure' },
      ],
    });

    const res = validateAndCleanAiResponse(raw);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.response.primary_targets).toEqual([
        { path: 'Assets/Audio', reason: 'First reason' },
      ]);
      expect(res.response.review_candidates[0].leaning).toBe('likely_keep');
      expect(res.warnings.map((w) => w.code)).toEqual([
        'STRIPPED_WIRE_ANNOTATION',
        'DUPLICATE_PATH_DEDUPED',
        'INVALID_LEANING_DEFAULTED',
      ]);
    }
  });

  it('rejects DEGENERATE_EMPTY_INCLUDE, DEGENERATE_ROOT_EXCLUDE, and invalid schemas', () => {
    // D1: Empty include_list would exclude 100% of project
    const emptyInclude = validateAndCleanAiResponse(
      JSON.stringify({
        strategy_summary: 'Empty',
        polarity: 'include_list',
        primary_targets: [],
        exceptions: [],
        review_candidates: [],
      }),
    );
    expect(emptyInclude.ok).toBe(false);
    if (!emptyInclude.ok) {
      expect(emptyInclude.code).toBe('DEGENERATE_EMPTY_INCLUDE');
    }

    // D2: Root self-exclusion (`.` or rootName)
    for (const badRoot of ['.', '/', '**', 'Rivne']) {
      const rootExcl = validateAndCleanAiResponse(
        JSON.stringify({
          strategy_summary: 'Oops',
          polarity: 'exclude_list',
          primary_targets: [{ path: badRoot, reason: 'All' }],
          exceptions: [],
          review_candidates: [],
        }),
        { rootName: 'Rivne' },
      );
      expect(rootExcl.ok).toBe(false);
      if (!rootExcl.ok) {
        expect(rootExcl.code).toBe('DEGENERATE_ROOT_EXCLUDE');
      }
    }

    // D3: Empty exclude_list is valid with non-fatal NO_EXCLUSIONS_PROPOSED warning
    const noOpExcl = validateAndCleanAiResponse(
      JSON.stringify({
        strategy_summary: 'Everything is needed.',
        polarity: 'exclude_list',
        primary_targets: [],
        exceptions: [],
        review_candidates: [],
      }),
    );
    expect(noOpExcl.ok).toBe(true);
    if (noOpExcl.ok) {
      expect(noOpExcl.warnings.some((w) => w.code === 'NO_EXCLUSIONS_PROPOSED')).toBe(
        true,
      );
    }

    // Invalid JSON syntax
    const broken = validateAndCleanAiResponse('{ "polarity": "exclude_list"');
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.code).toBe('INVALID_JSON_SYNTAX');
  });
});