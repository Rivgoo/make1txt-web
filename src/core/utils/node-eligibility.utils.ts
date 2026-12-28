import type { OutputMode } from '@/core/types/file.types';
import type {
  AiVerdictSource,
  AiVerdictTier,
} from '@/core/ai/domain/models/curation.types';

export interface FileNodeAiFields {
  aiVerdict: AiVerdictTier | null;
  aiVerdictSource: AiVerdictSource;
  aiAnchorPath: string | null;
  isAiExcluded: boolean;
  isAiDemotedToMeta: boolean;
}

/**
 * Default orthogonal AI projection values spread onto every freshly scanned FileNode.
 */
export const DEFAULT_FILE_NODE_AI_FIELDS: FileNodeAiFields = {
  aiVerdict: null,
  aiVerdictSource: 'none',
  aiAnchorPath: null,
  isAiExcluded: false,
  isAiDemotedToMeta: false,
};

/**
 * True if node is excluded by Global (L1), Local (L2), or active AI Exclusion (L3/L4).
 */
export function isNodeEffectivelyExcluded(node: {
  isIgnored: boolean;
  isAiExcluded?: boolean;
}): boolean {
  return node.isIgnored || Boolean(node.isAiExcluded);
}

/**
 * True if file participates in final bundle (either full body or structure-only meta).
 */
export function isFileInFinalBundle(node: {
  isDirectory: boolean;
  isSelected: boolean;
  isIgnored: boolean;
  isAiExcluded?: boolean;
}): boolean {
  return (
    !node.isDirectory &&
    node.isSelected &&
    !node.isIgnored &&
    !node.isAiExcluded
  );
}

/**
 * True if file emits full source body (participates in tokenization, compression & body export).
 */
export function isFileBodyExported(node: {
  isDirectory: boolean;
  isSelected: boolean;
  isIgnored: boolean;
  isAiExcluded?: boolean;
  outputMode: OutputMode;
}): boolean {
  return isFileInFinalBundle(node) && node.outputMode === 'full';
}