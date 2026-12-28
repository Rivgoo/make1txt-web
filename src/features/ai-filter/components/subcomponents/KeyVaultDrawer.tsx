import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronLeft,
  IconClipboard,
  IconExternalLink,
  IconEye,
  IconEyeOff,
  IconKey,
  IconLoader2,
  IconLock,
  IconLockOpen,
  IconShieldLock,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { Button } from '@/shared/ui/Button/Button';
import { useFileStore } from '@/store/useFileStore';
import { useToast } from '@/shared/context/useToast';
import type { KeyStorageMode } from '@/core/ai/domain/models/vault.types';
import { useAiQuotaTicker } from '../../hooks/useAiQuotaTicker';
import { formatRelativeAge } from '../../utils/ai-ui-format.utils';
import './KeyVaultDrawer.css';

export interface KeyVaultDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onKeySelected?: (keyId: string) => void;
}

export function KeyVaultDrawer({
  isOpen,
  onClose,
  onKeySelected,
}: KeyVaultDrawerProps) {
  const { t } = useTranslation();
  const { showToast } = useToast();

  const {
    vaultStatus,
    keyProfiles,
    activeKeyId,
    saveGeminiKey,
    testGeminiKey,
    deleteGeminiKey,
    selectGeminiKey,
    setAiVaultPassphrase,
    unlockAiVault,
    lockAiVault,
  } = useFileStore();

  const nowMs = useAiQuotaTicker(isOpen, 30_000);

  const webCryptoAvailable = vaultStatus?.webCryptoAvailable ?? true;
  const isPassphraseLocked = vaultStatus?.mode === 'passphrase_locked';
  const hasPassphraseProtection = vaultStatus?.hasPassphraseProtection ?? false;

  const [label, setLabel] = useState('');
  const [rawSecret, setRawSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [projectGroup, setProjectGroup] = useState('');
  const [storageChoice, setStorageChoice] = useState<KeyStorageMode>(
    webCryptoAvailable
      ? hasPassphraseProtection
        ? 'encrypted_passphrase'
        : 'encrypted_device'
      : 'ram_only',
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Passphrase setup & unlock state
  const [newPassphrase, setNewPassphrase] = useState('');
  const [passphraseError, setPassphraseError] = useState<string | null>(null);
  const [isEnablingPassphrase, setIsEnablingPassphrase] = useState(false);
  const [unlockInput, setUnlockInput] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [isUnlocking, setIsUnlocking] = useState(false);

  // Capture Escape strictly for this nested drawer so the parent Studio Modal stays open
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const effectiveStorageMode: KeyStorageMode = !webCryptoAvailable
    ? 'ram_only'
    : storageChoice;

  const handlePasteKey = async () => {
    try {
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text) {
          setRawSecret(text.trim());
          setFormError(null);
        }
      }
    } catch {
      // Clipboard blocked; user can paste directly into input
    }
  };

  const handleSaveAndTest = async () => {
    if (isSaving) return;
    setFormError(null);

    if (!rawSecret.trim()) {
      setFormError(t('aiFilter.vault.keyLengthError'));
      return;
    }

    setIsSaving(true);
    try {
      const res = await saveGeminiKey({
        label: label.trim() || 'Gemini Free Key',
        rawSecret,
        storageMode: effectiveStorageMode,
        projectGroupId: projectGroup.trim() || undefined,
      });

      setLabel('');
      setRawSecret('');
      setProjectGroup('');
      setShowSecret(false);

      if (res.valid) {
        showToast('success', t('common.success'), `${res.keyMeta.label} (${res.keyMeta.maskedKey})`);
        onKeySelected?.(res.keyMeta.id);
      } else if (res.error) {
        setFormError(res.error.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'INVALID_KEY_LENGTH') {
        setFormError(t('aiFilter.vault.keyLengthError'));
      } else if (msg === 'INVALID_KEY_CHARS') {
        setFormError(t('aiFilter.vault.keyCharsError'));
      } else {
        setFormError(msg || t('common.error'));
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestKey = async (keyId: string) => {
    if (testingKeyId) return;
    setTestingKeyId(keyId);
    try {
      const res = await testGeminiKey(keyId);
      if (res.valid) {
        showToast('success', t('common.success'), t('aiFilter.vault.statusValid'));
      } else if (res.error) {
        showToast('error', t('common.error'), res.error.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('common.error');
      showToast('error', t('common.error'), msg);
    } finally {
      setTestingKeyId(null);
    }
  };

  const handleDeleteKey = async (keyId: string) => {
    try {
      await deleteGeminiKey(keyId);
      setConfirmDeleteId(null);
    } catch (err) {
      showToast(
        'error',
        t('common.error'),
        err instanceof Error ? err.message : t('common.error'),
      );
    }
  };

  const handleSelectKey = async (keyId: string) => {
    try {
      await selectGeminiKey(keyId);
      onKeySelected?.(keyId);
    } catch (err) {
      showToast(
        'error',
        t('common.error'),
        err instanceof Error ? err.message : t('common.error'),
      );
    }
  };

  const handleEnablePassphrase = async () => {
    setPassphraseError(null);
    if (newPassphrase.length < 4) {
      setPassphraseError(t('aiFilter.vault.passphraseMinError'));
      return;
    }
    setIsEnablingPassphrase(true);
    try {
      await setAiVaultPassphrase(newPassphrase);
      setNewPassphrase('');
      setStorageChoice('encrypted_passphrase');
      showToast('success', t('common.success'), t('aiFilter.vault.modePassphrase'));
    } catch (err) {
      setPassphraseError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setIsEnablingPassphrase(false);
    }
  };

  const handleUnlock = async () => {
    if (isUnlocking || !unlockInput) return;
    setUnlockError(null);
    setIsUnlocking(true);
    try {
      const ok = await unlockAiVault(unlockInput);
      if (ok) {
        setUnlockInput('');
        showToast('success', t('common.success'), t('aiFilter.vault.unlockedNotice'));
      } else {
        setUnlockError(t('aiFilter.vault.wrongPassphrase'));
      }
    } finally {
      setIsUnlocking(false);
    }
  };

  return (
    <div
      className="ai-vault-backdrop"
      onClick={onClose}
      role="region"
      aria-label={t('aiFilter.vault.title')}
    >
      <div className="ai-vault-drawer" onClick={(e) => e.stopPropagation()}>
        <header className="ai-vault-header">
          <div className="ai-vault-header-left">
            <button
              type="button"
              className="ai-vault-back-btn"
              onClick={onClose}
            >
              <IconChevronLeft size={14} />
              {t('aiFilter.back')}
            </button>
            <h4 className="ai-vault-title">
              <IconKey size={17} color="var(--ai-primary)" />
              {t('aiFilter.vault.title')}
            </h4>
          </div>
          <button
            type="button"
            className="context-menu-close-btn"
            onClick={onClose}
            aria-label={t('aiFilter.close')}
          >
            <IconX size={18} />
          </button>
        </header>

        <div className="ai-vault-body">
          {!webCryptoAvailable && (
            <div className="ai-vault-notice ai-vault-notice--warn" role="status">
              <IconAlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>{t('aiFilter.vault.ramFallbackNotice')}</span>
            </div>
          )}

          {isPassphraseLocked ? (
            <div className="ai-vault-unlock-box">
              <div className="ai-vault-unlock-icon">
                <IconLock size={20} />
                <span>{t('aiFilter.vault.unlockTitle')}</span>
              </div>
              <p className="ai-vault-unlock-desc">{t('aiFilter.vault.unlockDesc')}</p>
              <div className="ai-vault-input-row">
                <input
                  type="password"
                  className="ai-vault-input"
                  placeholder={t('aiFilter.vault.unlockPlaceholder')}
                  value={unlockInput}
                  onChange={(e) => setUnlockInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleUnlock()}
                  aria-label={t('aiFilter.vault.unlockTitle')}
                />
                <button
                  type="button"
                  className="ai-vault-primary-btn"
                  onClick={() => void handleUnlock()}
                  disabled={!unlockInput || isUnlocking}
                >
                  {isUnlocking ? (
                    <IconLoader2 size={15} className="spin" />
                  ) : (
                    <IconLockOpen size={15} />
                  )}
                  {t('aiFilter.vault.unlockBtn')}
                </button>
              </div>
              {unlockError && (
                <div className="ai-vault-notice ai-vault-notice--error" role="alert">
                  <IconAlertTriangle size={15} style={{ flexShrink: 0 }} />
                  <span>{unlockError}</span>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Security Storage Mode */}
              <div className="ai-vault-section">
                <div className="ai-vault-section-header">
                  <h5 className="ai-vault-section-title">
                    <IconShieldLock size={15} color="var(--ai-primary)" />
                    {t('aiFilter.vault.securityModeLabel')}
                  </h5>
                  {hasPassphraseProtection && (
                    <button
                      type="button"
                      className="ai-vault-icon-btn"
                      onClick={() => void lockAiVault()}
                    >
                      <IconLock size={14} />
                      {t('aiFilter.vault.lockVault')}
                    </button>
                  )}
                </div>

                <div className="ai-vault-radios" role="radiogroup" aria-label={t('aiFilter.vault.securityModeLabel')}>
                  <label
                    className={`ai-vault-radio-row ${effectiveStorageMode === 'encrypted_device' ? 'is-active' : ''} ${!webCryptoAvailable || hasPassphraseProtection ? 'is-disabled' : ''}`}
                  >
                    <input
                      type="radio"
                      name="ai-vault-mode"
                      checked={effectiveStorageMode === 'encrypted_device'}
                      disabled={!webCryptoAvailable || hasPassphraseProtection}
                      onChange={() => setStorageChoice('encrypted_device')}
                    />
                    <span>{t('aiFilter.vault.modeDevice')}</span>
                  </label>

                  <label
                    className={`ai-vault-radio-row ${effectiveStorageMode === 'encrypted_passphrase' ? 'is-active' : ''} ${!webCryptoAvailable ? 'is-disabled' : ''}`}
                  >
                    <input
                      type="radio"
                      name="ai-vault-mode"
                      checked={effectiveStorageMode === 'encrypted_passphrase'}
                      disabled={!webCryptoAvailable}
                      onChange={() => setStorageChoice('encrypted_passphrase')}
                    />
                    <span>{t('aiFilter.vault.modePassphrase')}</span>
                  </label>

                  <label
                    className={`ai-vault-radio-row ${effectiveStorageMode === 'ram_only' ? 'is-active' : ''}`}
                  >
                    <input
                      type="radio"
                      name="ai-vault-mode"
                      checked={effectiveStorageMode === 'ram_only'}
                      onChange={() => setStorageChoice('ram_only')}
                    />
                    <span>{t('aiFilter.vault.modeRamOnly')}</span>
                  </label>
                </div>

                {webCryptoAvailable &&
                  effectiveStorageMode === 'encrypted_passphrase' &&
                  !hasPassphraseProtection && (
                    <div className="ai-vault-passphrase-setup">
                      <div className="ai-vault-field">
                        <label htmlFor="ai-vault-new-passphrase">
                          {t('aiFilter.vault.passphraseField')}
                        </label>
                        <div className="ai-vault-input-row">
                          <input
                            id="ai-vault-new-passphrase"
                            type="password"
                            className="ai-vault-input"
                            placeholder={t('aiFilter.vault.passphrasePlaceholder')}
                            value={newPassphrase}
                            onChange={(e) => setNewPassphrase(e.target.value)}
                          />
                          <button
                            type="button"
                            className="ai-vault-primary-btn"
                            onClick={() => void handleEnablePassphrase()}
                            disabled={isEnablingPassphrase || newPassphrase.length < 4}
                          >
                            {isEnablingPassphrase && (
                              <IconLoader2 size={14} className="spin" />
                            )}
                            {t('aiFilter.vault.setPassphraseBtn')}
                          </button>
                        </div>
                      </div>
                      {passphraseError && (
                        <div className="ai-vault-notice ai-vault-notice--error" role="alert">
                          {passphraseError}
                        </div>
                      )}
                    </div>
                  )}
              </div>

              {/* Add New Key Form */}
              <div className="ai-vault-section">
                <h5 className="ai-vault-section-title">
                  <IconKey size={15} color="var(--ai-primary)" />
                  {t('aiFilter.vault.addKey')}
                </h5>

                <div className="ai-vault-field">
                  <label htmlFor="ai-vault-key-label">{t('aiFilter.vault.labelField')}</label>
                  <input
                    id="ai-vault-key-label"
                    type="text"
                    className="ai-vault-input"
                    placeholder={t('aiFilter.vault.labelPlaceholder')}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </div>

                <div className="ai-vault-field">
                  <label htmlFor="ai-vault-key-secret">{t('aiFilter.vault.keyField')}</label>
                  <div className="ai-vault-input-row">
                    <input
                      id="ai-vault-key-secret"
                      type={showSecret ? 'text' : 'password'}
                      className="ai-vault-input ai-vault-input--mono"
                      placeholder={t('aiFilter.vault.keyPlaceholder')}
                      value={rawSecret}
                      onChange={(e) => {
                        setRawSecret(e.target.value);
                        setFormError(null);
                      }}
                      onKeyDown={(e) => e.key === 'Enter' && void handleSaveAndTest()}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      className="ai-vault-icon-btn"
                      onClick={() => setShowSecret((v) => !v)}
                      aria-label={
                        showSecret
                          ? t('aiFilter.vault.hideSecret')
                          : t('aiFilter.vault.showSecret')
                      }
                    >
                      {showSecret ? <IconEyeOff size={15} /> : <IconEye size={15} />}
                    </button>
                    <button
                      type="button"
                      className="ai-vault-icon-btn"
                      onClick={() => void handlePasteKey()}
                    >
                      <IconClipboard size={14} />
                      {t('aiFilter.vault.paste')}
                    </button>
                  </div>
                </div>

                <div className="ai-vault-field">
                  <label htmlFor="ai-vault-project-group">
                    {t('aiFilter.vault.projectGroupField')}
                  </label>
                  <input
                    id="ai-vault-project-group"
                    type="text"
                    className="ai-vault-input"
                    placeholder={t('aiFilter.vault.projectGroupPlaceholder')}
                    value={projectGroup}
                    onChange={(e) => setProjectGroup(e.target.value)}
                  />
                </div>

                {formError && (
                  <div className="ai-vault-notice ai-vault-notice--error" role="alert">
                    <IconAlertTriangle size={15} style={{ flexShrink: 0 }} />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="ai-vault-actions-row">
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ai-vault-ext-link"
                  >
                    <IconExternalLink size={14} />
                    {t('aiFilter.vault.getKeyLink')}
                  </a>

                  <button
                    type="button"
                    className="ai-vault-primary-btn"
                    onClick={() => void handleSaveAndTest()}
                    disabled={!rawSecret.trim() || isSaving}
                  >
                    {isSaving ? (
                      <IconLoader2 size={15} className="spin" />
                    ) : (
                      <IconCheck size={15} />
                    )}
                    {isSaving
                      ? t('aiFilter.vault.saving')
                      : t('aiFilter.vault.saveAndTest')}
                  </button>
                </div>
              </div>
            </>
          )}

          {/* Saved Keys List */}
          <div className="ai-vault-section">
            <h5 className="ai-vault-section-title">
              {t('aiFilter.vault.savedKeysTitle', { count: keyProfiles.length })}
            </h5>

            {keyProfiles.length === 0 ? (
              <div className="ai-vault-empty">{t('aiFilter.vault.emptyKeys')}</div>
            ) : (
              <div className="ai-vault-key-list">
                {keyProfiles.map((k) => {
                  const isSelected = activeKeyId === k.id;
                  const isCorrupted = k.lastValidationStatus === 'corrupted_unreadable';
                  const isConfirmingDelete = confirmDeleteId === k.id;

                  return (
                    <div
                      key={k.id}
                      className={`ai-vault-key-card ${isSelected ? 'is-selected' : ''} ${isCorrupted ? 'is-corrupted' : ''}`}
                    >
                      <div className="ai-vault-key-top">
                        <label className="ai-vault-key-radio">
                          <input
                            type="radio"
                            name="ai-active-key"
                            checked={isSelected}
                            disabled={isPassphraseLocked || isCorrupted}
                            onChange={() => void handleSelectKey(k.id)}
                          />
                          <span className="ai-vault-key-label">{k.label}</span>
                        </label>

                        <div className="ai-vault-badges">
                          {k.lastValidationStatus === 'valid' && (
                            <span className="ai-vault-badge ai-vault-badge--valid">
                              {t('aiFilter.vault.statusValid')}
                            </span>
                          )}
                          {k.lastValidationStatus === 'invalid' && (
                            <span className="ai-vault-badge ai-vault-badge--invalid">
                              {t('aiFilter.vault.statusInvalid')}
                            </span>
                          )}
                          {k.lastValidationStatus === 'untested' && (
                            <span className="ai-vault-badge">
                              {t('aiFilter.vault.statusUntested')}
                            </span>
                          )}
                          {isCorrupted && (
                            <span className="ai-vault-badge ai-vault-badge--corrupted">
                              {t('aiFilter.vault.statusCorrupted')}
                            </span>
                          )}
                          {k.storageMode === 'ram_only' && (
                            <span className="ai-vault-badge ai-vault-badge--ram">
                              RAM
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="ai-vault-key-meta">
                        <span>{k.maskedKey}</span>
                        <span>·</span>
                        <span>
                          {k.storageMode === 'ram_only'
                            ? t('aiFilter.vault.sessionOnly')
                            : k.lastValidatedAt
                              ? t('aiFilter.vault.validatedAgo', {
                                  time: formatRelativeAge(k.lastValidatedAt, nowMs),
                                })
                              : t('aiFilter.vault.statusUntested')}
                        </span>
                      </div>

                      {isCorrupted && (
                        <div className="ai-vault-notice ai-vault-notice--error">
                          {t('aiFilter.vault.corruptedHint')}
                        </div>
                      )}

                      {isConfirmingDelete ? (
                        <div className="ai-vault-delete-confirm">
                          <span>
                            {t('aiFilter.vault.deleteConfirm', { label: k.label })}
                          </span>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <Button
                              variant="danger"
                              onClick={() => void handleDeleteKey(k.id)}
                              style={{ padding: '3px 8px', fontSize: '0.74rem' }}
                            >
                              {t('common.yesDelete')}
                            </Button>
                            <Button
                              variant="secondary"
                              onClick={() => setConfirmDeleteId(null)}
                              style={{ padding: '3px 8px', fontSize: '0.74rem' }}
                            >
                              {t('common.cancel')}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="ai-vault-key-actions">
                          {!isCorrupted && !isPassphraseLocked && (
                            <button
                              type="button"
                              className="ai-vault-icon-btn"
                              onClick={() => void handleTestKey(k.id)}
                              disabled={testingKeyId === k.id}
                            >
                              {testingKeyId === k.id && (
                                <IconLoader2 size={13} className="spin" />
                              )}
                              {testingKeyId === k.id
                                ? t('aiFilter.vault.testing')
                                : t('aiFilter.vault.testKey')}
                            </button>
                          )}
                          <button
                            type="button"
                            className="ai-vault-icon-btn"
                            onClick={() =>
                              isCorrupted
                                ? void handleDeleteKey(k.id)
                                : setConfirmDeleteId(k.id)
                            }
                            aria-label={t('common.delete')}
                          >
                            <IconTrash size={14} color="var(--danger)" />
                            {isCorrupted
                              ? t('aiFilter.vault.purgeKey')
                              : t('common.delete')}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="ai-vault-notice ai-vault-notice--info">
            <IconShieldLock size={16} style={{ flexShrink: 0, marginTop: '2px', color: 'var(--ai-primary)' }} />
            <span>{t('aiFilter.vault.securityNote')}</span>
          </div>
        </div>
      </div>
    </div>
  );
}