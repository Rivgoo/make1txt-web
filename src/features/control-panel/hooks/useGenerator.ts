import { useState, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileStore } from '@/store/useFileStore';
import { useToast } from '@/shared/context/useToast';
import type { WorkerInput, WorkerOutput } from '@/core/types/worker.types';
import type {
  ExportFormat,
  TreeNodeSnapshot,
  ZipArchiveManifest,
  ZipTreeGenerationInput,
} from '@/core/types/zip-export.types';
import { generateTextTree } from '@/core/utils/tree.utils';
import { isFileInFinalBundle } from '@/core/utils/node-eligibility.utils';
import { runBundleGeneration } from '@/core/services/BundleGeneratorEngine';

export function useGenerator() {
  const { t } = useTranslation();
  const [isGenerating, setIsGenerating] = useState(false);
  const [progress, setProgress] = useState(0);

  const workerRef = useRef<Worker | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const {
    nodes,
    globalSettings,
    localFilters,
    rootHandle,
    sourceMode,
    syncProjectName,
    isRestoredFromProfile,
    setGeneratedText,
    setGeneratedZip,
    setActiveTab,
  } = useFileStore();
  const { showToast } = useToast();

  const cancelGeneration = useCallback(() => {
    workerRef.current?.terminate();
    workerRef.current = null;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsGenerating(false);
    setProgress(0);
    showToast('warning', t('common.warning'), t('generator.cancelled'));
  }, [showToast, t]);

  const assembleFinalText = useCallback(
    (fileContentText: string, metaMap?: Record<string, string>): string => {
      if (!localFilters?.generateTree) return fileContentText;

      const rawTree = generateTextTree(nodes, {
        includeIgnored: localFilters.treeIncludeIgnored,
        symbols: globalSettings.treeSymbols,
        showEmptyFolders: localFilters.showEmptyFolders,
        metaMap,
      });

      if (!rawTree) return fileContentText;

      const treeString = globalSettings.treeWrapper.replace('{{tree}}', () => rawTree);

      return globalSettings.treePlacement === 'top'
        ? treeString + fileContentText
        : fileContentText + treeString;
    },
    [localFilters, globalSettings, nodes],
  );

  const buildZipHelpers = useCallback((): {
    rootName: string;
    treeInput: ZipTreeGenerationInput;
    emptyFolders: string[];
  } => {
    const rootNode = nodes.find((n) => n.depth === 0);
    const rootName = rootHandle?.name || syncProjectName || rootNode?.name || 'project';

    const snapshots: TreeNodeSnapshot[] = nodes.map((n) => ({
      id: n.id,
      name: n.name,
      relativePath: n.relativePath,
      isDirectory: n.isDirectory,
      parentId: n.parentId,
      isSelected: n.isSelected,
      isIgnored: n.isIgnored,
      isAiExcluded: n.isAiExcluded,
      outputMode: n.outputMode,
      outputModeSource: n.outputModeSource,
    }));

    const emptyFolders: string[] = [];
    if (globalSettings.zipExport.includeEmptyFolders) {
      const dirsWithSelectedContent = new Set<string>();
      const parentById = new Map<string, string | null>();
      for (const n of nodes) {
        parentById.set(n.id, n.parentId);
      }
      for (const n of nodes) {
        if (isFileInFinalBundle(n) && n.outputMode === 'full') {
          let curr = n.parentId;
          while (curr && !dirsWithSelectedContent.has(curr)) {
            dirsWithSelectedContent.add(curr);
            curr = parentById.get(curr) ?? null;
          }
        }
      }
      for (const n of nodes) {
        if (
          n.isDirectory &&
          n.depth > 0 &&
          n.isSelected &&
          !n.isIgnored &&
          !n.isAiExcluded &&
          n.outputMode === 'full' &&
          !dirsWithSelectedContent.has(n.id)
        ) {
          emptyFolders.push(n.relativePath);
        }
      }
    }

    return {
      rootName,
      treeInput: {
        generateTree: localFilters?.generateTree ?? true,
        includeIgnored: localFilters?.treeIncludeIgnored ?? false,
        showEmptyFolders: localFilters?.showEmptyFolders ?? false,
        symbols: globalSettings.treeSymbols,
        treeWrapper: globalSettings.treeWrapper,
        nodes: snapshots,
      },
      emptyFolders,
    };
  }, [nodes, rootHandle?.name, syncProjectName, globalSettings, localFilters]);

  const startGeneration = useCallback(
    async (formatOverride?: ExportFormat) => {
      const activeFormat: ExportFormat = formatOverride ?? globalSettings.exportFormat ?? 'txt';

      const selectedFiles = nodes
        .filter(isFileInFinalBundle)
        .map((n) => ({
          handle: n.handle as FileSystemFileHandle | null,
          path: n.relativePath,
          content: n.content,
          outputMode: n.outputMode,
          csharpCompressionLevel: n.csharpCompressionLevel,
        }));

      if (selectedFiles.length === 0) {
        showToast('warning', t('common.warning'), t('generator.empty'));
        return;
      }

      setIsGenerating(true);
      setProgress(0);

      const maxFileSizeBytes =
        globalSettings.maxFileSizeKb > 0 ? globalSettings.maxFileSizeKb * 1024 : 0;

      const enableCSharpAnalysis = localFilters?.enableCSharpAnalysis ?? true;
      const zipHelpers = activeFormat === 'zip' ? buildZipHelpers() : null;

      const payload: WorkerInput = {
        files: selectedFiles,
        template: globalSettings.outputTemplate,
        maxFileSizeBytes,
        isOptimizationEnabled: localFilters?.isOptimizationEnabled ?? false,
        optimizationRules: localFilters?.optimizationRules ?? [],
        isCSharpCompressionEnabled: localFilters?.isCSharpCompressionEnabled ?? false,
        csharpCompressionOptions: localFilters?.csharpCompressionOptions,
        enableCSharpAnalysis,
        exportFormat: activeFormat,
        ...(activeFormat === 'zip' && zipHelpers
          ? {
              zipSettings: globalSettings.zipExport,
              rootName: zipHelpers.rootName,
              sourceMode,
              treeInput: zipHelpers.treeInput,
              emptyFolders: zipHelpers.emptyFolders,
            }
          : {}),
      };

      const finishSuccess = async (
        blob: Blob,
        metaMap?: Record<string, string>,
        zipManifest?: ZipArchiveManifest,
      ) => {
        if (activeFormat === 'zip' && zipManifest) {
          setGeneratedZip({
            blob,
            manifest: zipManifest,
            metaMap: metaMap ?? {},
          });
          setActiveTab('result');
          setProgress(100);
          showToast('success', t('common.success'), t('generator.zipDone'));
        } else {
          const fileContentText = await blob.text();
          const finalText = assembleFinalText(fileContentText, metaMap);
          setGeneratedText(finalText);
          setActiveTab('result');
          setProgress(100);
          showToast('success', t('common.success'), t('generator.done'));
        }
      };

      if (!isRestoredFromProfile) {
        workerRef.current = new Worker(
          new URL('@/core/workers/generator.worker.ts', import.meta.url),
          { type: 'module' },
        );

        workerRef.current.onmessage = async (e: MessageEvent<WorkerOutput>) => {
          const data = e.data;

          if (data.type === 'progress') {
            setProgress(data.progress);
          } else if (data.type === 'done') {
            await finishSuccess(data.blob, data.metaMap, data.zipManifest);
            setIsGenerating(false);
            workerRef.current?.terminate();
            workerRef.current = null;
          } else if (data.type === 'error') {
            setIsGenerating(false);
            showToast('error', t('common.error'), data.error);
            workerRef.current?.terminate();
            workerRef.current = null;
          }
        };

        workerRef.current.onerror = (err) => {
          console.error('Worker error:', err);
          setIsGenerating(false);
          showToast('error', t('common.error'), t('generator.error'));
          workerRef.current?.terminate();
          workerRef.current = null;
        };

        workerRef.current.postMessage(payload);
      } else {
        // Main-thread fallback for IndexedDB-restored profile handles
        const controller = new AbortController();
        abortControllerRef.current = controller;

        try {
          const { blob, metaMap, zipManifest } = await runBundleGeneration({
            ...payload,
            signal: controller.signal,
            onProgress: (p) => setProgress(p),
            fileErrorTemplate: t('generator.fileError'),
          });

          await finishSuccess(blob, metaMap, zipManifest);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          console.error('Generation error:', err);
          showToast('error', t('common.error'), t('generator.error'));
        } finally {
          setIsGenerating(false);
          abortControllerRef.current = null;
        }
      }
    },
    [
      nodes,
      globalSettings,
      localFilters,
      sourceMode,
      isRestoredFromProfile,
      showToast,
      setGeneratedText,
      setGeneratedZip,
      setActiveTab,
      assembleFinalText,
      buildZipHelpers,
      t,
    ],
  );

  return { isGenerating, progress, startGeneration, cancelGeneration };
}