/**
 * Pure formatting & React-safe diff utilities for the AI Context Filter Studio.
 * Zero HTML string generation — all diff outputs are plain structured spans.
 */

export interface PathSegmentDiffPart {
  segment: string;
  changed: boolean;
}

/**
 * Formats token counts concisely for gauges and badges (e.g. 980 -> "980", 10412 -> "10.4k", 1048576 -> "1.05M").
 */
export function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  if (safe >= 10_000) {
    return `${Math.round(safe / 1_000)}k`;
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return safe.toLocaleString();
}

/**
 * Formats millisecond durations into concise human countdown strings (e.g. "19h 42m", "4m 12s", "9s").
 */
export function formatCountdownDuration(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

/**
 * Formats relative elapsed age for key validation timestamps & saved AI sessions.
 */
export function formatRelativeAge(
  epochMs: number,
  nowMs: number = Date.now(),
): string {
  const diffSec = Math.max(0, Math.floor((nowMs - epochMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

/**
 * Splits `suggestedPath` into slash-delimited segments, marking segments that differ
 * from `rawAiPath` so DiscrepancyResolverTab can highlight repairs safely via React nodes.
 */
export function computePathSegmentDiff(
  rawAiPath: string,
  suggestedPath: string,
): PathSegmentDiffPart[] {
  const rawSegs = rawAiPath
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean);
  const sugSegs = suggestedPath
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean);

  const rawSetLower = new Set(rawSegs.map((s) => s.toLowerCase()));

  return sugSegs.map((seg, idx) => {
    const exactAligned =
      idx < rawSegs.length &&
      rawSegs[idx].toLowerCase() === seg.toLowerCase();
    const presentAnywhere = rawSetLower.has(seg.toLowerCase());
    return {
      segment: seg,
      changed: !exactAligned && !presentAnywhere,
    };
  });
}

/**
 * Strips the workspace root folder prefix for compact display in Review & Discrepancy cards.
 */
export function formatDisplayRelativePath(
  nodeRelativePath: string,
  rootName?: string | null,
): string {
  if (!rootName) return nodeRelativePath;
  const prefix = `${rootName}/`;
  return nodeRelativePath.startsWith(prefix)
    ? nodeRelativePath.slice(prefix.length)
    : nodeRelativePath;
}