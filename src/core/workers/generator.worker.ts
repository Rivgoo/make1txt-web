import type { WorkerInput, WorkerOutput } from '../types/worker.types';
import { runBundleGeneration } from '../services/BundleGeneratorEngine';

self.onmessage = async (e: MessageEvent<WorkerInput>) => {
  try {
    const { blob, metaMap, zipManifest } = await runBundleGeneration({
      ...e.data,
      onProgress: (progress) => {
        self.postMessage({ type: 'progress', progress } as WorkerOutput);
      },
    });
    self.postMessage({ type: 'done', blob, metaMap, zipManifest } as WorkerOutput);
  } catch (err) {
    self.postMessage({
      type: 'error',
      error: err instanceof Error ? err.message : 'Failed to assemble final output.',
    } as WorkerOutput);
  }
};