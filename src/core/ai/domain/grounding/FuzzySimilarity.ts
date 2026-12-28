import type {
  GroundingMatchReason,
  IndexedWorkspaceNode,
  NormalizedAiPath,
} from '../models/grounding.types';

export const TERMINAL_FLOOR_THRESHOLD = 0.55;
export const HIGH_CONFIDENCE_THRESHOLD = 0.86;
export const FUZZY_SUGGESTION_THRESHOLD = 0.65;
export const MARGIN_SEPARATION_THRESHOLD = 0.08;

const SEGMENT_MATCH_FLOOR = 0.75;
const SUFFIX_MATCH_FLOOR = 0.80;

const RELATED_EXTENSION_FAMILIES: readonly ReadonlySet<string>[] = [
  new Set(['.shader', '.hlsl', '.cginc', '.glsl', '.wgsl', '.compute']),
  new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs']),
  new Set(['.c', '.cc', '.cpp', '.h', '.hpp']),
  new Set(['.json', '.jsonc', '.yaml', '.yml', '.toml', '.xml', '.asset', '.asmdef']),
  new Set(['.css', '.scss', '.sass', '.less']),
  new Set(['.md', '.mdx', '.txt']),
];

function areRelatedExtensions(extA: string, extB: string): boolean {
  if (!extA || !extB || extA === extB) return false;
  for (const family of RELATED_EXTENSION_FAMILIES) {
    if (family.has(extA) && family.has(extB)) {
      return true;
    }
  }
  return false;
}

/**
 * Restricted Damerau-Levenshtein (Optimal String Alignment) distance with 3 rolling rows.
 * Handles insertions, deletions, substitutions, and adjacent transpositions at unit cost 1.
 */
export function computeOsaDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (a === b) return 0;

  let prevPrev = new Uint16Array(n + 1);
  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);

  for (let j = 0; j <= n; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);

    for (let j = 1; j <= n; j++) {
      const chB = b.charCodeAt(j - 1);
      const cost = chA === chB ? 0 : 1;

      let best = prev[j] + 1; // deletion
      const ins = curr[j - 1] + 1;
      if (ins < best) best = ins;
      const sub = prev[j - 1] + cost;
      if (sub < best) best = sub;

      if (
        i > 1 &&
        j > 1 &&
        chA === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === chB
      ) {
        const trans = prevPrev[j - 2] + 1;
        if (trans < best) best = trans;
      }

      curr[j] = best;
    }

    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n];
}

/**
 * Normalized OSA similarity in [0, 1].
 */
export function computeOsaSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length, 1);
  return 1 - computeOsaDistance(a, b) / maxLen;
}

/**
 * Jaro-Winkler prefix-weighted similarity in [0, 1].
 * Uses minimum matching window 1 for 2-3 char identifiers so short transpositions (`iu` <-> `ui`)
 * are recovered accurately without inflating unrelated pairs (`ab` vs `cd`).
 */
export function computeJaroWinkler(a: string, b: string): number {
  const p = a.length;
  const q = b.length;
  if (p === 0 && q === 0) return 1;
  if (p === 0 || q === 0) return 0;
  if (a === b) return 1;

  const maxLen = Math.max(p, q);
  const matchWindow = maxLen >= 2 ? Math.max(1, Math.floor(maxLen / 2) - 1) : 0;

  const matchedA = new Uint8Array(p);
  const matchedB = new Uint8Array(q);

  let matches = 0;
  for (let i = 0; i < p; i++) {
    const start = Math.max(0, i - matchWindow);
    const end = Math.min(q - 1, i + matchWindow);
    const chA = a.charCodeAt(i);

    for (let j = start; j <= end; j++) {
      if (matchedB[j] === 0 && b.charCodeAt(j) === chA) {
        matchedA[i] = 1;
        matchedB[j] = 1;
        matches++;
        break;
      }
    }
  }

  if (matches === 0) return 0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < p; i++) {
    if (matchedA[i] === 0) continue;
    while (matchedB[k] === 0) k++;
    if (a.charCodeAt(i) !== b.charCodeAt(k)) {
      transpositions++;
    }
    k++;
  }

  const t = transpositions / 2;
  const jaro = (matches / p + matches / q + (matches - t) / matches) / 3;

  let prefix = 0;
  const maxPrefix = Math.min(4, p, q);
  while (prefix < maxPrefix && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
    prefix++;
  }

  return jaro + prefix * 0.1 * (1 - jaro);
}

/**
 * Blended identifier similarity: 0.65 * OSA + 0.35 * Jaro-Winkler (SPEC-04 §7.2).
 */
export function computeNameSimilarity(a: string, b: string): number {
  return 0.65 * computeOsaSimilarity(a, b) + 0.35 * computeJaroWinkler(a, b);
}

/**
 * Related-extension similarity (SPEC-04 §7.3).
 */
export function computeExtensionSimilarity(extQ: string, extC: string): number {
  if (extQ === extC) return 1.0;
  if (extQ && extC && areRelatedExtensions(extQ, extC)) return 0.5;
  if (!extQ && extC) return 0.15;
  return 0.0;
}

/**
 * Extension-decomposed terminal similarity `sim_term(q, c)` (SPEC-04 §7.3).
 */
export function computeTerminalSimilarity(
  query: NormalizedAiPath,
  candidate: IndexedWorkspaceNode,
): number {
  if (query.extLower !== '' && !candidate.isDirectory) {
    const stemSim = computeNameSimilarity(query.stemLower, candidate.stemLower);
    // Prevent identical extension alone (e.g. `.cs` == `.cs`) from lifting weak stems past the Floor Gate
    if (stemSim < 0.5) {
      return stemSim;
    }
    const extSim = computeExtensionSimilarity(query.extLower, candidate.extLower);
    return 0.85 * stemSim + 0.15 * extSim;
  }

  if (query.extLower === '' && candidate.isDirectory) {
    return computeNameSimilarity(query.basenameLower, candidate.basenameLower);
  }

  if (query.extLower === '' && !candidate.isDirectory && !query.explicitDirHint) {
    return 0.9 * computeNameSimilarity(query.basenameLower, candidate.stemLower);
  }

  // Kind mismatch (file query vs directory candidate, or explicitDirHint vs file)
  return 0.75 * computeNameSimilarity(query.stemLower, candidate.basenameLower);
}

/**
 * Recall-weighted ordered soft Segment-LCS F_1.5 (`sim_dir`) + right-to-left parent suffix alignment (`sigma_suf`).
 */
export function computeDirectoryAlignment(
  queryParents: readonly string[],
  candParents: readonly string[],
): { dirSim: number; suffixSim: number } {
  const m = queryParents.length;
  const k = candParents.length;
  if (m === 0 || k === 0) {
    return { dirSim: 0, suffixSim: 0 };
  }

  // Soft Segment-LCS DP table (m, k typically <= 15)
  let prev = new Float64Array(k + 1);
  let curr = new Float64Array(k + 1);

  for (let i = 1; i <= m; i++) {
    curr[0] = 0;
    const pSeg = queryParents[i - 1];
    for (let j = 1; j <= k; j++) {
      const rSeg = candParents[j - 1];
      const segSim = pSeg === rSeg ? 1.0 : computeOsaSimilarity(pSeg, rSeg);
      const weight = segSim >= SEGMENT_MATCH_FLOOR ? segSim : 0;

      let best = prev[j];
      if (curr[j - 1] > best) best = curr[j - 1];
      const diag = prev[j - 1] + weight;
      if (diag > best) best = diag;
      curr[j] = best;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  const lcsScore = prev[k];
  let dirSim = 0;
  if (lcsScore > 0) {
    const recall = lcsScore / m;
    const precision = lcsScore / k;
    // F_beta with beta = 1.5 => (1 + 2.25) * P * R / (2.25 * P + R)
    dirSim = (3.25 * precision * recall) / (2.25 * precision + recall);
  }

  // Right-to-left consecutive suffix alignment
  let suffixMatches = 0;
  const minParents = Math.min(m, k);
  for (let t = 0; t < minParents; t++) {
    const pSeg = queryParents[m - 1 - t];
    const rSeg = candParents[k - 1 - t];
    const segSim = pSeg === rSeg ? 1.0 : computeOsaSimilarity(pSeg, rSeg);
    if (segSim >= SUFFIX_MATCH_FLOOR) {
      suffixMatches++;
    } else {
      break;
    }
  }
  const suffixSim = suffixMatches / m;

  return { dirSim, suffixSim };
}

/**
 * Type-parity affinity factor `tau_type(q, c)` (SPEC-04 §7.5).
 */
export function computeTypeAffinity(
  query: NormalizedAiPath,
  candidate: IndexedWorkspaceNode,
): number {
  if (query.explicitDirHint && !candidate.isDirectory) {
    return 0.72;
  }
  if (query.extLower !== '' && candidate.isDirectory) {
    return 0.78;
  }
  return 1.0;
}

export interface CandidateScoreResult {
  score: number;
  termSim: number;
  dirSim: number;
  suffixSim: number;
  typeAffinity: number;
  matchReason: GroundingMatchReason;
}

function inferFuzzyMatchReason(
  query: NormalizedAiPath,
  candidate: IndexedWorkspaceNode,
  termSim: number,
  dirSim: number,
  suffixSim: number,
): GroundingMatchReason {
  if (
    !candidate.isDirectory &&
    query.stemLower === candidate.stemLower &&
    query.extLower !== candidate.extLower
  ) {
    return 'extension_swap';
  }

  if (query.basenameLower === candidate.basenameLower) {
    if (
      query.parentSegments.length < candidate.parentSegments.length &&
      dirSim >= 0.75
    ) {
      return 'skipped_parent_segments';
    }
    return 'sibling_folder_misplacement';
  }

  if (termSim >= 0.75 && dirSim >= 0.90 && suffixSim >= 0.90) {
    return 'segment_typo';
  }

  return 'composite_fuzzy';
}

/**
 * Evaluates the 4-signal composite grounding score `S(q, c)` with Mandatory Gate 1
 * (Terminal Floor Gate: `sim_term >= 0.55`). Returns `null` if candidate fails Gate 1.
 */
export function scoreCandidatePath(
  query: NormalizedAiPath,
  candidate: IndexedWorkspaceNode,
): CandidateScoreResult | null {
  const termSim = computeTerminalSimilarity(query, candidate);

  // Mandatory Gate 1: Terminal Floor Gate prevents same-folder invented ghost false positives
  if (termSim < TERMINAL_FLOOR_THRESHOLD) {
    return null;
  }

  const typeAffinity = computeTypeAffinity(query, candidate);
  let dirSim = 0;
  let suffixSim = 0;
  let rawScore: number;

  if (query.parentSegments.length >= 1) {
    const align = computeDirectoryAlignment(
      query.parentSegments,
      candidate.parentSegments,
    );
    dirSim = align.dirSim;
    suffixSim = align.suffixSim;
    rawScore = 0.5 * termSim + 0.35 * dirSim + 0.15 * suffixSim;
  } else {
    rawScore = termSim;
  }

  const score = Math.min(1, Math.max(0, typeAffinity * rawScore));
  const matchReason = inferFuzzyMatchReason(
    query,
    candidate,
    termSim,
    dirSim,
    suffixSim,
  );

  return {
    score,
    termSim,
    dirSim,
    suffixSim,
    typeAffinity,
    matchReason,
  };
}