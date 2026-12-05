import type {
  FileNode,
  ReconcileOptions,
  ReconciledTreeOutput,
} from '@/core/types/file.types';
import { getFileExtension } from '@/core/utils/stats.utils';

export function reconcileFileTree(options: ReconcileOptions): ReconciledTreeOutput {
  const { oldNodes, newScannedNodes, targetSubtreeRootPath, localFilters } = options;

  const oldNodeMap = new Map<string, FileNode>();
  for (const node of oldNodes) {
    oldNodeMap.set(node.relativePath, node);
  }

  const newNodeMap = new Map<string, FileNode>();
  for (const node of newScannedNodes) {
    newNodeMap.set(node.relativePath, node);
  }

  const dirtyNodeIds = new Set<string>();
  const deletedNodeIds = new Set<string>();

  let addedCount = 0;
  let updatedCount = 0;
  let deletedCount = 0;
  let affectedBytes = 0;

  for (const [path, oldNode] of oldNodeMap.entries()) {
    if (targetSubtreeRootPath) {
      const isInSubtree =
        path === targetSubtreeRootPath || path.startsWith(`${targetSubtreeRootPath}/`);
      if (!isInSubtree) continue;
    }

    if (!newNodeMap.has(path)) {
      deletedNodeIds.add(oldNode.id);
      deletedCount++;
      affectedBytes += oldNode.sizeBytes;
    }
  }

  const pathToIdMap = new Map<string, string>();
  for (const node of oldNodes) {
    pathToIdMap.set(node.relativePath, node.id);
  }
  for (const freshNode of newScannedNodes) {
    const existingNode = oldNodeMap.get(freshNode.relativePath);
    pathToIdMap.set(freshNode.relativePath, existingNode ? existingNode.id : freshNode.id);
  }

  const reconciledSubtree: FileNode[] = [];

  for (const freshNode of newScannedNodes) {
    const existingNode = oldNodeMap.get(freshNode.relativePath);
    const finalId = pathToIdMap.get(freshNode.relativePath)!;

    let finalParentId: string | null = null;
    if (freshNode.depth > 0) {
      const lastSlash = freshNode.relativePath.lastIndexOf('/');
      if (lastSlash !== -1) {
        const parentPath = freshNode.relativePath.slice(0, lastSlash);
        finalParentId = pathToIdMap.get(parentPath) ?? null;
      }
    }

    if (existingNode) {
      const isContentChanged =
        !freshNode.isDirectory && freshNode.sizeBytes !== existingNode.sizeBytes;

      if (isContentChanged) {
        dirtyNodeIds.add(existingNode.id);
        updatedCount++;
        affectedBytes += Math.abs(freshNode.sizeBytes - existingNode.sizeBytes);
      }

      reconciledSubtree.push({
        ...freshNode,
        id: finalId,
        parentId: finalParentId,
        isExpanded: freshNode.isDirectory ? existingNode.isExpanded : false,
        isSelected: existingNode.isSelected,
        isGloballyIgnored: existingNode.isGloballyIgnored,
        isLocallyIgnored: existingNode.isLocallyIgnored,
        isIgnored: existingNode.isIgnored,
        ignoreInfo: existingNode.ignoreInfo,
      });
    } else {
      addedCount++;
      affectedBytes += freshNode.sizeBytes;
      dirtyNodeIds.add(finalId);

      let inheritedSelection = true;
      const parts = freshNode.relativePath.split('/');
      parts.pop();
      while (parts.length > 0) {
        const ancestorPath = parts.join('/');
        const ancestorOld = oldNodeMap.get(ancestorPath);
        if (ancestorOld && !ancestorOld.isSelected) {
          inheritedSelection = false;
          break;
        }
        parts.pop();
      }

      if (!freshNode.isDirectory && inheritedSelection) {
        const ext = getFileExtension(freshNode.name);
        if (localFilters.extensions[ext]?.isActive === false) {
          inheritedSelection = false;
        }
      }

      reconciledSubtree.push({
        ...freshNode,
        id: finalId,
        parentId: finalParentId,
        isSelected: inheritedSelection,
      });
    }
  }

  let finalNodes: FileNode[] = [];

  if (targetSubtreeRootPath) {
    const isSubtreeNode = (n: FileNode) =>
      n.relativePath === targetSubtreeRootPath ||
      n.relativePath.startsWith(`${targetSubtreeRootPath}/`);

    const firstIndex = oldNodes.findIndex(isSubtreeNode);
    if (firstIndex !== -1) {
      const before = oldNodes.slice(0, firstIndex).filter((n) => !isSubtreeNode(n));
      const after = oldNodes.slice(firstIndex).filter((n) => !isSubtreeNode(n));
      finalNodes = [...before, ...reconciledSubtree, ...after];
    } else {
      finalNodes = [...oldNodes.filter((n) => !isSubtreeNode(n)), ...reconciledSubtree];
    }
  } else {
    finalNodes = reconciledSubtree;
  }

  return {
    reconciledNodes: finalNodes,
    dirtyNodeIds,
    deletedNodeIds,
    stats: {
      addedCount,
      updatedCount,
      deletedCount,
      affectedBytes,
    },
  };
}