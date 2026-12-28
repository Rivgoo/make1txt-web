import type { GlobalSettings } from '@/core/types/file.types';
import { DEFAULT_GLOBAL_SETTINGS } from '../constants';

export function mergeGlobalSettings(
  incoming?: Partial<GlobalSettings> | null,
): GlobalSettings {
  if (!incoming) return { ...DEFAULT_GLOBAL_SETTINGS };

  return {
    ...DEFAULT_GLOBAL_SETTINGS,
    ...incoming,
    treeSymbols: {
      ...DEFAULT_GLOBAL_SETTINGS.treeSymbols,
      ...(incoming.treeSymbols ?? {}),
    },
    zipExport: {
      ...DEFAULT_GLOBAL_SETTINGS.zipExport,
      ...(incoming.zipExport ?? {}),
    },
  };
}

export function loadGlobalSettings(): GlobalSettings {
  if (typeof localStorage === 'undefined') {
    return DEFAULT_GLOBAL_SETTINGS;
  }
  const cached = localStorage.getItem('make1txt_globalSettings');
  if (!cached) return DEFAULT_GLOBAL_SETTINGS;

  try {
    return mergeGlobalSettings(JSON.parse(cached) as Partial<GlobalSettings>);
  } catch {
    return DEFAULT_GLOBAL_SETTINGS;
  }
}

export function saveGlobalSettings(settings: GlobalSettings): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem('make1txt_globalSettings', JSON.stringify(settings));
}