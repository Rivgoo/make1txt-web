import type {
  AiFilterPolarity,
  AiPathRuleEntry,
  AiReviewLeaning,
  AiReviewRuleEntry,
  AiStructuredFilterResponse,
  ResponseValidationOutcome,
  ResponseValidationWarning,
} from '../models/curation.types';

const WIRE_META_SUFFIX_REGEX = /\s+(?:\|\s*[TDM]:|->\s*\[).*$/;
const WIRE_SUBTREE_SUMMARY_SUFFIX_REGEX = /\s+\(\d+f,\s*[^)]+\)$/;
const WIRE_OUTLIER_TOKEN_TAG_REGEX = /\s+\[\d+k?t\]$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Stage 1: Extracts the outermost balanced JSON object from raw model text,
 * tolerating markdown code fences (` ```json ... ``` `) and surrounding prose
 * (common on `prompt_only` open-weight models like Gemma 4).
 */
export function extractJsonObjectString(rawText: string): {
  jsonText: string;
  strippedFence: boolean;
} {
  let working = rawText.trim();
  let strippedFence = false;

  // Strip fenced block if present (e.g. ```json ... ``` or ``` ... ```)
  const fenceMatch = working.match(/```(?:json)?\s*\r?\n([\s\S]*?)```/i);
  if (fenceMatch) {
    working = fenceMatch[1].trim();
    strippedFence = true;
  } else if (working.startsWith('```')) {
    working = working
      .replace(/^```(?:json)?\s*\r?\n?/i, '')
      .replace(/\r?\n?```$/, '')
      .trim();
    strippedFence = true;
  }

  // Fast path: already begins and ends cleanly with braces
  const firstBrace = working.indexOf('{');
  if (firstBrace === -1) {
    return { jsonText: working, strippedFence };
  }

  // Scan balanced `{ ... }` tracking JSON string literals & escapes
  let depth = 0;
  let inString = false;
  let escaped = false;
  let endBrace = -1;

  for (let i = firstBrace; i < working.length; i++) {
    const ch = working[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        endBrace = i;
        break;
      }
    }
  }

  if (endBrace !== -1) {
    const extracted = working.slice(firstBrace, endBrace + 1);
    if (firstBrace > 0 || endBrace < working.length - 1) {
      strippedFence = true;
    }
    return { jsonText: extracted, strippedFence };
  }

  return { jsonText: working, strippedFence };
}

/**
 * Stage 3 helper: Strips accidental `m1t-dir-v1` wire-format annotations that an LLM
 * might copy verbatim (e.g. `[9kt]`, `| T::(IService) | D:Foo`, `-> [ Classes: Bar ]`,
 * `(13f, 4kt)`), while preserving legitimate filename brackets like `Tests [v2]/Spec.cs`.
 */
export function stripWireAnnotations(rawPath: string): {
  cleanedPath: string;
  stripped: boolean;
} {
  let cleaned = rawPath.trim();
  const initial = cleaned;

  cleaned = cleaned.replace(WIRE_META_SUFFIX_REGEX, '').trim();
  cleaned = cleaned.replace(WIRE_SUBTREE_SUMMARY_SUFFIX_REGEX, '').trim();
  cleaned = cleaned.replace(WIRE_OUTLIER_TOKEN_TAG_REGEX, '').trim();

  return {
    cleanedPath: cleaned,
    stripped: cleaned !== initial,
  };
}

function isRootSelfExclusionPath(cleanedPath: string, rootName?: string): boolean {
  const norm = cleanedPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
  if (norm === '' || norm === '.' || norm === '*' || norm === '**') {
    return true;
  }
  if (rootName) {
    const cleanRoot = rootName.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
    if (cleanRoot && norm.toLowerCase() === cleanRoot.toLowerCase()) {
      return true;
    }
  }
  return false;
}

export interface ValidateAiResponseOptions {
  /** Workspace root folder name (enables detecting root self-exclusion in `exclude_list` mode). */
  rootName?: string;
}

/**
 * 4-Stage defensive validator & cleaner for raw Gemini JSON curation responses (SPEC-03 §7.1):
 *  1. Fence & balanced-brace extraction (`prompt_only` safe)
 *  2. `JSON.parse` & strict runtime shape/type verification
 *  3. Wire-annotation stripping & intra-bucket deduplication
 *  4. Catastrophic wipeout degeneracy guards (`DEGENERATE_EMPTY_INCLUDE`, `DEGENERATE_ROOT_EXCLUDE`)
 */
export function validateAndCleanAiResponse(
  rawText: string,
  options: ValidateAiResponseOptions = {},
): ResponseValidationOutcome {
  const warnings: ResponseValidationWarning[] = [];

  // Stage 1: Structural extraction
  const { jsonText, strippedFence } = extractJsonObjectString(rawText);
  if (strippedFence) {
    warnings.push({
      code: 'STRIPPED_MARKDOWN_FENCE',
      message: 'Stripped markdown code fence or surrounding prose from model response.',
    });
  }

  // Stage 2: JSON.parse & strict runtime type guard
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      ok: false,
      code: 'INVALID_JSON_SYNTAX',
      message:
        err instanceof Error
          ? `Model returned malformed JSON: ${err.message}`
          : 'Model returned malformed JSON.',
      rawText,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      code: 'INVALID_ROOT_SHAPE',
      message: 'Expected a top-level JSON object from the model.',
      rawText,
    };
  }

  if (parsed.polarity !== 'exclude_list' && parsed.polarity !== 'include_list') {
    return {
      ok: false,
      code: 'INVALID_POLARITY',
      message: `Invalid polarity "${String(parsed.polarity)}". Expected "exclude_list" or "include_list".`,
      rawText,
    };
  }
  const polarity: AiFilterPolarity = parsed.polarity;

  const strategySummary =
    typeof parsed.strategy_summary === 'string'
      ? parsed.strategy_summary.trim()
      : '';

  if (!Array.isArray(parsed.primary_targets)) {
    return {
      ok: false,
      code: 'INVALID_RULES_ARRAY',
      message: 'Field "primary_targets" must be an array.',
      rawText,
    };
  }

  const rawExceptions = parsed.exceptions === undefined ? [] : parsed.exceptions;
  const rawReviews =
    parsed.review_candidates === undefined ? [] : parsed.review_candidates;

  if (!Array.isArray(rawExceptions)) {
    return {
      ok: false,
      code: 'INVALID_RULES_ARRAY',
      message: 'Field "exceptions" must be an array.',
      rawText,
    };
  }

  if (!Array.isArray(rawReviews)) {
    return {
      ok: false,
      code: 'INVALID_RULES_ARRAY',
      message: 'Field "review_candidates" must be an array.',
      rawText,
    };
  }

  // Stage 3: Validate elements, strip wire annotations & deduplicate within each bucket
  const parsePathEntries = (
    arr: unknown[],
    bucketLabel: string,
  ): AiPathRuleEntry[] | null => {
    const out: AiPathRuleEntry[] = [];
    const seen = new Set<string>();

    for (const item of arr) {
      if (!isPlainObject(item) || typeof item.path !== 'string') {
        return null;
      }

      const { cleanedPath, stripped } = stripWireAnnotations(item.path);
      if (stripped) {
        warnings.push({
          code: 'STRIPPED_WIRE_ANNOTATION',
          message: `Stripped wire-format suffix from "${item.path}" in ${bucketLabel}.`,
          affectedPath: cleanedPath,
        });
      }

      if (seen.has(cleanedPath)) {
        warnings.push({
          code: 'DUPLICATE_PATH_DEDUPED',
          message: `Removed duplicate path "${cleanedPath}" in ${bucketLabel}.`,
          affectedPath: cleanedPath,
        });
        continue;
      }

      seen.add(cleanedPath);
      const reason = typeof item.reason === 'string' ? item.reason.trim() : '';
      out.push({ path: cleanedPath, reason });
    }

    return out;
  };

  const primaryTargets = parsePathEntries(
    parsed.primary_targets,
    'primary_targets',
  );
  if (!primaryTargets) {
    return {
      ok: false,
      code: 'INVALID_RULES_ARRAY',
      message: 'Every entry in "primary_targets" must be an object with a string "path".',
      rawText,
    };
  }

  const exceptions = parsePathEntries(rawExceptions, 'exceptions');
  if (!exceptions) {
    return {
      ok: false,
      code: 'INVALID_RULES_ARRAY',
      message: 'Every entry in "exceptions" must be an object with a string "path".',
      rawText,
    };
  }

  const reviewCandidates: AiReviewRuleEntry[] = [];
  const seenReviews = new Set<string>();
  for (const item of rawReviews) {
    if (!isPlainObject(item) || typeof item.path !== 'string') {
      return {
        ok: false,
        code: 'INVALID_RULES_ARRAY',
        message:
          'Every entry in "review_candidates" must be an object with a string "path".',
        rawText,
      };
    }

    const { cleanedPath, stripped } = stripWireAnnotations(item.path);
    if (stripped) {
      warnings.push({
        code: 'STRIPPED_WIRE_ANNOTATION',
        message: `Stripped wire-format suffix from "${item.path}" in review_candidates.`,
        affectedPath: cleanedPath,
      });
    }

    if (seenReviews.has(cleanedPath)) {
      warnings.push({
        code: 'DUPLICATE_PATH_DEDUPED',
        message: `Removed duplicate path "${cleanedPath}" in review_candidates.`,
        affectedPath: cleanedPath,
      });
      continue;
    }

    seenReviews.add(cleanedPath);
    let leaning: AiReviewLeaning = 'likely_keep';
    if (item.leaning === 'likely_keep' || item.leaning === 'likely_exclude') {
      leaning = item.leaning;
    } else {
      // Recall-First default when leaning is missing or malformed
      warnings.push({
        code: 'INVALID_LEANING_DEFAULTED',
        message: `Defaulted invalid leaning "${String(item.leaning)}" to "likely_keep" for "${cleanedPath}".`,
        affectedPath: cleanedPath,
      });
    }

    const reason = typeof item.reason === 'string' ? item.reason.trim() : '';
    reviewCandidates.push({ path: cleanedPath, leaning, reason });
  }

  // Stage 4: Semantic Sanity & Catastrophic-Wipeout Guards
  if (
    polarity === 'include_list' &&
    primaryTargets.length === 0 &&
    reviewCandidates.length === 0
  ) {
    return {
      ok: false,
      code: 'DEGENERATE_EMPTY_INCLUDE',
      message:
        'Model selected "include_list" with empty primary_targets and review_candidates, which would exclude 100% of the repository.',
      rawText,
    };
  }

  if (polarity === 'exclude_list') {
    for (const target of primaryTargets) {
      if (isRootSelfExclusionPath(target.path, options.rootName)) {
        return {
          ok: false,
          code: 'DEGENERATE_ROOT_EXCLUDE',
          message: `Model attempted to exclude the workspace root ("${target.path}").`,
          rawText,
        };
      }
    }

    if (primaryTargets.length === 0 && reviewCandidates.length === 0) {
      warnings.push({
        code: 'NO_EXCLUSIONS_PROPOSED',
        message:
          'Model proposed no exclusions or review candidates (all files recommended to keep).',
      });
    }
  }

  const response: AiStructuredFilterResponse = {
    strategy_summary: strategySummary,
    polarity,
    primary_targets: primaryTargets,
    exceptions,
    review_candidates: reviewCandidates,
  };

  return {
    ok: true,
    response,
    warnings,
  };
}