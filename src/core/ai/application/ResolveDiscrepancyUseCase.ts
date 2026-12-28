import type {
  AiFilterPolarity,
  CompiledAiRuleSet,
} from '../domain/models/curation.types';
import type {
  GroundedRuleItem,
  GroundingReport,
} from '../domain/models/grounding.types';
import { compileDualPolarityRules } from '../domain/algebra/DualPolarityCompiler';
import { computeGroundingSummary } from '../domain/grounding/PathGroundingEngine';

export interface DiscrepancyResolutionContext {
  polarity: AiFilterPolarity;
  groundingReport: GroundingReport;
  /** Live active file node `relativePath`s for leaf counts & wipeout diagnostics. */
  activeFilePaths?: readonly string[];
  /** Optional set of all live workspace `relativePath`s (files + dirs) to reject stale paths after resync (G8). */
  liveWorkspacePaths?: ReadonlySet<string>;
}

export interface DiscrepancyResolutionOutput {
  groundingReport: GroundingReport;
  compiledRuleSet: CompiledAiRuleSet;
  changedCount: number;
}

function deduplicateAndFilterLivePaths(
  paths: readonly string[],
  liveWorkspacePaths?: ReadonlySet<string>,
): string[] {
  const unique = new Set<string>();
  for (const p of paths) {
    const trimmed = p.trim();
    if (!trimmed) continue;
    if (liveWorkspacePaths && !liveWorkspacePaths.has(trimmed)) continue;
    unique.add(trimmed);
  }
  return Array.from(unique);
}

function finalizeTransition(
  ctx: DiscrepancyResolutionContext,
  nextItems: GroundedRuleItem[],
  changedCount: number,
): DiscrepancyResolutionOutput {
  const nextReport: GroundingReport = {
    ...ctx.groundingReport,
    items: nextItems,
    summary: computeGroundingSummary(nextItems),
  };

  const compiledRuleSet = compileDualPolarityRules({
    polarity: ctx.polarity,
    groundedItems: nextItems,
    activeFilePaths: ctx.activeFilePaths,
  });

  return {
    groundingReport: nextReport,
    compiledRuleSet,
    changedCount,
  };
}

/**
 * Pure Stage 7 interactive Discrepancy Resolution state machine (SPEC-04 §9).
 * Handles 1-to-1 fix approvals, 1-to-many ambiguity selections, batch high-confidence
 * approvals, manual path remapping, dismissal, and non-destructive revert,
 * automatically recompiling `CompiledAiRuleSet` via `DualPolarityCompiler`.
 */
export class ResolveDiscrepancyUseCase {
  /**
   * Accepts one or more suggested candidate `nodeRelativePath`s for a pending discrepancy item.
   */
  acceptSuggestion(
    ctx: DiscrepancyResolutionContext,
    itemId: string,
    chosenNodePaths: readonly string[],
  ): DiscrepancyResolutionOutput {
    const validPaths = deduplicateAndFilterLivePaths(
      chosenNodePaths,
      ctx.liveWorkspacePaths,
    );
    if (validPaths.length === 0) {
      return finalizeTransition(ctx, ctx.groundingReport.items, 0);
    }

    let changedCount = 0;
    const nextItems = ctx.groundingReport.items.map((item): GroundedRuleItem => {
      if (item.id !== itemId || item.userResolution === 'auto_accepted') {
        return item;
      }
      changedCount++;
      return {
        ...item,
        resolvedPaths: validPaths,
        userResolution: 'accepted',
      };
    });

    return finalizeTransition(ctx, nextItems, changedCount);
  }

  /**
   * Atomically approves ONLY pending `high_confidence_fix` items (selecting their top candidate #0),
   * while leaving `ambiguous`, `fuzzy_suggestion`, and `unresolved_ghost` safely pending!
   */
  acceptAllHighConfidenceFixes(
    ctx: DiscrepancyResolutionContext,
  ): DiscrepancyResolutionOutput {
    let changedCount = 0;
    const nextItems = ctx.groundingReport.items.map((item): GroundedRuleItem => {
      if (
        item.status !== 'high_confidence_fix' ||
        item.userResolution !== 'pending' ||
        item.candidates.length === 0
      ) {
        return item;
      }

      const topPath = item.candidates[0].nodeRelativePath;
      const valid = deduplicateAndFilterLivePaths(
        [topPath],
        ctx.liveWorkspacePaths,
      );
      if (valid.length === 0) {
        return item;
      }

      changedCount++;
      return {
        ...item,
        resolvedPaths: valid,
        userResolution: 'accepted',
      };
    });

    return finalizeTransition(ctx, nextItems, changedCount);
  }

  /**
   * Manually binds a ghost or discrepancy item to 1 or more user-selected workspace paths.
   */
  remapManualPaths(
    ctx: DiscrepancyResolutionContext,
    itemId: string,
    manualNodePaths: readonly string[],
  ): DiscrepancyResolutionOutput {
    const validPaths = deduplicateAndFilterLivePaths(
      manualNodePaths,
      ctx.liveWorkspacePaths,
    );
    if (validPaths.length === 0) {
      return finalizeTransition(ctx, ctx.groundingReport.items, 0);
    }

    let changedCount = 0;
    const nextItems = ctx.groundingReport.items.map((item): GroundedRuleItem => {
      if (item.id !== itemId || item.userResolution === 'auto_accepted') {
        return item;
      }
      changedCount++;
      return {
        ...item,
        resolvedPaths: validPaths,
        userResolution: 'remapped',
      };
    });

    return finalizeTransition(ctx, nextItems, changedCount);
  }

  /**
   * Dismisses a discrepancy item so it contributes zero paths to `DualPolarityCompiler`.
   */
  dismissItem(
    ctx: DiscrepancyResolutionContext,
    itemId: string,
  ): DiscrepancyResolutionOutput {
    let changedCount = 0;
    const nextItems = ctx.groundingReport.items.map((item): GroundedRuleItem => {
      if (item.id !== itemId || item.userResolution === 'auto_accepted') {
        return item;
      }
      changedCount++;
      return {
        ...item,
        resolvedPaths: [],
        userResolution: 'dismissed',
      };
    });

    return finalizeTransition(ctx, nextItems, changedCount);
  }

  /**
   * Reverts an accepted, remapped, or dismissed discrepancy back to `'pending'`.
   */
  revertResolution(
    ctx: DiscrepancyResolutionContext,
    itemId: string,
  ): DiscrepancyResolutionOutput {
    let changedCount = 0;
    const nextItems = ctx.groundingReport.items.map((item): GroundedRuleItem => {
      if (
        item.id !== itemId ||
        item.userResolution === 'auto_accepted' ||
        item.userResolution === 'pending'
      ) {
        return item;
      }
      changedCount++;
      return {
        ...item,
        resolvedPaths: [],
        userResolution: 'pending',
      };
    });

    return finalizeTransition(ctx, nextItems, changedCount);
  }
}