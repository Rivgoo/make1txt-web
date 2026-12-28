import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconCheck,
  IconCopy,
  IconDownload,
  IconHistory,
  IconTrash,
} from '@tabler/icons-react';
import { useFileStore } from '@/store/useFileStore';
import { useToast } from '@/shared/context/useToast';
import { formatFileSize } from '@/core/utils/stats.utils';
import { formatRelativeAge } from '../../utils/ai-ui-format.utils';
import './AiInspectorTab.css';

type InspectorSubTab = 'json' | 'reasoning' | 'prompt' | 'groundingLog' | 'history';

export function AiInspectorTab() {
  const { t } = useTranslation();
  const { showToast } = useToast();

  const {
    nodes,
    rootHandle,
    syncProjectName,
    activeAiSession,
    lastAiValidationFailure,
    recentAiSessions,
    restoreAiSessionFromHistory,
    deleteAiSessionFromHistory,
  } = useFileStore();

  const [subTab, setSubTab] = useState<InspectorSubTab>(
    activeAiSession || lastAiValidationFailure ? 'json' : 'history',
  );
  const [jsonFormat, setJsonFormat] = useState<'pretty' | 'raw'>('pretty');
  const [copiedJson, setCopiedJson] = useState(false);

  const workspaceName =
    rootHandle?.name ||
    syncProjectName ||
    nodes.find((n) => n.depth === 0)?.name ||
    'project';

  const rawJsonString =
    activeAiSession?.rawResponse.rawJsonText ??
    lastAiValidationFailure?.rawJsonText ??
    '';

  const formattedJson = useMemo(() => {
    if (!rawJsonString) return '';
    if (jsonFormat === 'raw') return rawJsonString;
    try {
      return JSON.stringify(JSON.parse(rawJsonString), null, 2);
    } catch {
      return rawJsonString;
    }
  }, [rawJsonString, jsonFormat]);

  const handleCopyJson = async () => {
    if (!formattedJson) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(formattedJson);
        setCopiedJson(true);
        showToast('success', t('common.copied'), t('aiFilter.inspector.jsonCopied'));
        setTimeout(() => setCopiedJson(false), 1500);
      }
    } catch {
      // Clipboard blocked
    }
  };

  const handleDownloadJson = () => {
    if (!formattedJson) return;
    const blob = new Blob([formattedJson], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `make1txt-ai-${workspaceName}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleRestoreSession = async (sessionId: string) => {
    await restoreAiSessionFromHistory(sessionId);
    showToast('success', t('common.success'), t('aiFilter.inspector.restoreSuccess'));
  };

  const normalizedItems = useMemo(
    () =>
      (activeAiSession?.groundingReport.items ?? []).filter(
        (i) => i.normalizationSteps.length > 0,
      ),
    [activeAiSession],
  );

  const thoughtText =
    activeAiSession?.rawResponse.thoughtSummary ??
    lastAiValidationFailure?.thoughtSummary ??
    null;

  return (
    <div className="ai-insp-root">
      <div className="ai-insp-subtabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'json'}
          className={`ai-insp-subtab ${subTab === 'json' ? 'is-active' : ''}`}
          onClick={() => setSubTab('json')}
        >
          {t('aiFilter.inspector.subtabs.json')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'reasoning'}
          className={`ai-insp-subtab ${subTab === 'reasoning' ? 'is-active' : ''}`}
          onClick={() => setSubTab('reasoning')}
        >
          {t('aiFilter.inspector.subtabs.reasoning')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'prompt'}
          className={`ai-insp-subtab ${subTab === 'prompt' ? 'is-active' : ''}`}
          onClick={() => setSubTab('prompt')}
        >
          {t('aiFilter.inspector.subtabs.prompt')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'groundingLog'}
          className={`ai-insp-subtab ${subTab === 'groundingLog' ? 'is-active' : ''}`}
          onClick={() => setSubTab('groundingLog')}
        >
          {t('aiFilter.inspector.subtabs.groundingLog')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'history'}
          className={`ai-insp-subtab ${subTab === 'history' ? 'is-active' : ''}`}
          onClick={() => setSubTab('history')}
        >
          {t('aiFilter.inspector.subtabs.history')} ({recentAiSessions.length})
        </button>
      </div>

      {activeAiSession && (
        <div className="ai-insp-telemetry">
          <span>
            {t('aiFilter.inspector.telemetryModel')}:
            <strong>{activeAiSession.modelId}</strong>
          </span>
          <span>
            {t('aiFilter.inspector.telemetryLatency')}:
            <strong>
              {(activeAiSession.rawResponse.latencyMs / 1000).toFixed(2)}s
            </strong>
          </span>
          <span>
            {t('aiFilter.inspector.telemetryFinish')}:
            <strong>{activeAiSession.rawResponse.finishReason}</strong>
          </span>
          <span>
            {t('aiFilter.inspector.telemetryTokens')}:
            <strong>
              {activeAiSession.rawResponse.usage.promptTokenCount.toLocaleString()}{' '}
              /{' '}
              {activeAiSession.rawResponse.usage.thoughtsTokenCount.toLocaleString()}{' '}
              /{' '}
              {activeAiSession.rawResponse.usage.candidatesTokenCount.toLocaleString()}
            </strong>
          </span>
          <span>
            {t('aiFilter.inspector.telemetryFallback')}:
            <strong>
              {activeAiSession.rawResponse.schemaFallbackUsed
                ? t('aiFilter.inspector.yes')
                : t('aiFilter.inspector.no')}
            </strong>
          </span>
          <span>
            {t('aiFilter.inspector.telemetryWire')}:
            <strong>m1t-dir-v1 / {activeAiSession.snapshotMeta.metaMode}</strong>
          </span>
        </div>
      )}

      <div className="ai-insp-body">
        {subTab === 'json' && (
          <>
            {rawJsonString ? (
              <>
                <div className="ai-insp-toolbar">
                  <div className="ai-insp-toolbar-group">
                    <button
                      type="button"
                      className={`ai-insp-btn ${jsonFormat === 'pretty' ? 'is-active' : ''}`}
                      onClick={() => setJsonFormat('pretty')}
                    >
                      {t('aiFilter.inspector.pretty')}
                    </button>
                    <button
                      type="button"
                      className={`ai-insp-btn ${jsonFormat === 'raw' ? 'is-active' : ''}`}
                      onClick={() => setJsonFormat('raw')}
                    >
                      {t('aiFilter.inspector.raw')}
                    </button>
                  </div>
                  <div className="ai-insp-toolbar-group">
                    <button
                      type="button"
                      className="ai-insp-btn"
                      onClick={() => void handleCopyJson()}
                    >
                      {copiedJson ? (
                        <IconCheck size={14} />
                      ) : (
                        <IconCopy size={14} />
                      )}
                      {copiedJson
                        ? t('common.copied')
                        : t('aiFilter.inspector.copyJson')}
                    </button>
                    <button
                      type="button"
                      className="ai-insp-btn"
                      onClick={handleDownloadJson}
                    >
                      <IconDownload size={14} />
                      {t('aiFilter.inspector.downloadJson')}
                    </button>
                  </div>
                </div>
                <pre className="ai-insp-pre">{formattedJson}</pre>
              </>
            ) : (
              <div className="ai-insp-empty">
                {t('aiFilter.inspector.noLogEntries')}
              </div>
            )}
          </>
        )}

        {subTab === 'reasoning' && (
          <pre className="ai-insp-pre">
            {thoughtText || t('aiFilter.inspector.noThoughts')}
          </pre>
        )}

        {subTab === 'prompt' && (
          <div className="ai-insp-scroll">
            {activeAiSession ? (
              <>
                <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                  {t('aiFilter.inspector.promptExcerptNote', {
                    bytes: formatFileSize(
                      activeAiSession.promptPreview.userPromptByteLength,
                    ),
                  })}
                </span>
                <div className="ai-insp-section">
                  <h5 className="ai-insp-section-title">
                    {t('aiFilter.inspector.systemPromptTitle')}
                  </h5>
                  <pre className="ai-insp-pre" style={{ maxHeight: '220px' }}>
                    {activeAiSession.promptPreview.systemInstruction}
                  </pre>
                </div>
                <div className="ai-insp-section">
                  <h5 className="ai-insp-section-title">
                    {t('aiFilter.inspector.userPromptTitle')}
                  </h5>
                  <pre className="ai-insp-pre" style={{ maxHeight: '240px' }}>
                    {activeAiSession.promptPreview.userPromptExcerpt}
                  </pre>
                </div>
              </>
            ) : (
              <div className="ai-insp-empty">
                {t('aiFilter.inspector.noLogEntries')}
              </div>
            )}
          </div>
        )}

        {subTab === 'groundingLog' && (
          <div className="ai-insp-scroll">
            {activeAiSession ? (
              <>
                <div className="ai-insp-section">
                  <h5 className="ai-insp-section-title">
                    {t('aiFilter.inspector.normalizedPathsTitle', {
                      count: normalizedItems.length,
                    })}
                  </h5>
                  {normalizedItems.length === 0 ? (
                    <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      {t('aiFilter.inspector.noLogEntries')}
                    </span>
                  ) : (
                    normalizedItems.map((item) => (
                      <div key={item.id} className="ai-insp-log-row">
                        <span>
                          {item.rawAiPath} → {item.normalizedPath}
                        </span>
                        <span>{item.normalizationSteps.join(', ')}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="ai-insp-section">
                  <h5 className="ai-insp-section-title">
                    {t('aiFilter.inspector.warningsTitle', {
                      count: activeAiSession.validationWarnings.length,
                    })}
                  </h5>
                  {activeAiSession.validationWarnings.length === 0 ? (
                    <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      {t('aiFilter.inspector.noLogEntries')}
                    </span>
                  ) : (
                    activeAiSession.validationWarnings.map((w, idx) => (
                      <div key={`${w.code}-${idx}`} className="ai-insp-log-row">
                        <span>{w.code}</span>
                        <span>{w.message}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="ai-insp-section">
                  <h5 className="ai-insp-section-title">
                    {t('aiFilter.inspector.conflictsTitle', {
                      count:
                        activeAiSession.compiledRuleSet.diagnostics
                          .samePathConflicts.length,
                    })}
                  </h5>
                  {activeAiSession.compiledRuleSet.diagnostics.samePathConflicts
                    .length === 0 ? (
                    <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      {t('aiFilter.inspector.noLogEntries')}
                    </span>
                  ) : (
                    activeAiSession.compiledRuleSet.diagnostics.samePathConflicts.map(
                      (c) => (
                        <div key={c.path} className="ai-insp-log-row">
                          <span>{c.path}</span>
                          <span>
                            [{c.conflictingVerdicts.join(' vs ')}] →{' '}
                            {c.resolvedVerdict}
                          </span>
                        </div>
                      ),
                    )
                  )}
                </div>
              </>
            ) : (
              <div className="ai-insp-empty">
                {t('aiFilter.inspector.noLogEntries')}
              </div>
            )}
          </div>
        )}

        {subTab === 'history' && (
          <div className="ai-insp-scroll">
            <h5 className="ai-insp-section-title">
              {t('aiFilter.inspector.historyTitle', {
                workspace: workspaceName,
              })}
            </h5>

            {recentAiSessions.length === 0 ? (
              <div className="ai-insp-empty">
                {t('aiFilter.inspector.historyEmpty')}
              </div>
            ) : (
              recentAiSessions.map((sess) => {
                const isCurrent = activeAiSession?.id === sess.id;
                return (
                  <div
                    key={sess.id}
                    className={`ai-insp-history-card ${isCurrent ? 'is-current' : ''}`}
                  >
                    <div className="ai-insp-history-info">
                      <span className="ai-insp-history-summary">
                        {sess.taskSummary || sess.id}
                      </span>
                      <span className="ai-insp-history-meta">
                        {sess.modelId} · {sess.polarity} ·{' '}
                        {t('aiFilter.inspector.historyFilesMeta', {
                          excl: sess.excludeCount,
                          review: sess.reviewCount,
                          fixes: sess.pendingDiscrepancies,
                        })}{' '}
                        · {formatRelativeAge(sess.updatedAt)}
                      </span>
                    </div>

                    <div className="ai-insp-toolbar-group">
                      {!isCurrent && (
                        <button
                          type="button"
                          className="ai-insp-btn is-active"
                          onClick={() => void handleRestoreSession(sess.id)}
                        >
                          <IconHistory size={14} />
                          {t('aiFilter.actions.restoreSession')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="ai-insp-btn"
                        aria-label={t('common.delete')}
                        onClick={() => void deleteAiSessionFromHistory(sess.id)}
                      >
                        <IconTrash size={14} color="var(--danger)" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}