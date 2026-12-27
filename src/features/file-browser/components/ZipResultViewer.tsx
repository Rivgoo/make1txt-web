import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { unzipSync, strFromU8 } from 'fflate';
import {
  IconCopy, IconDownload, IconChevronUp, IconChevronDown,
  IconSettings, IconFileText, IconFolder, IconWeight,
  IconFileZip, IconFiles, IconWand, IconSearch,
  IconAlertTriangle, IconBinaryTree, IconFileCode, IconBan,
  IconCheck
} from '@tabler/icons-react';
import { useFileStore } from '@/store/useFileStore';
import { Button } from '@/shared/ui/Button/Button';
import { VirtualList } from '@/shared/ui/VirtualList/VirtualList';
import { useToast } from '@/shared/context/useToast';
import { formatFileSize } from '@/core/utils/stats.utils';
import {
  ensureFileExtension,
  evaluateFileName,
  executeBlobDownload,
} from '@/core/utils/export.utils';
import { CSHARP_LEVEL_SHORT_LABELS } from '@/core/constants/csharp-compression.constants';
import type { ZipManifestEntry } from '@/core/types/zip-export.types';
import './ResultViewer.css';
import './ZipResultViewer.css';

const MAX_INLINE_UNZIP_BYTES = 50 * 1024 * 1024; // 50 MB guard for instant browser preview
const MAX_ENTRY_PREVIEW_CHARS = 500_000;

type EntryFilter = 'all' | 'optimized' | 'skipped';

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.cssText =
    'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) throw new Error('Copy failed');
}

export function ZipResultViewer() {
  const { t } = useTranslation();
  const {
    generatedZip,
    globalSettings,
    sessionFileName,
    setSessionFileName,
    rootHandle,
    syncProjectName,
  } = useFileStore();
  const { showToast } = useToast();

  const [isDownloading, setIsDownloading] = useState(false);
  const [isCopying, setIsCopying] = useState(false);
  const [copiedEntryPath, setCopiedEntryPath] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [entryFilter, setEntryFilter] = useState<EntryFilter>('all');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);
  const [isExportPanelOpen, setIsExportPanelOpen] = useState(() => {
    return localStorage.getItem('make1txt_exportPanelOpen') === 'true';
  });

  // Lazily cached unzipped map per generated Blob instance
  const unzippedCacheRef = useRef<{ blob: Blob; files: Record<string, Uint8Array> } | null>(null);

  const manifest = generatedZip?.manifest ?? null;
  const blob = generatedZip?.blob ?? null;

  // Derive the active entry without resetting state synchronously in an effect
  const activeSelectedPath = useMemo(() => {
    if (!manifest || manifest.entries.length === 0) return null;
    if (selectedPath && manifest.entries.some((e) => e.archivePath === selectedPath)) {
      return selectedPath;
    }
    const defaultEntry =
      manifest.entries.find((e) => e.kind === 'structure') ?? manifest.entries[0];
    return defaultEntry.archivePath;
  }, [manifest, selectedPath]);

  const baseFileName = useMemo(() => {
    if (!manifest) return 'archive.zip';
    return evaluateFileName(
      globalSettings.fileNameTemplate,
      {
        folder: rootHandle?.name || syncProjectName || 'project',
        filesCount: manifest.totalFiles,
        sizeBytes: manifest.archiveSizeBytes,
      },
      'zip',
    );
  }, [globalSettings.fileNameTemplate, rootHandle?.name, syncProjectName, manifest]);

  useEffect(() => {
    if (!sessionFileName && manifest) {
      setSessionFileName(baseFileName);
    }
  }, [baseFileName, sessionFileName, manifest, setSessionFileName]);

  const finalFileName = sessionFileName || baseFileName;

  const filteredEntries = useMemo(() => {
    if (!manifest) return [];
    const q = searchQuery.trim().toLowerCase();
    return manifest.entries.filter((entry) => {
      if (entryFilter === 'optimized' && !entry.isOptimized) return false;
      if (entryFilter === 'skipped' && entry.kind !== 'skipped') return false;
      if (q && !entry.archivePath.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [manifest, searchQuery, entryFilter]);

  const selectedEntry: ZipManifestEntry | null = useMemo(() => {
    if (!manifest || !activeSelectedPath) return null;
    return manifest.entries.find((e) => e.archivePath === activeSelectedPath) ?? null;
  }, [manifest, activeSelectedPath]);

  // Load selected entry preview from manifest.structureText or lazy unzipSync cache
  useEffect(() => {
    let cancelled = false;

    const loadPreview = async () => {
      if (!selectedEntry || !manifest || !blob) {
        setPreviewText(null);
        setPreviewNotice(null);
        return;
      }

      if (selectedEntry.kind === 'structure') {
        setPreviewText(manifest.structureText ?? '');
        setPreviewNotice(null);
        return;
      }

      if (selectedEntry.kind === 'skipped') {
        setPreviewText(null);
        setPreviewNotice(
          selectedEntry.skippedReason === 'size-limit'
            ? t('zip.entrySkippedSize', { size: formatFileSize(selectedEntry.rawBytes) })
            : t('zip.entrySkippedError'),
        );
        return;
      }

      if (selectedEntry.isBinary) {
        setPreviewText(null);
        setPreviewNotice(
          t('zip.entryBinaryNotice', {
            size: formatFileSize(selectedEntry.processedBytes),
            method: selectedEntry.compressionMethod,
          }),
        );
        return;
      }

      if (manifest.archiveSizeBytes > MAX_INLINE_UNZIP_BYTES) {
        setPreviewText(null);
        setPreviewNotice(t('zip.archiveTooLargePreview'));
        return;
      }

      try {
        if (!unzippedCacheRef.current || unzippedCacheRef.current.blob !== blob) {
          const buf = new Uint8Array(await blob.arrayBuffer());
          const files = unzipSync(buf);
          unzippedCacheRef.current = { blob, files };
        }
        if (cancelled) return;

        const raw = unzippedCacheRef.current.files[selectedEntry.archivePath];
        if (!raw) {
          setPreviewText(null);
          setPreviewNotice(t('zip.entryNotFound'));
          return;
        }
        const decoded = strFromU8(raw);
        if (decoded.length > MAX_ENTRY_PREVIEW_CHARS) {
          setPreviewText(decoded.slice(0, MAX_ENTRY_PREVIEW_CHARS) + t('result.truncatedMark'));
        } else {
          setPreviewText(decoded);
        }
        setPreviewNotice(null);
      } catch (err) {
        console.warn('[ZipResultViewer] Preview decode failed:', err);
        if (!cancelled) {
          setPreviewText(null);
          setPreviewNotice(t('zip.previewDecodeError'));
        }
      }
    };

    void loadPreview();
    return () => {
      cancelled = true;
    };
  }, [selectedEntry, manifest, blob, t]);

  const toggleExportPanel = () => {
    const newState = !isExportPanelOpen;
    setIsExportPanelOpen(newState);
    localStorage.setItem('make1txt_exportPanelOpen', String(newState));
  };

  const handleCopyStructure = useCallback(async () => {
    if (!manifest?.structureText || isCopying) return;
    setIsCopying(true);
    try {
      await copyText(manifest.structureText);
      showToast('success', t('common.copied'), t('zip.copyStructureSuccess'));
    } catch {
      showToast('error', t('common.error'), t('generator.copyError'));
    } finally {
      setIsCopying(false);
    }
  }, [manifest, isCopying, showToast, t]);

  const handleCopySelectedEntry = useCallback(async () => {
    if (!previewText || !selectedEntry) return;
    try {
      await copyText(previewText);
      setCopiedEntryPath(selectedEntry.archivePath);
      setTimeout(() => setCopiedEntryPath(null), 1500);
    } catch {
      showToast('error', t('common.error'), t('generator.copyError'));
    }
  }, [previewText, selectedEntry, showToast, t]);

  const handleDownload = useCallback(async () => {
    if (!blob || isDownloading) return;
    setIsDownloading(true);
    try {
      const safeName = ensureFileExtension(finalFileName, 'zip');
      await executeBlobDownload(blob, safeName, globalSettings.saveStrategy, 'zip');
      showToast('success', t('common.success'), t('generator.downloadSuccess'));
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'CANCELLED') {
        showToast('info', t('common.info'), t('generator.downloadCancelled'));
      } else {
        showToast('error', t('common.error'), t('generator.downloadError'));
      }
    } finally {
      setIsDownloading(false);
    }
  }, [blob, finalFileName, globalSettings.saveStrategy, isDownloading, showToast, t]);

  const handleFileNameBlur = () => {
    if (sessionFileName) {
      setSessionFileName(ensureFileExtension(sessionFileName, 'zip'));
    }
  };

  if (!manifest || !blob) return null;

  return (
    <div className="result-wrapper">
      <header className="panel-header result-header" style={{ gap: 'var(--spacing-sm)' }}>
        <Button
          variant="secondary"
          onClick={handleCopyStructure}
          disabled={isCopying || !manifest.structureText}
        >
          <IconCopy size={18} />
          {isCopying ? t('common.wait') : t('zip.copyStructure')}
        </Button>

        <div style={{ display: 'flex' }}>
          <Button
            variant="primary"
            onClick={handleDownload}
            disabled={isDownloading}
            style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
          >
            <IconDownload size={18} />
            {isDownloading ? t('common.wait') : t('common.downloadZip')}
          </Button>
          <Button
            variant="primary"
            onClick={toggleExportPanel}
            style={{
              borderTopLeftRadius: 0,
              borderBottomLeftRadius: 0,
              borderLeft: '1px solid rgba(255,255,255,0.2)',
              padding: '0 8px',
            }}
          >
            {isExportPanelOpen ? <IconChevronUp size={18} /> : <IconChevronDown size={18} />}
          </Button>
        </div>
      </header>

      <main className="panel-content result-content">
        <div className={`export-panel-wrapper ${isExportPanelOpen ? 'is-open' : ''}`}>
          <div className="export-panel-layout">
            <div className="export-panel-col">
              <span className="export-panel-title">
                <IconSettings size={18} color="var(--accent-primary)" />
                {t('result.exportPanelTitle')}
              </span>

              <div className="export-input-group">
                <label>{t('result.finalFileName')}</label>
                <input
                  className="export-input"
                  value={finalFileName}
                  onChange={(e) => setSessionFileName(e.target.value)}
                  onBlur={handleFileNameBlur}
                />
                <p>{t('result.finalFileNameDesc')}</p>
              </div>

              <div className="export-input-group">
                <label>{t('result.saveStrategy')}</label>
                <div className={`export-strategy-badge ${globalSettings.saveStrategy === 'ask' ? 'ask' : ''}`}>
                  {globalSettings.saveStrategy === 'ask' ? <IconFolder size={14} /> : <IconFileZip size={14} />}
                  {globalSettings.saveStrategy === 'ask' ? t('result.askStrategy') : t('result.defaultStrategy')}
                </div>
              </div>
            </div>

            <div className="export-panel-col">
              <span className="export-panel-title">
                <IconFileZip size={18} color="var(--accent-primary)" />
                {t('zip.archiveStatsTitle')}
              </span>

              <div className="export-stats-grid">
                <div className="export-stat-card">
                  <span className="export-stat-label"><IconWeight size={14} /> {t('zip.archiveSize')}</span>
                  <span className="export-stat-value accent">{formatFileSize(manifest.archiveSizeBytes)}</span>
                </div>
                <div className="export-stat-card">
                  <span className="export-stat-label"><IconFileText size={14} /> {t('zip.uncompressedSize')}</span>
                  <span className="export-stat-value">{formatFileSize(manifest.totalUncompressedBytes)}</span>
                </div>
                <div className="export-stat-card">
                  <span className="export-stat-label"><IconFiles size={14} /> {t('zip.filesPacked')}</span>
                  <span className="export-stat-value">
                    {manifest.totalFiles}
                    {manifest.structureFileName ? ' + 1' : ''}
                  </span>
                </div>
                <div className="export-stat-card">
                  <span className="export-stat-label">{t('zip.compressionSaved')}</span>
                  <span className="export-stat-value" style={{ color: 'var(--success)' }}>
                    -{manifest.compressionRatio}%
                  </span>
                </div>
                {manifest.optimizedFilesCount > 0 && (
                  <div className="export-stat-card">
                    <span className="export-stat-label"><IconWand size={14} /> {t('zip.optimizedCount')}</span>
                    <span className="export-stat-value" style={{ color: 'var(--success)' }}>
                      {manifest.optimizedFilesCount}
                    </span>
                  </div>
                )}
                {manifest.structureOnlyOmittedFiles > 0 && (
                  <div className="export-stat-card">
                    <span className="export-stat-label"><IconBinaryTree size={14} /> {t('zip.metaOnlyOmitted')}</span>
                    <span className="export-stat-value" style={{ color: 'var(--structure-only)' }}>
                      {manifest.structureOnlyOmittedFiles}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {(manifest.collisions.length > 0 || manifest.skippedOversizedFiles > 0) && (
          <div className="zip-warning-strip">
            <IconAlertTriangle size={16} />
            <div className="zip-warning-text">
              {manifest.collisions.length > 0 && (
                <span>
                  {t('zip.collisionsWarning', { count: manifest.collisions.length })}
                </span>
              )}
              {manifest.skippedOversizedFiles > 0 && (
                <span>
                  {t('zip.skippedWarning', { count: manifest.skippedOversizedFiles })}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="zip-inspector-split">
          <div className="zip-entry-list-pane">
            <div className="zip-list-toolbar">
              <div className="zip-search-box">
                <IconSearch size={14} className="zip-search-icon" />
                <input
                  className="zip-search-input"
                  placeholder={t('zip.searchEntriesPlaceholder')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>

              <div className="zip-filter-pills">
                <button
                  type="button"
                  className={`zip-filter-pill ${entryFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => setEntryFilter('all')}
                >
                  {t('common.all')} ({manifest.entries.length})
                </button>
                {manifest.optimizedFilesCount > 0 && (
                  <button
                    type="button"
                    className={`zip-filter-pill ${entryFilter === 'optimized' ? 'is-active' : ''}`}
                    onClick={() => setEntryFilter('optimized')}
                  >
                    {t('zip.filterOptimized')} ({manifest.optimizedFilesCount})
                  </button>
                )}
                {manifest.skippedOversizedFiles > 0 && (
                  <button
                    type="button"
                    className={`zip-filter-pill ${entryFilter === 'skipped' ? 'is-active' : ''}`}
                    onClick={() => setEntryFilter('skipped')}
                  >
                    {t('zip.filterSkipped')} ({manifest.skippedOversizedFiles})
                  </button>
                )}
              </div>
            </div>

            <div className="zip-entry-scroll">
              {filteredEntries.length === 0 ? (
                <div className="zip-empty-entries">{t('browser.notFound')}</div>
              ) : (
                <VirtualList
                  items={filteredEntries}
                  itemHeight={30}
                  renderItem={(entry) => {
                    const isActive = entry.archivePath === activeSelectedPath;
                    return (
                      <button
                        key={`${entry.kind}:${entry.archivePath}`}
                        type="button"
                        className={`zip-entry-row ${isActive ? 'is-active' : ''} ${entry.kind === 'structure' ? 'is-structure' : ''} ${entry.kind === 'skipped' ? 'is-skipped' : ''}`}
                        onClick={() => setSelectedPath(entry.archivePath)}
                      >
                        <span className="zip-entry-icon">
                          {entry.kind === 'structure' ? (
                            <IconBinaryTree size={15} />
                          ) : entry.kind === 'skipped' ? (
                            <IconBan size={15} />
                          ) : (
                            <IconFileCode size={15} />
                          )}
                        </span>
                        <span className="zip-entry-path" title={entry.archivePath}>
                          {entry.archivePath}
                        </span>
                        <span className="zip-entry-badges">
                          {entry.kind === 'structure' && (
                            <span className="zip-badge is-tree">TREE</span>
                          )}
                          {entry.csharpLevel !== 'none' && (
                            <span className="zip-badge is-cs">
                              {CSHARP_LEVEL_SHORT_LABELS[entry.csharpLevel]}
                            </span>
                          )}
                          {entry.isOptimized && entry.csharpLevel === 'none' && (
                            <span className="zip-badge is-opt">OPT</span>
                          )}
                          {entry.isBinary && (
                            <span className="zip-badge is-bin">BIN</span>
                          )}
                          {entry.kind === 'skipped' && (
                            <span className="zip-badge is-skip">SKIP</span>
                          )}
                          <span className="zip-entry-size">
                            {formatFileSize(
                              entry.kind === 'skipped' ? entry.rawBytes : entry.processedBytes,
                            )}
                          </span>
                        </span>
                      </button>
                    );
                  }}
                />
              )}
            </div>
          </div>

          <div className="zip-entry-preview-pane">
            {selectedEntry ? (
              <>
                <div className="zip-preview-header">
                  <div className="zip-preview-meta">
                    <span className="zip-preview-path" title={selectedEntry.archivePath}>
                      {selectedEntry.archivePath}
                    </span>
                    <span className="zip-preview-sub">
                      {formatFileSize(selectedEntry.processedBytes)}
                      {selectedEntry.isOptimized && selectedEntry.rawBytes > selectedEntry.processedBytes && (
                        <> ({t('zip.fromRawSize', { raw: formatFileSize(selectedEntry.rawBytes) })})</>
                      )}
                      {selectedEntry.compressionMethod !== 'NONE' && (
                        <> · {selectedEntry.compressionMethod}</>
                      )}
                    </span>
                  </div>
                  {previewText !== null && (
                    <Button
                      variant="secondary"
                      onClick={handleCopySelectedEntry}
                      style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                    >
                      {copiedEntryPath === selectedEntry.archivePath ? (
                        <>
                          <IconCheck size={14} /> {t('common.copied')}
                        </>
                      ) : (
                        <>
                          <IconCopy size={14} /> {t('zip.copyFile')}
                        </>
                      )}
                    </Button>
                  )}
                </div>

                {previewText !== null ? (
                  <textarea
                    className="result-textarea zip-preview-textarea"
                    readOnly
                    value={previewText}
                  />
                ) : (
                  <div className="zip-preview-placeholder">
                    <IconFileZip size={40} color="var(--text-muted)" stroke={1.4} />
                    <p>{previewNotice}</p>
                  </div>
                )}
              </>
            ) : (
              <div className="zip-preview-placeholder">
                <IconFileZip size={40} color="var(--text-muted)" stroke={1.4} />
                <p>{t('zip.selectEntryHint')}</p>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}