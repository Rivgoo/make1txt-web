import type { StateCreator } from 'zustand';
import type { FileStore, SettingsSlice } from '../store.types';
import { loadGlobalSettings, saveGlobalSettings } from '../helpers/settings.helper';
import { buildExtMap, computeNodes } from '../helpers/node.helper';
import { DEFAULT_GLOBAL_SETTINGS } from '../constants';

export const createSettingsSlice: StateCreator<FileStore, [], [], SettingsSlice> = (set, get) => ({
  globalSettings: loadGlobalSettings(),

  updateGlobalSettings: (newSettings) => {
    set((state) => {
      const prevSettings = state.globalSettings;
      const updatedSettings = { ...prevSettings, ...newSettings };
      saveGlobalSettings(updatedSettings);

      const newExtMap = buildExtMap(
        state.nodes,
        updatedSettings,
        state.localFilters.extensions,
        state.sourceMode,
      );
      const newFilters = { ...state.localFilters, extensions: newExtMap };
      const tempState = { ...state, globalSettings: updatedSettings, localFilters: newFilters };

      const relaxedPruning =
        state.rootHandle !== null &&
        state.prunedScanEntries.length > 0 &&
        ((prevSettings.pruneIgnoredOnRead && !updatedSettings.pruneIgnoredOnRead) ||
          (prevSettings.useGitignore && !updatedSettings.useGitignore) ||
          updatedSettings.ignoredPaths.some((p) => !prevSettings.ignoredPaths.includes(p)) === false &&
            prevSettings.ignoredPaths.some((p) => !updatedSettings.ignoredPaths.includes(p)) ||
          prevSettings.ignoredExtensions.some((e) => !updatedSettings.ignoredExtensions.includes(e)));

      return {
        globalSettings: updatedSettings,
        localFilters: newFilters,
        needsRescanForFilterChanges: state.needsRescanForFilterChanges || relaxedPruning,
        nodes: computeNodes(tempState),
      };
    });
    get().evaluateTokenization();
  },

  resetGlobalSettings: () => {
    set((state) => {
      const prevSettings = state.globalSettings;
      saveGlobalSettings(DEFAULT_GLOBAL_SETTINGS);

      const newExtMap = buildExtMap(
        state.nodes,
        DEFAULT_GLOBAL_SETTINGS,
        state.localFilters.extensions,
        state.sourceMode,
      );
      const newFilters = { ...state.localFilters, extensions: newExtMap };
      const tempState = {
        ...state,
        globalSettings: DEFAULT_GLOBAL_SETTINGS,
        localFilters: newFilters,
      };

      const relaxedPruning =
        state.rootHandle !== null &&
        state.prunedScanEntries.length > 0 &&
        ((prevSettings.pruneIgnoredOnRead && !DEFAULT_GLOBAL_SETTINGS.pruneIgnoredOnRead) ||
          (prevSettings.useGitignore && !DEFAULT_GLOBAL_SETTINGS.useGitignore) ||
          prevSettings.ignoredPaths.some(
            (p) => !DEFAULT_GLOBAL_SETTINGS.ignoredPaths.includes(p),
          ));

      return {
        globalSettings: DEFAULT_GLOBAL_SETTINGS,
        localFilters: newFilters,
        needsRescanForFilterChanges: state.needsRescanForFilterChanges || relaxedPruning,
        nodes: computeNodes(tempState),
      };
    });
    get().evaluateTokenization();
  },
});