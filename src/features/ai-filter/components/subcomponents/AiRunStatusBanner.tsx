import { useTranslation } from 'react-i18next';
import {
  IconAlertTriangle,
  IconCheck,
  IconClock,
  IconKey,
  IconLoader2,
  IconPlayerStop,
  IconRefresh,
  IconSwitchHorizontal,
  IconX,
} from '@tabler/icons-react';
import { Button } from '@/shared/ui/Button/Button';
import type {
  AiProviderError,
  GeminiModelInfo,
} from '@/core/ai/domain/models/gemini.types';
import type { AiPipelineStatus } from '@/core/ai/domain/models/session.types';
import { msUntilNextMidnightPt } from '@/core/ai/domain/quota/FreeTierQuotaEngine';
import { useAiQuotaTicker } from '../../hooks/useAiQuotaTicker';
import { formatCountdownDuration } from '../../utils/ai-ui-format.utils';
import './AiRunStatusBanner.css';

export interface AiRunStatusBannerProps {
  status: AiPipelineStatus;
  progress: {
    phase: string;
    processed: number;
    total: number;
    waitMs?: number;
  } | null;
  runStartedAtMs: number | null;
  errorOccurredAtMs: number | null;
  activeModelId: string | null;
  fallbackModel: GeminiModelInfo | null;
  lastError: AiProviderError | null;
  lastValidationFailure: {
    code: string;
    message: string;
    rawJsonText: string;
    thoughtSummary: string | null;
  } | null;
  onCancel: () => void;
  onDismissError: () => void;
  onOpenVault: () => void;
  onSwitchModel: (modelId: string, retryImmediately: boolean) => void;
  onDowngradeMeta: (mode: 'compact' | 'off') => void;
  onRetryLowThinking: () => void;
  onRetryNow: () => void;
  onInspectRaw?: () => void;
}

const ACTIVE_RUN_PHASES = new Set<AiPipelineStatus>([
  'building_snapshot',
  'counting_tokens',
  'awaiting_gemini',
  'retrying',
  'grounding',
]);

function getStepIndex(status: AiPipelineStatus): number {
  switch (status) {
    case 'building_snapshot':
      return 0;
    case 'counting_tokens':
      return 1;
    case 'awaiting_gemini':
    case 'retrying':
      return 2;
    case 'grounding':
      return 3;
    default:
      return -1;
  }
}

function isWarnSeverityError(code: AiProviderError['code']): boolean {
  return (
    code === 'PAID_ONLY_MODEL_LIMIT_ZERO' ||
    code === 'QUOTA_TPM_EXCEEDED' ||
    code === 'QUOTA_RPM_EXCEEDED' ||
    code === 'TRUNCATED_MAX_TOKENS' ||
    code === 'SAFETY_OR_POLICY_BLOCK' ||
    code === 'SCHEMA_REJECTED'
  );
}

export function AiRunStatusBanner({
  status,
  progress,
  runStartedAtMs,
  errorOccurredAtMs,
  activeModelId,
  fallbackModel,
  lastError,
  lastValidationFailure,
  onCancel,
  onDismissError,
  onOpenVault,
  onSwitchModel,
  onDowngradeMeta,
  onRetryLowThinking,
  onRetryNow,
  onInspectRaw,
}: AiRunStatusBannerProps) {
  const { t } = useTranslation();

  const isRunning = ACTIVE_RUN_PHASES.has(status);
  const needsCooldownTick =
    status === 'error' &&
    lastError !== null &&
    (lastError.code === 'QUOTA_RPM_EXCEEDED' ||
      lastError.code === 'QUOTA_RPD_EXHAUSTED');

  const nowMs = useAiQuotaTicker(isRunning || needsCooldownTick, 1000);

  if (!isRunning && status !== 'error') {
    return null;
  }

  // 1. Live Pipeline Execution Progress Stepper
  if (isRunning) {
    const activeIdx = getStepIndex(status);
    const steps = [
      t('aiFilter.status.stepSnapshot'),
      t('aiFilter.status.stepCount'),
      t('aiFilter.status.stepGemini'),
      t('aiFilter.status.stepGround'),
    ];

    const elapsedSec =
      runStartedAtMs !== null
        ? Math.max(0, Math.floor((nowMs - runStartedAtMs) / 1000))
        : 0;

    let statusText = t('aiFilter.status.buildingSnapshot');
    if (status === 'building_snapshot') {
      if (progress && progress.phase === 'extracting_csharp_meta' && progress.total > 0) {
        statusText = t('aiFilter.status.extractingCSharp', {
          processed: progress.processed,
          total: progress.total,
        });
      } else {
        statusText = t('aiFilter.status.buildingSnapshot');
      }
    } else if (status === 'counting_tokens') {
      statusText = t('aiFilter.status.countingTokens');
    } else if (status === 'awaiting_gemini') {
      statusText = t('aiFilter.status.awaitingGemini', {
        model: activeModelId ?? 'Gemini',
      });
    } else if (status === 'retrying') {
      statusText = t('aiFilter.status.retrying', {
        seconds: Math.max(1, Math.ceil((progress?.waitMs ?? 3000) / 1000)),
        attempt: progress?.processed ?? 1,
      });
    } else if (status === 'grounding') {
      statusText = t('aiFilter.status.grounding');
    }

    return (
      <div className="ai-status-banner" role="status" aria-live="polite">
        <div className="ai-status-stepper">
          {steps.map((stepLabel, idx) => {
            const isDone = idx < activeIdx;
            const isCurrent = idx === activeIdx;
            return (
              <span key={stepLabel} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span
                  className={`ai-status-step ${isDone ? 'is-done' : ''} ${isCurrent ? 'is-active' : ''}`}
                >
                  {isDone ? (
                    <IconCheck size={12} />
                  ) : isCurrent ? (
                    <IconLoader2 size={12} className="spin" />
                  ) : null}
                  <span>{stepLabel}</span>
                </span>
                {idx < steps.length - 1 && (
                  <span className="ai-status-step-arrow" aria-hidden="true">
                    →
                  </span>
                )}
              </span>
            );
          })}
        </div>

        <div className="ai-status-row">
          <div className="ai-status-message">
            <IconLoader2 size={16} className="spin" color="var(--ai-primary)" />
            <span>{statusText}</span>
            {runStartedAtMs !== null && (
              <span className="ai-status-elapsed">
                ({t('aiFilter.status.elapsed', { seconds: elapsedSec })})
              </span>
            )}
          </div>

          <Button
            variant="danger"
            onClick={onCancel}
            style={{ padding: '4px 10px', fontSize: '0.76rem' }}
          >
            <IconPlayerStop size={14} />
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    );
  }

  // 2. Validation Failure Card (Malformed / Degenerate JSON)
  if (lastValidationFailure) {
    return (
      <div
        className="ai-status-banner ai-status-banner--error"
        role="alert"
        aria-live="assertive"
      >
        <div className="ai-status-error-header">
          <span className="ai-status-error-title">
            <IconAlertTriangle size={16} />
            {t('aiFilter.status.errors.VALIDATION_ERROR')} ({lastValidationFailure.code})
          </span>
          <button
            type="button"
            className="context-menu-close-btn"
            onClick={onDismissError}
            aria-label={t('aiFilter.close')}
          >
            <IconX size={15} />
          </button>
        </div>

        <p className="ai-status-error-detail">{lastValidationFailure.message}</p>

        <div className="ai-status-recovery-actions">
          <button
            type="button"
            className="ai-status-recovery-btn ai-status-recovery-btn--primary"
            onClick={onRetryNow}
          >
            <IconRefresh size={14} />
            {t('aiFilter.status.recovery.retryNow')}
          </button>
          {onInspectRaw && (
            <button
              type="button"
              className="ai-status-recovery-btn"
              onClick={onInspectRaw}
            >
              {t('aiFilter.status.recovery.inspectRaw')}
            </button>
          )}
        </div>
      </div>
    );
  }

  // 3. Typed Provider Error Recovery Card (1:1 Mapping to SPEC-01 & SPEC-06 §8.2)
  if (!lastError) return null;

  const isWarn = isWarnSeverityError(lastError.code);
  const titleKey = `aiFilter.status.errors.${lastError.code}`;

  const remainingCooldownSec =
    lastError.code === 'QUOTA_RPM_EXCEEDED' && lastError.retryAfterMs
      ? Math.max(
          0,
          Math.ceil(
            ((errorOccurredAtMs ?? nowMs) + lastError.retryAfterMs - nowMs) / 1000,
          ),
        )
      : 0;

  const resetCountdown =
    lastError.code === 'QUOTA_RPD_EXHAUSTED'
      ? formatCountdownDuration(msUntilNextMidnightPt(nowMs))
      : null;

  return (
    <div
      className={`ai-status-banner ${isWarn ? 'ai-status-banner--warn' : 'ai-status-banner--error'}`}
      role="alert"
      aria-live="assertive"
    >
      <div className="ai-status-error-header">
        <span className="ai-status-error-title">
          <IconAlertTriangle size={16} />
          <span>{t(titleKey)}</span>
        </span>
        <button
          type="button"
          className="context-menu-close-btn"
          onClick={onDismissError}
          aria-label={t('aiFilter.close')}
        >
          <IconX size={15} />
        </button>
      </div>

      <p className="ai-status-error-detail">
        {lastError.message}
        {resetCountdown && (
          <>
            {' '}
            (
            {t('aiFilter.configure.quotaResetsIn', {
              time: resetCountdown,
            })}
            )
          </>
        )}
      </p>

      <div className="ai-status-recovery-actions">
        {(lastError.code === 'INVALID_API_KEY' ||
          lastError.code === 'PERMISSION_DENIED') && (
          <button
            type="button"
            className="ai-status-recovery-btn ai-status-recovery-btn--primary"
            onClick={onOpenVault}
          >
            <IconKey size={14} />
            {t('aiFilter.status.recovery.openVault')}
          </button>
        )}

        {lastError.code === 'PAID_ONLY_MODEL_LIMIT_ZERO' && fallbackModel && (
          <button
            type="button"
            className="ai-status-recovery-btn ai-status-recovery-btn--primary"
            onClick={() => onSwitchModel(fallbackModel.id, true)}
          >
            <IconSwitchHorizontal size={14} />
            {t('aiFilter.status.recovery.switchModelRetry', {
              model: fallbackModel.id,
            })}
          </button>
        )}

        {lastError.code === 'QUOTA_RPD_EXHAUSTED' && (
          <>
            {fallbackModel && (
              <button
                type="button"
                className="ai-status-recovery-btn ai-status-recovery-btn--primary"
                onClick={() => onSwitchModel(fallbackModel.id, false)}
              >
                <IconSwitchHorizontal size={14} />
                {t('aiFilter.status.recovery.switchModel', {
                  model: fallbackModel.id,
                })}
              </button>
            )}
            <button
              type="button"
              className="ai-status-recovery-btn"
              onClick={onOpenVault}
            >
              <IconKey size={14} />
              {t('aiFilter.status.recovery.openVault')}
            </button>
          </>
        )}

        {(lastError.code === 'QUOTA_TPM_EXCEEDED' ||
          lastError.code === 'CONTEXT_LENGTH_EXCEEDED') && (
          <>
            <button
              type="button"
              className="ai-status-recovery-btn ai-status-recovery-btn--primary"
              onClick={() => onDowngradeMeta('compact')}
            >
              {t('aiFilter.status.recovery.useCompact')}
            </button>
            <button
              type="button"
              className="ai-status-recovery-btn"
              onClick={() => onDowngradeMeta('off')}
            >
              {t('aiFilter.status.recovery.useTreeOnly')}
            </button>
          </>
        )}

        {lastError.code === 'QUOTA_RPM_EXCEEDED' && (
          <button
            type="button"
            className="ai-status-recovery-btn ai-status-recovery-btn--primary"
            disabled={remainingCooldownSec > 0}
            onClick={onRetryNow}
          >
            <IconClock size={14} />
            {remainingCooldownSec > 0
              ? t('aiFilter.status.recovery.retryInSeconds', {
                  seconds: remainingCooldownSec,
                })
              : t('aiFilter.status.recovery.retryNow')}
          </button>
        )}

        {lastError.code === 'TRUNCATED_MAX_TOKENS' && (
          <button
            type="button"
            className="ai-status-recovery-btn ai-status-recovery-btn--primary"
            onClick={onRetryLowThinking}
          >
            <IconRefresh size={14} />
            {t('aiFilter.status.recovery.retryLowThinking')}
          </button>
        )}

        {lastError.code === 'SCHEMA_REJECTED' && fallbackModel && (
          <button
            type="button"
            className="ai-status-recovery-btn ai-status-recovery-btn--primary"
            onClick={() => onSwitchModel(fallbackModel.id, true)}
          >
            <IconSwitchHorizontal size={14} />
            {t('aiFilter.status.recovery.switchModelRetry', {
              model: fallbackModel.id,
            })}
          </button>
        )}

        {(lastError.code === 'NETWORK_ERROR' ||
          lastError.code === 'TRANSIENT_SERVER_ERROR' ||
          lastError.code === 'UNKNOWN_PROVIDER_ERROR') && (
          <>
            <button
              type="button"
              className="ai-status-recovery-btn ai-status-recovery-btn--primary"
              onClick={onRetryNow}
            >
              <IconRefresh size={14} />
              {t('aiFilter.status.recovery.retryNow')}
            </button>
            {lastError.code === 'TRANSIENT_SERVER_ERROR' && fallbackModel && (
              <button
                type="button"
                className="ai-status-recovery-btn"
                onClick={() => onSwitchModel(fallbackModel.id, true)}
              >
                <IconSwitchHorizontal size={14} />
                {t('aiFilter.status.recovery.switchModelRetry', {
                  model: fallbackModel.id,
                })}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}