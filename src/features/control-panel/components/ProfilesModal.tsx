import { useState, useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconTrash,
  IconDeviceFloppy,
  IconSearch,
  IconClock,
  IconFolder,
  IconFolderOff,
  IconFolderSymlink,
  IconFileSettings,
  IconChevronLeft,
  IconChevronRight,
  IconChevronDown,
  IconChevronUp,
  IconAlertTriangle,
  IconArchiveFilled,
  IconSquareRoundedPlus,
  IconBookmarks,
  IconFileImport,
  IconDotsVertical,
  IconCopy,
  IconClipboard,
  IconEdit,
  IconLinkOff,
  IconDownload,
  IconUpload,
  IconLoader2,
  IconFilter,
  IconLock,
  IconCheck,
  IconX,
} from '@tabler/icons-react';
import { Modal } from '@/shared/ui/Modal/Modal';
import { Button } from '@/shared/ui/Button/Button';
import type { Profile } from '@/core/types/file.types';
import type { DirectoryHealthStatus } from '@/core/types/profile-migration.types';
import { useFileStore } from '@/store/useFileStore';
import { useToast } from '@/shared/context/useToast';
import { RuleTransferModal } from './RuleTransferModal';
import './ProfilesModal.css';

interface ProfilesModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const ITEMS_PER_PAGE = 5;

function downloadJsonFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ProfilesModal({ isOpen, onClose }: ProfilesModalProps) {
  const { t, i18n } = useTranslation();
  const [newProfileName, setNewProfileName] = useState('');
  const [saveDirectory, setSaveDirectory] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyProfileId, setBusyProfileId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'load' | 'relink' | 'migrate' | null>(null);

  // Overflow menu
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [menuOpenUp, setMenuOpenUp] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // Inline rename
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  // Rule transfer modal
  const [ruleTransferState, setRuleTransferState] = useState<{
    isOpen: boolean;
    mode: 'copy' | 'paste';
    targetProfile: Profile | null;
  }>({ isOpen: false, mode: 'copy', targetProfile: null });

  // Migration banner orphans toggle
  const [showOrphans, setShowOrphans] = useState(false);

  // Hidden import file input
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const {
    profiles,
    activeProfileId,
    profileHealthMap,
    lastMigrationReport,
    nodes,
    isLoading,
    saveCurrentProfile,
    deleteProfile,
    loadProfile,
    probeProfilesHealth,
    relinkProfileDirectory,
    migrateProfileDirectory,
    detachProfileDirectory,
    applyProfileRulesOnly,
    duplicateProfile,
    renameProfile,
    exportProfilesToJson,
    importProfilesFromJson,
    clearMigrationReport,
    pruneOrphanedRulesFromActive,
  } = useFileStore();
  const { showToast } = useToast();

  const hasOpenWorkspace = nodes.length > 0;

  const filteredProfiles = useMemo(() => {
    const q = searchQuery.toLowerCase();
    return profiles
      .filter((p) => p.name.toLowerCase().includes(q))
      .sort((a, b) => b.lastUsed - a.lastUsed);
  }, [profiles, searchQuery]);

  const totalPages = Math.ceil(filteredProfiles.length / ITEMS_PER_PAGE);
  const currentProfiles = useMemo(
    () =>
      filteredProfiles.slice(
        (currentPage - 1) * ITEMS_PER_PAGE,
        currentPage * ITEMS_PER_PAGE,
      ),
    [filteredProfiles, currentPage],
  );

  // Non-intrusive O(1) health probe when modal opens or visible page changes
  useEffect(() => {
    if (!isOpen || currentProfiles.length === 0) return;
    const ids = currentProfiles.map((p) => p.id);
    void probeProfilesHealth(ids);
  }, [isOpen, currentProfiles, probeProfilesHealth]);

  const handleClose = () => {
    setOpenMenuId(null);
    setEditingProfileId(null);
    setConfirmDeleteId(null);
    setShowOrphans(false);
    onClose();
  };

  // Autofocus inline rename input
  useEffect(() => {
    if (editingProfileId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingProfileId]);

  // Close overflow menu on outside click or Escape, restoring focus on Escape
  useEffect(() => {
    if (!openMenuId) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenuId(null);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        const trigger = menuTriggerRefs.current[openMenuId];
        setOpenMenuId(null);
        trigger?.focus();
        return;
      }

      if (
        e.key === 'ArrowDown' ||
        e.key === 'ArrowUp' ||
        e.key === 'Home' ||
        e.key === 'End'
      ) {
        const menuEl = menuContainerRef.current?.querySelector('[role="menu"]');
        if (!menuEl) return;
        const items = Array.from(
          menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
        );
        if (items.length === 0) return;

        e.preventDefault();
        const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
        let nextIndex = 0;
        if (e.key === 'Home') {
          nextIndex = 0;
        } else if (e.key === 'End') {
          nextIndex = items.length - 1;
        } else if (e.key === 'ArrowDown') {
          nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
        } else {
          nextIndex = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
        }
        items[nextIndex].focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuId]);

  const getEffectiveHealth = (profile: Profile): DirectoryHealthStatus => {
    if (!profile.directoryHandle) return 'unbound';
    return profileHealthMap[profile.id]?.status ?? 'needs-permission';
  };

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
    setCurrentPage(1);
    setOpenMenuId(null);
  };

  const handleSave = async () => {
    if (!newProfileName.trim() || isLoading) return;
    try {
      await saveCurrentProfile(newProfileName.trim(), saveDirectory);
      setNewProfileName('');
      setSearchQuery('');
      setCurrentPage(1);
      showToast('success', t('common.success'), t('profiles.savedSuccess'));
    } catch {
      showToast('error', t('common.error'), t('profiles.saveError'));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteProfile(id);
      setConfirmDeleteId(null);
      const newTotalPages = Math.ceil((filteredProfiles.length - 1) / ITEMS_PER_PAGE);
      if (currentPage > newTotalPages && newTotalPages > 0) {
        setCurrentPage(newTotalPages);
      }
      showToast('success', t('common.success'), t('profiles.deletedSuccess'));
    } catch {
      showToast('error', t('common.error'), t('profiles.deleteError'));
    }
  };

  const handleLoad = async (profile: Profile) => {
    if (isLoading || busyProfileId) {
      showToast('warning', t('common.wait'), t('browser.alreadyLoading'));
      return;
    }

    setBusyProfileId(profile.id);
    setBusyAction('load');
    setOpenMenuId(null);

    try {
      await loadProfile(profile);
      handleClose();
      if (profile.directoryHandle) {
        showToast('success', t('common.success'), t('profiles.loadedWithDir'));
      } else {
        showToast('info', t('common.info'), t('profiles.loadedSettingsOnly'));
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      if (msg === 'DIR_NOT_FOUND') {
        showToast(
          'warning',
          t('common.warning'),
          t('profiles.dirNotFoundError', { name: profile.directoryName ?? profile.name }),
        );
      } else if (msg === 'NO_PERMISSION') {
        showToast('error', t('common.error'), t('browser.noPermission'));
      } else if (msg === 'CANCELLED') {
        showToast('warning', t('common.warning'), t('browser.scanCancelled'));
      } else if (msg === 'ALREADY_LOADING') {
        showToast('warning', t('common.wait'), t('browser.alreadyLoading'));
      } else {
        showToast('warning', t('common.warning'), msg || t('profiles.saveError'));
      }
      // Keep ProfilesModal OPEN on failure so the user can relink directly
    } finally {
      setBusyProfileId(null);
      setBusyAction(null);
    }
  };

  const handleRelinkOrMigrate = async (
    profile: Profile,
    mode: 'relink' | 'migrate',
  ) => {
    if (isLoading || busyProfileId) return;

    setBusyProfileId(profile.id);
    setBusyAction(mode);
    setOpenMenuId(null);

    try {
      const shouldLoad =
        mode === 'relink' ? true : activeProfileId === profile.id || !profile.directoryHandle;
      const report =
        mode === 'relink'
          ? await relinkProfileDirectory(profile.id, shouldLoad)
          : await migrateProfileDirectory(profile.id, shouldLoad);

      const updated = useFileStore.getState().profiles.find((p) => p.id === profile.id);
      const newName = report?.newRootName ?? updated?.directoryName ?? '';

      if (mode === 'relink') {
        showToast(
          'success',
          t('common.success'),
          t('profiles.relinkSuccess', { name: newName }),
        );
      } else if (report && report.matchedPaths.length + report.orphanedPaths.length > 0) {
        const total = report.matchedPaths.length + report.orphanedPaths.length;
        showToast(
          report.orphanedPaths.length > 0 ? 'warning' : 'success',
          t('common.success'),
          t('profiles.migratedSuccess', {
            name: newName,
            matched: report.matchedPaths.length,
            total,
          }),
        );
      } else {
        showToast(
          'success',
          t('common.success'),
          t('profiles.migratedSuccessNoRules', { name: newName }),
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      if (msg === 'CANCELLED') {
        return;
      }
      if (msg === 'NO_PERMISSION') {
        showToast('error', t('common.error'), t('browser.noPermission'));
      } else if (msg === 'DIR_NOT_FOUND') {
        showToast('error', t('common.error'), t('profiles.healthMissing'));
      } else {
        showToast('error', t('common.error'), msg || t('profiles.saveError'));
      }
    } finally {
      setBusyProfileId(null);
      setBusyAction(null);
    }
  };

  const handleApplyRulesOnly = (profile: Profile) => {
    setOpenMenuId(null);
    const report = applyProfileRulesOnly(profile, 'replace');
    if (report && report.orphanedPaths.length > 0) {
      const total = report.matchedPaths.length + report.orphanedPaths.length;
      showToast(
        'warning',
        t('common.warning'),
        t('profiles.migratedSuccess', {
          name: report.newRootName,
          matched: report.matchedPaths.length,
          total,
        }),
      );
    } else {
      showToast(
        'success',
        t('common.success'),
        t('profiles.rulesAppliedSuccess', { name: profile.name }),
      );
    }
  };

  const handleToggleMenu = (e: React.MouseEvent<HTMLButtonElement>, profileId: string) => {
    e.stopPropagation();
    if (openMenuId === profileId) {
      setOpenMenuId(null);
      return;
    }
    const triggerEl = e.currentTarget;
    const rect = triggerEl.getBoundingClientRect();
    const modalBody = triggerEl.closest('.modal-body');
    const bottomBoundary = modalBody
      ? Math.min(window.innerHeight, modalBody.getBoundingClientRect().bottom)
      : window.innerHeight;
    setMenuOpenUp(bottomBoundary - rect.bottom < 260);
    setOpenMenuId(profileId);
  };

  const handleDuplicate = async (profile: Profile, includeDir: boolean) => {
    setOpenMenuId(null);
    try {
      const copy = await duplicateProfile(profile.id, undefined, includeDir);
      showToast(
        'success',
        t('common.success'),
        t('profiles.duplicatedSuccess', { name: copy.name }),
      );
    } catch {
      showToast('error', t('common.error'), t('profiles.saveError'));
    }
  };

  const handleStartRename = (profile: Profile) => {
    setOpenMenuId(null);
    setEditingProfileId(profile.id);
    setEditingName(profile.name);
  };

  const handleCommitRename = async (profile: Profile) => {
    const trimmed = editingName.trim();
    setEditingProfileId(null);
    if (!trimmed || trimmed === profile.name) return;
    try {
      await renameProfile(profile.id, trimmed);
      showToast('success', t('common.success'), t('profiles.renamedSuccess'));
    } catch {
      showToast('error', t('common.error'), t('profiles.saveError'));
    }
  };

  const handleDetach = async (profile: Profile) => {
    setOpenMenuId(null);
    try {
      await detachProfileDirectory(profile.id);
      showToast('info', t('common.info'), t('profiles.detachedSuccess'));
    } catch {
      showToast('error', t('common.error'), t('profiles.saveError'));
    }
  };

  const handleExportOne = (profile: Profile) => {
    setOpenMenuId(null);
    const json = exportProfilesToJson([profile.id]);
    const safeName = profile.name.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'profile';
    downloadJsonFile(`make1txt-profile-${safeName}.json`, json);
    showToast('success', t('common.success'), t('profiles.exportSuccess'));
  };

  const handleExportAll = () => {
    if (profiles.length === 0) return;
    const json = exportProfilesToJson();
    const dateTag = new Date().toISOString().slice(0, 10);
    downloadJsonFile(`make1txt-profiles-${dateTag}.json`, json);
    showToast('success', t('common.success'), t('profiles.exportSuccess'));
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const count = await importProfilesFromJson(text);
      setCurrentPage(1);
      showToast(
        'success',
        t('common.success'),
        t('profiles.importSuccess', { count }),
      );
    } catch (err) {
      showToast(
        'error',
        t('common.error'),
        err instanceof Error ? err.message : t('profiles.importError'),
      );
    }
  };

  const handleCleanupOrphans = () => {
    const count = lastMigrationReport?.orphanedPaths.length ?? 0;
    pruneOrphanedRulesFromActive();
    setShowOrphans(false);
    showToast('success', t('common.success'), t('profiles.orphansCleaned', { count }));
  };

  const formatDate = (timestamp: number) => {
    const locale = i18n.language?.startsWith('uk') ? 'uk-UA' : 'en-US';
    return new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(timestamp));
  };

  const totalMigrationRules = lastMigrationReport
    ? lastMigrationReport.matchedPaths.length + lastMigrationReport.orphanedPaths.length
    : 0;
  const migrationPercent = Math.round((lastMigrationReport?.compatibilityRatio ?? 1) * 100);

  return (
    <>
      <Modal
        isOpen={isOpen}
        title={
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <IconArchiveFilled size={22} color="var(--accent-primary)" /> {t('profiles.title')}
          </span>
        }
        maxWidth="790px"
        onClose={handleClose}
      >
        <div className="pm-creator">
          <h4 className="pm-section-title">
            <IconSquareRoundedPlus size={19} color="var(--accent-primary)" />
            {t('profiles.createTitle')}
          </h4>
          <div className="pm-creator-row">
            <input
              className="pm-input"
              placeholder={t('profiles.namePlaceholder')}
              value={newProfileName}
              onChange={(e) => setNewProfileName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSave()}
              disabled={isLoading}
            />
            <Button onClick={handleSave} disabled={!newProfileName.trim() || isLoading}>
              <IconDeviceFloppy size={18} /> {t('common.save')}
            </Button>
          </div>
          <label className="pm-checkbox-label">
            <input
              type="checkbox"
              checked={saveDirectory}
              onChange={(e) => setSaveDirectory(e.target.checked)}
              disabled={isLoading}
            />
            {t('profiles.saveWithDir')}
          </label>
        </div>

        {lastMigrationReport && totalMigrationRules > 0 && (
          <div
            className={`pm-migration-banner ${
              lastMigrationReport.orphanedPaths.length === 0
                ? 'pm-migration-banner--perfect'
                : ''
            }`}
          >
            <div className="pm-migration-top">
              <div className="pm-migration-title">
                {lastMigrationReport.orphanedPaths.length === 0 ? (
                  <IconCheck size={18} color="var(--success)" />
                ) : (
                  <IconAlertTriangle size={18} color="var(--warning)" />
                )}
                <span>
                  {lastMigrationReport.oldRootName
                    ? t('profiles.migrationReportTitle', {
                        oldRoot: lastMigrationReport.oldRootName,
                        newRoot: lastMigrationReport.newRootName,
                      })
                    : t('profiles.migrationReportTitleNew', {
                        newRoot: lastMigrationReport.newRootName,
                      })}
                </span>
              </div>
              <button
                type="button"
                className="pm-tool-btn"
                onClick={clearMigrationReport}
                aria-label={t('profiles.dismiss')}
              >
                <IconX size={14} /> {t('profiles.dismiss')}
              </button>
            </div>

            <div className="pm-migration-stats">
              <span>
                {t('profiles.migrationReportStats', {
                  matched: lastMigrationReport.matchedPaths.length,
                  total: totalMigrationRules,
                })}{' '}
                ({migrationPercent}%)
              </span>
              {lastMigrationReport.orphanedPaths.length > 0 && (
                <span style={{ color: 'var(--warning)' }}>
                  {t('profiles.migrationReportOrphans', {
                    count: lastMigrationReport.orphanedPaths.length,
                  })}
                </span>
              )}
            </div>

            <div className="pm-migration-bar">
              <div
                className="pm-migration-bar-fill"
                style={{ width: `${migrationPercent}%` }}
              />
            </div>

            {lastMigrationReport.orphanedPaths.length > 0 && (
              <>
                <div className="pm-migration-actions">
                  <Button
                    variant="secondary"
                    className="pm-compact-btn"
                    onClick={() => setShowOrphans((v) => !v)}
                  >
                    {showOrphans ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
                    {showOrphans ? t('profiles.hideOrphans') : t('profiles.showOrphans')}
                  </Button>
                  <Button
                    variant="danger"
                    className="pm-compact-btn"
                    onClick={handleCleanupOrphans}
                  >
                    <IconTrash size={14} /> {t('profiles.cleanupOrphans')}
                  </Button>
                </div>
                {showOrphans && (
                  <div className="pm-migration-orphans-list">
                    {lastMigrationReport.orphanedPaths.map((p) => (
                      <div key={p}>{p}</div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        <div className="pm-list-section">
          <div className="pm-list-header">
            <h4 className="pm-section-title">
              <IconBookmarks size={19} color="var(--accent-primary)" />
              {t('profiles.savedList')}
            </h4>

            <div className="pm-header-tools">
              <button
                type="button"
                className="pm-tool-btn"
                onClick={() =>
                  setRuleTransferState({ isOpen: true, mode: 'paste', targetProfile: null })
                }
                disabled={isLoading}
                data-tooltip={t('profiles.pasteRulesHeaderTooltip')}
                data-tooltip-pos="top"
              >
                <IconClipboard size={15} /> {t('profiles.pasteRulesHeader')}
              </button>

              <button
                type="button"
                className="pm-tool-btn"
                onClick={() => importInputRef.current?.click()}
                disabled={isLoading}
                data-tooltip={t('profiles.importAllTooltip')}
                data-tooltip-pos="top"
              >
                <IconUpload size={15} /> {t('profiles.importAll')}
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                className="pm-hidden-input"
                onChange={handleImportFile}
              />

              <button
                type="button"
                className="pm-tool-btn"
                onClick={handleExportAll}
                disabled={profiles.length === 0}
                data-tooltip={t('profiles.exportAllTooltip')}
                data-tooltip-pos="top"
              >
                <IconDownload size={15} /> {t('profiles.exportAll')}
              </button>

              {profiles.length > 0 && (
                <div className="pm-search-wrapper">
                  <IconSearch size={15} className="pm-search-icon" />
                  <input
                    className="pm-search-input"
                    placeholder={t('common.search')}
                    value={searchQuery}
                    onChange={handleSearchChange}
                  />
                </div>
              )}
            </div>
          </div>

          <div className="pm-list">
            {profiles.length === 0 ? (
              <div className="pm-empty">{t('profiles.emptyList')}</div>
            ) : currentProfiles.length === 0 ? (
              <div className="pm-empty">
                {t('profiles.emptySearch').replace('{{query}}', searchQuery)}
              </div>
            ) : (
              currentProfiles.map((p) => {
                const health = getEffectiveHealth(p);
                const isBroken = health === 'missing' || health === 'denied';
                const isActive = activeProfileId === p.id;
                const isBusy = busyProfileId === p.id;
                const isMenuOpen = openMenuId === p.id;
                const isEditing = editingProfileId === p.id;

                return (
                  <div
                    key={p.id}
                    className={[
                      'pm-item',
                      confirmDeleteId === p.id ? 'pm-item--delete' : '',
                      health === 'missing' ? 'pm-item--missing' : '',
                      health === 'denied' ? 'pm-item--denied' : '',
                      isActive && !isBroken ? 'pm-item--active' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    {confirmDeleteId === p.id ? (
                      <div className="pm-confirm-delete">
                        <IconAlertTriangle size={22} color="var(--danger)" />
                        <span>
                          {t('profiles.deleteConfirmText')} <strong>{p.name}</strong>?
                        </span>
                        <div className="pm-confirm-actions">
                          <Button variant="danger" onClick={() => handleDelete(p.id)}>
                            {t('common.yesDelete')}
                          </Button>
                          <Button
                            variant="secondary"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            {t('common.cancel')}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="pm-item-main">
                          <div className="pm-item-content">
                            <div
                              className={[
                                'pm-item-icon',
                                health === 'healthy' ? 'pm-item-icon--healthy' : '',
                                health === 'missing' ? 'pm-item-icon--missing' : '',
                                health === 'denied' ? 'pm-item-icon--denied' : '',
                                health === 'unbound' ? 'pm-item-icon--settings' : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                            >
                              {health === 'missing' ? (
                                <IconFolderOff size={22} />
                              ) : health === 'denied' ? (
                                <IconLock size={21} />
                              ) : health === 'unbound' ? (
                                <IconFileSettings size={22} />
                              ) : (
                                <IconFolder size={22} />
                              )}
                            </div>

                            <div className="pm-item-info">
                              <div className="pm-item-title-row">
                                {isEditing ? (
                                  <input
                                    ref={renameInputRef}
                                    className="pm-rename-input"
                                    value={editingName}
                                    onChange={(e) => setEditingName(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        void handleCommitRename(p);
                                      } else if (e.key === 'Escape') {
                                        e.stopPropagation();
                                        setEditingProfileId(null);
                                      }
                                    }}
                                    onBlur={() => void handleCommitRename(p)}
                                  />
                                ) : (
                                  <span className="pm-item-name" title={p.name}>
                                    {p.name}
                                  </span>
                                )}
                                {isActive && (
                                  <span className="pm-active-pill">
                                    {t('profiles.activeBadge')}
                                  </span>
                                )}
                              </div>

                              <div className="pm-item-meta">
                                {health === 'healthy' && (
                                  <span
                                    className="pm-badge pm-badge--healthy"
                                    title={t('profiles.healthHealthy')}
                                  >
                                    <span className="pm-health-dot" />
                                    {t('profiles.healthHealthy')}: {p.directoryName}
                                  </span>
                                )}
                                {health === 'needs-permission' && (
                                  <span
                                    className="pm-badge"
                                    title={t('profiles.healthNeedsPermission')}
                                  >
                                    <IconFolder size={13} /> {p.directoryName}
                                  </span>
                                )}
                                {health === 'missing' && (
                                  <span className="pm-badge pm-badge--missing">
                                    <IconFolderOff size={13} />
                                    {t('profiles.healthMissing')}: {p.directoryName}
                                  </span>
                                )}
                                {health === 'denied' && (
                                  <span className="pm-badge pm-badge--denied">
                                    <IconLock size={13} />
                                    {t('profiles.healthDenied')}: {p.directoryName}
                                  </span>
                                )}
                                {health === 'unbound' && (
                                  <>
                                    <span className="pm-badge pm-badge--settings">
                                      <IconFileSettings size={13} />{' '}
                                      {t('profiles.settingsOnly')}
                                    </span>
                                    {p.directoryName && (
                                      <span className="pm-badge pm-badge--origin">
                                        {t('profiles.originallyFrom', {
                                          name: p.directoryName,
                                        })}
                                      </span>
                                    )}
                                  </>
                                )}
                                <span className="pm-meta-text">
                                  <IconClock size={13} /> {formatDate(p.lastUsed)}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="pm-item-actions">
                            {isBroken ? (
                              <Button
                                variant="primary"
                                className={`pm-relink-btn ${
                                  health === 'denied' ? 'pm-relink-btn--denied' : ''
                                }`}
                                onClick={() => void handleRelinkOrMigrate(p, 'relink')}
                                disabled={isLoading || isBusy}
                              >
                                {isBusy && busyAction === 'relink' ? (
                                  <IconLoader2 size={16} className="pm-spin" />
                                ) : (
                                  <IconFolderSymlink size={16} />
                                )}
                                {t('profiles.relinkFolder')}
                              </Button>
                            ) : (
                              <Button
                                variant="primary"
                                className="pm-load-btn"
                                onClick={() => void handleLoad(p)}
                                disabled={isLoading || isBusy}
                              >
                                {isBusy && busyAction === 'load' ? (
                                  <IconLoader2 size={16} className="pm-spin" />
                                ) : (
                                  <IconFileImport size={16} />
                                )}
                                {health === 'unbound'
                                  ? t('profiles.apply')
                                  : t('profiles.load')}
                              </Button>
                            )}

                            {!isBroken && (
                              <button
                                type="button"
                                className="pm-btn-icon"
                                onClick={() => void handleRelinkOrMigrate(p, 'migrate')}
                                disabled={isLoading || isBusy}
                                data-tooltip={
                                  health === 'unbound'
                                    ? t('profiles.bindFolder')
                                    : t('profiles.changeFolder')
                                }
                                data-tooltip-pos="top"
                                aria-label={
                                  health === 'unbound'
                                    ? t('profiles.bindFolder')
                                    : t('profiles.changeFolder')
                                }
                              >
                                {isBusy && busyAction === 'migrate' ? (
                                  <IconLoader2 size={16} className="pm-spin" />
                                ) : (
                                  <IconFolderSymlink size={17} />
                                )}
                              </button>
                            )}

                            {hasOpenWorkspace && p.directoryHandle && (
                              <button
                                type="button"
                                className="pm-btn-icon"
                                onClick={() => handleApplyRulesOnly(p)}
                                disabled={isLoading || isBusy}
                                data-tooltip={t('profiles.applyRulesOnlyTooltip')}
                                data-tooltip-pos="top"
                                aria-label={t('profiles.applyRulesOnly')}
                              >
                                <IconFilter size={17} />
                              </button>
                            )}

                            <div
                              className="pm-menu-anchor"
                              ref={isMenuOpen ? menuContainerRef : null}
                            >
                              <button
                                ref={(el) => {
                                  menuTriggerRefs.current[p.id] = el;
                                }}
                                type="button"
                                className="pm-btn-icon"
                                aria-haspopup="menu"
                                aria-expanded={isMenuOpen}
                                aria-label={t('profiles.moreActions')}
                                onClick={(e) => handleToggleMenu(e, p.id)}
                                disabled={isBusy}
                              >
                                <IconDotsVertical size={17} />
                              </button>

                              {isMenuOpen && (
                                <div
                                  role="menu"
                                  className={`pm-dropdown-menu ${
                                    menuOpenUp ? 'pm-dropdown-menu--up' : ''
                                  }`}
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="pm-dropdown-item"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      setRuleTransferState({
                                        isOpen: true,
                                        mode: 'copy',
                                        targetProfile: p,
                                      });
                                    }}
                                  >
                                    <IconCopy size={15} /> {t('profiles.copyRulesMenu')}
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="pm-dropdown-item"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      setRuleTransferState({
                                        isOpen: true,
                                        mode: 'paste',
                                        targetProfile: p,
                                      });
                                    }}
                                  >
                                    <IconClipboard size={15} /> {t('profiles.pasteRulesMenu')}
                                  </button>
                                  <hr className="pm-dropdown-sep" aria-hidden="true" />
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="pm-dropdown-item"
                                    onClick={() => void handleDuplicate(p, true)}
                                  >
                                    <IconCopy size={15} /> {t('profiles.duplicateProfile')}
                                  </button>
                                  {p.directoryHandle && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="pm-dropdown-item"
                                      onClick={() => void handleDuplicate(p, false)}
                                    >
                                      <IconFileSettings size={15} />{' '}
                                      {t('profiles.duplicateAsTemplate')}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="pm-dropdown-item"
                                    onClick={() => handleStartRename(p)}
                                  >
                                    <IconEdit size={15} /> {t('profiles.renameProfile')}
                                  </button>
                                  {p.directoryHandle && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="pm-dropdown-item"
                                      onClick={() => void handleDetach(p)}
                                    >
                                      <IconLinkOff size={15} /> {t('profiles.detachFolder')}
                                    </button>
                                  )}
                                  <hr className="pm-dropdown-sep" aria-hidden="true" />
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="pm-dropdown-item"
                                    onClick={() => handleExportOne(p)}
                                  >
                                    <IconDownload size={15} /> {t('profiles.exportProfile')}
                                  </button>
                                </div>
                              )}
                            </div>

                            <button
                              type="button"
                              className="pm-btn-icon-danger"
                              onClick={() => setConfirmDeleteId(p.id)}
                              disabled={isLoading || isBusy}
                              aria-label={t('common.delete')}
                            >
                              <IconTrash size={18} />
                            </button>
                          </div>
                        </div>

                        {isBroken && (
                          <div
                            className={`pm-recovery-hint ${
                              health === 'denied' ? 'pm-recovery-hint--denied' : ''
                            }`}
                          >
                            <IconAlertTriangle size={15} style={{ flexShrink: 0 }} />
                            <span>
                              {health === 'missing'
                                ? t('profiles.relinkHint', {
                                    name: p.directoryName ?? p.name,
                                  })
                                : t('profiles.relinkAccessDeniedHint', {
                                    name: p.directoryName ?? p.name,
                                  })}
                            </span>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {totalPages > 1 && (
            <div className="pm-pagination">
              <button
                type="button"
                className="pm-page-btn"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage((prev) => prev - 1)}
              >
                <IconChevronLeft size={20} />
              </button>
              <span className="pm-page-info">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                className="pm-page-btn"
                disabled={currentPage === totalPages}
                onClick={() => setCurrentPage((prev) => prev + 1)}
              >
                <IconChevronRight size={20} />
              </button>
            </div>
          )}
        </div>
      </Modal>

      <RuleTransferModal
        isOpen={ruleTransferState.isOpen}
        mode={ruleTransferState.mode}
        targetProfile={ruleTransferState.targetProfile}
        onClose={() =>
          setRuleTransferState((prev) => ({ ...prev, isOpen: false }))
        }
      />
    </>
  );
}
