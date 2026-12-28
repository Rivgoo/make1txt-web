import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconCheck,
  IconClipboard,
  IconCopy,
  IconAlertTriangle,
  IconFolder,
} from '@tabler/icons-react';
import { Modal } from '@/shared/ui/Modal/Modal';
import { Button } from '@/shared/ui/Button/Button';
import type { Profile } from '@/core/types/file.types';
import {
  ALL_RULE_CATEGORIES,
  type PortableRulesBundle,
  type RuleCategoryKey,
  type RuleImportStrategy,
} from '@/core/types/profile-migration.types';
import { parseAndValidateRulesBundle } from '@/core/services/ProfileMigrationService';
import { useFileStore } from '@/store/useFileStore';
import { useToast } from '@/shared/context/useToast';
import './RuleTransferModal.css';

export interface RuleTransferModalProps {
  isOpen: boolean;
  mode: 'copy' | 'paste';
  targetProfile: Profile | null; // null => current workspace
  onClose: () => void;
}

export function RuleTransferModal({
  isOpen,
  mode,
  targetProfile,
  onClose,
}: RuleTransferModalProps) {
  const { t } = useTranslation();

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const titleIcon =
    mode === 'copy' ? (
      <IconCopy size={20} color="var(--accent-primary)" />
    ) : (
      <IconClipboard size={20} color="var(--accent-primary)" />
    );

  return (
    <Modal
      isOpen={isOpen}
      maxWidth="540px"
      onClose={onClose}
      title={
        <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {titleIcon}
          {mode === 'copy'
            ? t('profiles.ruleTransfer.copyTitle')
            : t('profiles.ruleTransfer.pasteTitle')}
        </span>
      }
    >
      {isOpen && (
        <RuleTransferModalContent
          key={`${mode}-${targetProfile?.id ?? 'current'}`}
          mode={mode}
          targetProfile={targetProfile}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

interface ContentProps {
  mode: 'copy' | 'paste';
  targetProfile: Profile | null;
  onClose: () => void;
}

function RuleTransferModalContent({ mode, targetProfile, onClose }: ContentProps) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const {
    copyProfileRulesToClipboard,
    pasteRulesFromClipboard,
    localFilters,
    aiCompiledRuleSet,
    aiUserOverrides,
    rootHandle,
    nodes,
  } = useFileStore();

  const [selectedCategories, setSelectedCategories] = useState<RuleCategoryKey[]>(
    () => [...ALL_RULE_CATEGORIES],
  );
  const [strategy, setStrategy] = useState<RuleImportStrategy>('merge');
  const [jsonInput, setJsonInput] = useState('');
  const [clipboardBlocked, setClipboardBlocked] = useState<boolean>(
    () => mode === 'paste' && typeof navigator.clipboard?.readText !== 'function',
  );
  const [isSubmitting, setIsSubmitting] = useState(false);

  const currentRootName = useMemo(() => {
    if (rootHandle) return rootHandle.name;
    const rootNode = nodes.find((n) => n.depth === 0);
    return rootNode ? rootNode.relativePath : null;
  }, [rootHandle, nodes]);

  const contextName = targetProfile
    ? targetProfile.name
    : t('profiles.ruleTransfer.currentWorkspace');
  const contextRoot = targetProfile
    ? targetProfile.directoryName ?? null
    : currentRootName;

  useEffect(() => {
    if (mode !== 'paste' || !navigator.clipboard?.readText) return;

    let cancelled = false;
    navigator.clipboard
      .readText()
      .then((text) => {
        if (!cancelled && text) {
          setJsonInput(text);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setClipboardBlocked(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [mode]);

  const categoryCounts = useMemo(() => {
    if (targetProfile) {
      const f = targetProfile.localFilters;
      const aiRules =
        Object.keys(f.aiFilterState?.ruleMap ?? {}).length +
        Object.keys(f.aiFilterState?.userOverrides ?? {}).length;
      return {
        hiddenExts: f.hiddenExtensions?.length ?? 0,
        customPatterns: f.customPatterns?.length ?? 0,
        outputOverrides: Object.keys(f.outputModeOverrides ?? {}).length,
        optRules: f.optimizationRules?.length ?? 0,
        csLevel: f.defaultCSharpCompressionLevel ?? 'compact',
        csOverrides: Object.keys(f.csharpCompressionOverrides ?? {}).length,
        aiRules,
      };
    }
    const hiddenExts = Object.values(localFilters.extensions).filter((s) => !s.isActive).length;
    const aiRules =
      Object.keys(aiCompiledRuleSet?.ruleMap ?? {}).length +
      Object.keys(aiUserOverrides).length;
    return {
      hiddenExts,
      customPatterns: localFilters.customPatterns.length,
      outputOverrides: Object.keys(localFilters.outputModeOverrides ?? {}).length,
      optRules: localFilters.optimizationRules.length,
      csLevel: localFilters.defaultCSharpCompressionLevel ?? 'compact',
      csOverrides: Object.keys(localFilters.csharpCompressionOverrides ?? {}).length,
      aiRules,
    };
  }, [targetProfile, localFilters, aiCompiledRuleSet, aiUserOverrides]);

  const parsedBundleResult = useMemo((): {
    bundle: PortableRulesBundle | null;
    error: string | null;
  } => {
    if (mode !== 'paste' || !jsonInput.trim()) {
      return { bundle: null, error: null };
    }
    try {
      return { bundle: parseAndValidateRulesBundle(jsonInput), error: null };
    } catch (err) {
      return {
        bundle: null,
        error: err instanceof Error ? err.message : t('profiles.ruleTransfer.bundleInvalid'),
      };
    }
  }, [mode, jsonInput, t]);

  const toggleCategory = (cat: RuleCategoryKey) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  };

  const getCategoryTitle = (cat: RuleCategoryKey): string => {
    if (cat === 'aiFilterRules') {
      return t(
        'profiles.ruleTransfer.categories.aiFilterRules',
        'AI Context Filter Rules',
      );
    }
    return t(`profiles.ruleTransfer.categories.${cat}`);
  };

  const getCategoryDesc = (cat: RuleCategoryKey): string => {
    switch (cat) {
      case 'globalSettings':
        return t('profiles.ruleTransfer.categories.globalSettingsDesc');
      case 'extensions':
        return t('profiles.ruleTransfer.categories.extensionsDesc', {
          count: categoryCounts.hiddenExts,
        });
      case 'customPatterns':
        return t('profiles.ruleTransfer.categories.customPatternsDesc', {
          count: categoryCounts.customPatterns,
        });
      case 'outputModeOverrides':
        return t('profiles.ruleTransfer.categories.outputModeOverridesDesc', {
          count: categoryCounts.outputOverrides,
        });
      case 'optimizationRules':
        return t('profiles.ruleTransfer.categories.optimizationRulesDesc', {
          count: categoryCounts.optRules,
        });
      case 'csharpCompression':
        return t('profiles.ruleTransfer.categories.csharpCompressionDesc', {
          level: categoryCounts.csLevel.toUpperCase(),
          count: categoryCounts.csOverrides,
        });
      case 'viewAndTreeToggles':
        return t('profiles.ruleTransfer.categories.viewAndTreeTogglesDesc');
      case 'aiFilterRules':
        return t(
          'profiles.ruleTransfer.categories.aiFilterRulesDesc',
          '{{count}} rule(s) & override(s) (no API keys)',
          { count: categoryCounts.aiRules },
        );
    }
  };

  const handleCopy = async () => {
    if (selectedCategories.length === 0 || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await copyProfileRulesToClipboard(
        targetProfile ? targetProfile.id : 'current',
        selectedCategories,
      );
      showToast('success', t('common.copied'), t('profiles.ruleTransfer.copiedSuccess'));
      onClose();
    } catch {
      showToast('error', t('common.error'), t('profiles.ruleTransfer.copyError'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePaste = async () => {
    if (!parsedBundleResult.bundle || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const appliedCategories = await pasteRulesFromClipboard(
        targetProfile ? targetProfile.id : 'current',
        strategy,
        jsonInput,
      );
      showToast(
        'success',
        t('common.success'),
        t('profiles.ruleTransfer.pastedSuccess', {
          count: appliedCategories.length,
          strategy:
            strategy === 'merge'
              ? t('profiles.ruleTransfer.strategyMerge')
              : t('profiles.ruleTransfer.strategyReplace'),
        }),
      );
      onClose();
    } catch (err) {
      showToast(
        'error',
        t('common.error'),
        err instanceof Error ? err.message : t('profiles.ruleTransfer.bundleInvalid'),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="rtm-container">
      <div className="rtm-context-bar">
        <span className="rtm-context-label">
          {mode === 'copy'
            ? `${t('profiles.ruleTransfer.sourceLabel')}:`
            : `${t('profiles.ruleTransfer.targetLabel')}:`}
        </span>
        <span className="rtm-context-name">{contextName}</span>
        {contextRoot && (
          <span className="rtm-root-pill">
            <IconFolder size={12} /> {contextRoot}
          </span>
        )}
      </div>

      {mode === 'copy' ? (
        <>
          <div className="rtm-section-header">
            <span className="rtm-section-label">
              {t('profiles.ruleTransfer.selectCategories')}
            </span>
            <div className="rtm-quick-links">
              <button
                type="button"
                className="rtm-link-btn"
                onClick={() => setSelectedCategories([...ALL_RULE_CATEGORIES])}
              >
                {t('profiles.ruleTransfer.selectAll')}
              </button>
              <button
                type="button"
                className="rtm-link-btn"
                onClick={() => setSelectedCategories([])}
              >
                {t('profiles.ruleTransfer.selectNone')}
              </button>
            </div>
          </div>

          <div className="rtm-categories">
            {ALL_RULE_CATEGORIES.map((cat) => {
              const checked = selectedCategories.includes(cat);
              return (
                <label
                  key={cat}
                  className={`rtm-category-row ${checked ? 'rtm-category-row--checked' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleCategory(cat)}
                  />
                  <div className="rtm-category-text">
                    <span className="rtm-category-title">
                      {getCategoryTitle(cat)}
                    </span>
                    <span className="rtm-category-desc">{getCategoryDesc(cat)}</span>
                  </div>
                </label>
              );
            })}
          </div>
        </>
      ) : (
        <>
          {clipboardBlocked && !jsonInput && (
            <div className="rtm-status rtm-status--warn">
              <IconAlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>{t('profiles.ruleTransfer.clipboardUnavailable')}</span>
            </div>
          )}

          <textarea
            className="rtm-textarea"
            placeholder={t('profiles.ruleTransfer.clipboardPlaceholder')}
            value={jsonInput}
            onChange={(e) => setJsonInput(e.target.value)}
            spellCheck={false}
            aria-label={t('profiles.ruleTransfer.clipboardPlaceholder')}
          />

          {parsedBundleResult.error && (
            <div className="rtm-status rtm-status--error">
              <IconAlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>{parsedBundleResult.error}</span>
            </div>
          )}

          {parsedBundleResult.bundle && (
            <>
              <div className="rtm-status rtm-status--ok">
                <IconCheck size={16} style={{ flexShrink: 0 }} />
                <span>
                  {t('profiles.ruleTransfer.bundleDetected', {
                    count: parsedBundleResult.bundle.categories.length,
                    source:
                      parsedBundleResult.bundle.sourceProfileName ||
                      parsedBundleResult.bundle.sourceRootName ||
                      t('profiles.ruleTransfer.bundleUnknownSource'),
                  })}
                </span>
              </div>
              <div className="rtm-detected-chips">
                {parsedBundleResult.bundle.categories.map((cat) => (
                  <span key={cat} className="rtm-chip">
                    {getCategoryTitle(cat)}
                  </span>
                ))}
              </div>
            </>
          )}

          <div>
            <div className="rtm-section-label" style={{ marginBottom: '8px' }}>
              {t('profiles.ruleTransfer.strategyTitle')}
            </div>
            <div className="rtm-strategy-group" role="radiogroup">
              <label
                className={`rtm-strategy-card ${strategy === 'merge' ? 'rtm-strategy-card--active' : ''}`}
              >
                <input
                  type="radio"
                  name="rtm-strategy"
                  checked={strategy === 'merge'}
                  onChange={() => setStrategy('merge')}
                />
                <div>
                  <div className="rtm-strategy-title">
                    {t('profiles.ruleTransfer.strategyMerge')}
                  </div>
                  <div className="rtm-strategy-desc">
                    {t('profiles.ruleTransfer.strategyMergeDesc')}
                  </div>
                </div>
              </label>

              <label
                className={`rtm-strategy-card ${strategy === 'replace' ? 'rtm-strategy-card--active' : ''}`}
              >
                <input
                  type="radio"
                  name="rtm-strategy"
                  checked={strategy === 'replace'}
                  onChange={() => setStrategy('replace')}
                />
                <div>
                  <div className="rtm-strategy-title">
                    {t('profiles.ruleTransfer.strategyReplace')}
                  </div>
                  <div className="rtm-strategy-desc">
                    {t('profiles.ruleTransfer.strategyReplaceDesc')}
                  </div>
                </div>
              </label>
            </div>
          </div>
        </>
      )}

      <div className="rtm-footer">
        <Button variant="secondary" onClick={onClose} disabled={isSubmitting}>
          {t('common.cancel')}
        </Button>
        {mode === 'copy' ? (
          <Button
            variant="primary"
            onClick={handleCopy}
            disabled={selectedCategories.length === 0 || isSubmitting}
          >
            <IconCopy size={16} />
            {t('profiles.ruleTransfer.copyButton')}
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={handlePaste}
            disabled={!parsedBundleResult.bundle || isSubmitting}
          >
            <IconCheck size={16} />
            {t('profiles.ruleTransfer.pasteButton')}
          </Button>
        )}
      </div>
    </div>
  );
}