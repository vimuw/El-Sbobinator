import { reportClientError } from '../../../diagnostics';
import React, { useState, useMemo, useCallback } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Plus,
  ExternalLink,
  Eye,
  EyeOff,
  Copy,
  Check,
  ArrowUp,
  ArrowDown,
  Star,
  Loader2,
  Trash2,
  RefreshCw,
  KeyRound,
} from 'lucide-react';
import { ConfirmActionModal } from '../ConfirmActionModal';
import { QuotasSection } from './QuotasSection';
import { SettingsSectionHeading, StatusBadge } from './SettingsLayout';
import { UnsavedSectionMark } from './UnsavedSectionMark';
import { KebabMenu, type KebabMenuItem } from '../../KebabMenu';
import { DEFAULT_MODEL, GEMINI_KEY_PATTERN, getModelDisplayName } from '../../../utils';
import type { ApiUsageResult, CredentialProfile } from '../../../bridge';

import { DEFAULT_QUOTA_RESET_INFO, isCredentialUsableForModel } from './credentialAvailability';
import { useChangedSinceMount } from '../../../hooks/useChangedSinceMount';

export interface ApiKeySectionProps {
  apiKey: string;
  setApiKey: (key: string) => void;
  fallbackKeys: string[];
  setFallbackKeys: (keys: string[]) => void;
  apiUsage?: ApiUsageResult | null;
  isLoadingUsage?: boolean;
  onRefreshUsage?: () => void;
  preferredModel?: string;
  statusSummary?: React.ReactNode;
  /** A key added, removed or reordered since the settings opened, until "Salva e Chiudi". */
  unsaved?: boolean;
}

interface DeleteKeyTarget {
  type: 'primary' | 'fallback';
  index?: number;
  label: string;
  maskedKey: string;
}

export const ApiKeySection: React.FC<ApiKeySectionProps> = React.memo(({
  apiKey,
  setApiKey,
  fallbackKeys,
  setFallbackKeys,
  apiUsage,
  isLoadingUsage = false,
  onRefreshUsage,
  preferredModel,
  statusSummary,
  unsaved = false,
}) => {
  const [newKeyInput, setNewKeyInput] = useState('');
  const [notice, setNotice] = useState<{ type: 'error' | 'warning'; message: string } | null>(null);
  const [showNewKeyInput, setShowNewKeyInput] = useState(false);
  const visibilitySwap = useChangedSinceMount(showNewKeyInput) ? ' icon-swap-in' : '';
  const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteKeyTarget | null>(null);

  const cleanedFallbackKeys = useMemo(
    () => fallbackKeys.map(k => k.trim()).filter(Boolean),
    [fallbackKeys]
  );

  const hasPrimaryConfigured = Boolean(apiKey.trim());
  const totalKeysCount = (hasPrimaryConfigured ? 1 : 0) + cleanedFallbackKeys.length;

  const credentials: CredentialProfile[] = useMemo(() => {
    if (apiUsage?.credentials && apiUsage.credentials.length > 0) {
      return apiUsage.credentials;
    }
    if (apiUsage?.keys && apiUsage.keys.length > 0) {
      return apiUsage.keys.map((k, idx) => ({
        id: k.id,
        masked_key: k.masked_key,
        label: k.label,
        is_primary: k.is_primary,
        operational_status: (k.operational_status ||
          (Object.values(k.models || {}).some(m => m.is_exhausted)
            ? 'temporarily_failing'
            : 'active')) as CredentialProfile['operational_status'],
        key_type: (idx === 0 ? 'standard_legacy' : 'unknown') as CredentialProfile['key_type'],
        project_id: null,
        last_error_message: null,
      }));
    }
    return [];
  }, [apiUsage]);

  const getCredentialFor = useCallback(
    (rawKey: string, isPrimary: boolean, fallbackIdx?: number): CredentialProfile | undefined => {
      if (credentials.length === 0) return undefined;
      if (rawKey) {
        const suffix = rawKey.slice(-4);
        const found = credentials.find(c => c.masked_key?.endsWith(suffix));
        if (found) return found;
      }
      if (isPrimary) {
        return credentials.find(c => c.is_primary);
      }
      if (fallbackIdx !== undefined) {
        const nonPrimary = credentials.filter(c => !c.is_primary);
        return nonPrimary[fallbackIdx];
      }
      return undefined;
    },
    [credentials]
  );

  const processKeys = (candidates: string[]) => {
    if (candidates.length === 0) return;

    const primaryKeyTrimmed = apiKey.trim();
    const isPrimaryEmpty = !primaryKeyTrimmed;

    if (candidates.length === 1) {
      const cand = candidates[0];
      if (!GEMINI_KEY_PATTERN.test(cand)) {
        setNotice({
          type: 'error',
          message: 'Formato API key non valido (deve iniziare con "AIzaSy" o "AQ.")',
        });
        return;
      }

      if (isPrimaryEmpty) {
        setApiKey(cand);
        setNewKeyInput('');
        setShowNewKeyInput(false);
        setNotice(null);
        return;
      }

      if (primaryKeyTrimmed && cand === primaryKeyTrimmed) {
        setNotice({
          type: 'error',
          message: 'Questa chiave è già impostata come chiave principale.',
        });
        return;
      }
      if (cleanedFallbackKeys.includes(cand)) {
        setNotice({
          type: 'error',
          message: 'Questa chiave è già presente tra le riserve.',
        });
        return;
      }

      setFallbackKeys([...cleanedFallbackKeys, cand]);
      setNewKeyInput('');
      setShowNewKeyInput(false);
      setNotice(null);
      return;
    }

    const newValidKeys: string[] = [];
    let skippedCount = 0;
    let nextPrimary = isPrimaryEmpty ? '' : primaryKeyTrimmed;

    for (const cand of candidates) {
      if (!GEMINI_KEY_PATTERN.test(cand)) {
        skippedCount++;
        continue;
      }
      if (isPrimaryEmpty && !nextPrimary) {
        nextPrimary = cand;
        continue;
      }
      if (nextPrimary && cand === nextPrimary) {
        skippedCount++;
        continue;
      }
      if (cleanedFallbackKeys.includes(cand) || newValidKeys.includes(cand)) {
        skippedCount++;
        continue;
      }
      newValidKeys.push(cand);
    }

    if (isPrimaryEmpty && nextPrimary) {
      setApiKey(nextPrimary);
    }

    if (newValidKeys.length > 0 || (isPrimaryEmpty && nextPrimary)) {
      if (newValidKeys.length > 0) {
        setFallbackKeys([...cleanedFallbackKeys, ...newValidKeys]);
      }
      setNewKeyInput('');
      setShowNewKeyInput(false);
      const totalAdded = (isPrimaryEmpty && nextPrimary ? 1 : 0) + newValidKeys.length;
      if (skippedCount > 0) {
        setNotice({
          type: 'warning',
          message: `${totalAdded} ${totalAdded === 1 ? 'chiave aggiunta' : 'chiavi aggiunte'}. ${skippedCount} ${skippedCount === 1 ? 'ignorata' : 'ignorate'} (non valida o già presente).`,
        });
      } else {
        setNotice(null);
      }
    } else {
      setNotice({
        type: 'error',
        message: 'Nessuna chiave valida aggiunta: le chiavi inserite sono già presenti o non valide.',
      });
    }
  };

  const handleAddKey = () => {
    const raw = newKeyInput.trim();
    if (!raw) return;

    const candidates = raw
      .split(/[\r\n,;\s]+/)
      .map(k => k.trim())
      .filter(Boolean);

    processKeys(candidates);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData?.getData('text');
    if (!text) return;

    const candidates = text
      .split(/[\r\n,;\s]+/)
      .map(k => k.trim())
      .filter(Boolean);

    if (candidates.length > 1) {
      e.preventDefault();
      processKeys(candidates);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddKey();
    }
  };

  const handlePromoteToPrimary = (index: number) => {
    const targetKey = cleanedFallbackKeys[index];
    if (!targetKey) return;

    const currentPrimary = apiKey.trim();
    const updatedFallbacks = [...cleanedFallbackKeys];

    if (currentPrimary) {
      updatedFallbacks[index] = currentPrimary;
    } else {
      updatedFallbacks.splice(index, 1);
    }

    setApiKey(targetKey);
    setFallbackKeys(updatedFallbacks);
    setNotice(null);
  };

  const handleMoveUp = (index: number) => {
    if (index <= 0) return;
    const updated = [...cleanedFallbackKeys];
    const temp = updated[index];
    updated[index] = updated[index - 1];
    updated[index - 1] = temp;
    setFallbackKeys(updated);
  };

  const handleMoveDown = (index: number) => {
    if (index >= cleanedFallbackKeys.length - 1) return;
    const updated = [...cleanedFallbackKeys];
    const temp = updated[index];
    updated[index] = updated[index + 1];
    updated[index + 1] = temp;
    setFallbackKeys(updated);
  };

  const handleCopyKey = async (rawKey: string, id: string) => {
    if (!rawKey) return;
    try {
      await navigator.clipboard.writeText(rawKey);
      setCopiedKeyId(id);
      setTimeout(() => {
        setCopiedKeyId(prev => (prev === id ? null : prev));
      }, 2000);
    } catch (e) {
      reportClientError('Failed to copy key to clipboard:', e);
    }
  };

  const handleConfirmDelete = () => {
    if (!deleteTarget) return;

    if (deleteTarget.type === 'primary') {
      if (cleanedFallbackKeys.length > 0) {
        const [firstReserve, ...rest] = cleanedFallbackKeys;
        setApiKey(firstReserve);
        setFallbackKeys(rest);
      } else {
        setApiKey('');
      }
    } else if (deleteTarget.type === 'fallback' && typeof deleteTarget.index === 'number') {
      const updated = cleanedFallbackKeys.filter((_, idx) => idx !== deleteTarget.index);
      setFallbackKeys(updated);
    }

    setDeleteTarget(null);
    setNotice(null);
  };

  const effectivePreferredModel = preferredModel || DEFAULT_MODEL;
  const preferredModelName = getModelDisplayName(effectivePreferredModel);

  const isCredWorkingForModel = useCallback(
    (c?: CredentialProfile) => isCredentialUsableForModel(c, effectivePreferredModel),
    [effectivePreferredModel]
  );

  const primaryCred = getCredentialFor(apiKey, true);

  // Ordered rotation: primary first, then reserves in priority order. The first usable
  // key for the selected model is the active one, the second is next in line.
  const rotation = [
    ...(hasPrimaryConfigured ? [{ id: 'primary', cred: primaryCred }] : []),
    ...cleanedFallbackKeys.map((k, idx) => ({ id: `fallback-${idx}`, cred: getCredentialFor(k, false, idx) })),
  ];
  const usableIds = rotation.filter(r => isCredWorkingForModel(r.cred)).map(r => r.id);
  const activeRowId = usableIds[0] ?? null;
  const nextRowId = usableIds[1] ?? null;
  const hasTelemetry = credentials.length > 0;

  const resetInfo = apiUsage?.next_reset_info || DEFAULT_QUOTA_RESET_INFO;

  // One badge per row, always about the selected model.
  const renderCredentialStatusBadge = (cred: CredentialProfile | undefined, rowId: string) => {
    if (isLoadingUsage) {
      return (
        <StatusBadge tone="neutral">
          <Loader2 className="w-3 h-3 animate-spin text-[var(--accent-text)]" />
          <span>Verifica...</span>
        </StatusBadge>
      );
    }

    const status = cred?.operational_status;
    if (status === 'invalid') return <StatusBadge tone="error">Non valida (401)</StatusBadge>;
    if (status === 'permission_denied') return <StatusBadge tone="error">Permesso negato (403)</StatusBadge>;
    if (status === 'request_error') return <StatusBadge tone="error">Errore richiesta (400)</StatusBadge>;

    if (cred && !isCredWorkingForModel(cred)) {
      const exhaustedModels = cred.exhausted_models || [];
      const message = (cred.last_error_message || '').toLowerCase();
      const isQuota =
        exhaustedModels.includes(effectivePreferredModel) ||
        !cred.last_error_message ||
        message.includes('quota') ||
        message.includes('rpd') ||
        cred.last_error_code === 429;
      if (!isQuota) {
        return (
          <StatusBadge tone="warning" title={cred.last_error_message || undefined}>
            Non disponibile (temporaneo)
          </StatusBadge>
        );
      }
      return (
        <StatusBadge tone="warning" title={`Quota giornaliera di ${preferredModelName} esaurita su questa chiave. ${resetInfo}.`}>
          Esaurita oggi
        </StatusBadge>
      );
    }

    if (rowId === activeRowId) {
      return (
        <StatusBadge tone="accent" title={`Le trascrizioni con ${preferredModelName} usano questa chiave`}>
          Attiva
        </StatusBadge>
      );
    }
    // Only the next key in line gets a quiet label: the row name already says "riserva".
    if (rowId === nextRowId) {
      return (
        <span
          className="text-caption text-[var(--text-secondary)]"
          title={`Subentra quando la chiave attiva esaurisce la quota di ${preferredModelName}`}
        >
          Prossima
        </span>
      );
    }
    return null;
  };

  // Quiet secondary line: exhaustion on models other than the selected one.
  const renderOtherModelsNote = (cred?: CredentialProfile) => {
    if (isLoadingUsage || !cred) return null;
    const exhausted = cred.exhausted_models || [];
    const others = exhausted.filter(m => m !== effectivePreferredModel);
    if (others.length === 0) return null;
    return (
      <span className="block mt-0.5 text-caption text-[var(--text-secondary)] leading-snug">
        {exhausted.includes(effectivePreferredModel) ? 'Esaurita anche su' : 'Esaurita su'}{' '}
        {others.map(getModelDisplayName).join(', ')}
      </span>
    );
  };

  // Two quiet lines above the list: today's availability, then how the rotation reads.
  const renderAvailabilitySummary = () => {
    if (totalKeysCount === 0) return null;
    const usableCount = usableIds.length;
    const noneUsable = hasTelemetry && usableCount === 0;
    // The model is picked in its own section; the full reset wording stays in the tooltip.
    const resetTime = resetInfo.match(/\b\d{1,2}:\d{2}\b/)?.[0];
    return (
      <div className="text-xs text-[var(--text-secondary)] leading-relaxed">
        {!isLoadingUsage && (
          <p
            className={noneUsable ? 'text-[var(--warning-text)]' : undefined}
            title={hasTelemetry ? `${preferredModelName}. ${resetInfo}` : preferredModelName}
            data-testid="api-key-availability"
          >
            {hasTelemetry
              ? `${usableCount} di ${totalKeysCount} ${totalKeysCount === 1 ? 'disponibile' : 'disponibili'} oggi${resetTime ? ` · si ricaricano alle ${resetTime}` : ''}`
              : 'Stato non ancora verificato'}
          </p>
        )}
        <p>Le chiavi di riserva subentrano in ordine quando la principale esaurisce la quota giornaliera.</p>
      </div>
    );
  };

  const primaryMaskedDisplay = apiKey
    ? `...${apiKey.slice(-4)}`
    : (primaryCred?.masked_key
        ? `...${primaryCred.masked_key.slice(-4)}`
        : '');

  const primaryKebabItems: KebabMenuItem[] = [
    ...(apiKey
      ? [
          {
            label: copiedKeyId === 'primary' ? 'Chiave copiata!' : 'Copia chiave',
            icon: copiedKeyId === 'primary' ? <Check className="w-3.5 h-3.5 text-[var(--success-text)] icon-check-draw" /> : <Copy className="w-3.5 h-3.5" />,
            onClick: () => handleCopyKey(apiKey, 'primary'),
          },
          { separator: true as const },
        ]
      : []),
    {
      label: 'Rimuovi chiave',
      icon: <Trash2 className="w-3.5 h-3.5" />,
      danger: true,
      onClick: () =>
        setDeleteTarget({
          type: 'primary',
          label: 'Chiave Principale',
          maskedKey: primaryMaskedDisplay,
        }),
    },
  ];

  return (
    <div className="space-y-3">
      {/* 1. Header: title and a quiet icon-only refresh, with the summary tucked right under it */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <SettingsSectionHeading icon={KeyRound} adornment={unsaved ? <UnsavedSectionMark /> : undefined}>
            Chiavi API
          </SettingsSectionHeading>

          {onRefreshUsage && (
            <button
              type="button"
              onClick={onRefreshUsage}
              disabled={isLoadingUsage}
              className="app-button-secondary is-settings-action shrink-0 -my-1"
              title={isLoadingUsage ? 'Verifica in corso…' : 'Verifica connessione'}
              aria-label="Verifica connessione"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingUsage ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Verifica</span>
            </button>
          )}
        </div>

        {renderAvailabilitySummary()}
      </div>

      {statusSummary}

      {/* 3. Structured Table (flat surface inside modal, avoiding nested card borders) */}
      <div className="rounded-lg divide-y divide-[var(--border-subtle)] overflow-hidden bg-[var(--bg-panel)]">
        {/* Row 1: Chiave Principale (if configured) */}
        {hasPrimaryConfigured ? (
          <div className="py-2 px-3.5 flex items-center justify-between gap-2.5 text-xs">
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="font-bold text-[var(--text-primary)]">Principale</span>

                <span className="font-mono text-caption text-[var(--text-secondary)] select-all">
                  {primaryMaskedDisplay}
                </span>
              </div>
              {renderOtherModelsNote(primaryCred)}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {renderCredentialStatusBadge(primaryCred, 'primary')}

              <div onClick={e => e.stopPropagation()}>
                <KebabMenu
                  items={primaryKebabItems}
                  ariaLabel="Opzioni chiave principale"
                  title="Opzioni chiave principale"
                />
              </div>
            </div>
          </div>
        ) : null}

        {/* Rows 2..N: Fallback Keys */}
        {cleanedFallbackKeys.map((key, idx) => {
          const rowId = `fallback-${key}`;
          const masked = `...${key.slice(-4)}`;
          const cred = getCredentialFor(key, false, idx);
          const label = `Chiave Riserva ${idx + 1}`;

          const fallbackKebabItems: KebabMenuItem[] = [
            {
              label: 'Imposta come principale',
              icon: <Star className="w-3.5 h-3.5" />,
              onClick: () => handlePromoteToPrimary(idx),
            },
            {
              label: 'Sposta su di priorità',
              icon: <ArrowUp className="w-3.5 h-3.5" />,
              disabled: idx === 0,
              onClick: () => handleMoveUp(idx),
            },
            {
              label: 'Sposta giù di priorità',
              icon: <ArrowDown className="w-3.5 h-3.5" />,
              disabled: idx === cleanedFallbackKeys.length - 1,
              onClick: () => handleMoveDown(idx),
            },
            { separator: true as const },
            {
              label: copiedKeyId === rowId ? 'Chiave copiata!' : 'Copia chiave',
              icon: copiedKeyId === rowId ? <Check className="w-3.5 h-3.5 text-[var(--success-text)] icon-check-draw" /> : <Copy className="w-3.5 h-3.5" />,
              onClick: () => handleCopyKey(key, rowId),
            },
            { separator: true as const },
            {
              label: 'Rimuovi chiave',
              icon: <Trash2 className="w-3.5 h-3.5" />,
              danger: true,
              onClick: () =>
                setDeleteTarget({
                  type: 'fallback',
                  index: idx,
                  label,
                  maskedKey: masked,
                }),
            },
          ];

          return (
            <div
              key={`${key}-${idx}`}
              className="py-2 px-3.5 flex items-center justify-between gap-2.5 text-xs"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <span className="font-bold text-[var(--text-primary)]">{`Riserva ${idx + 1}`}</span>

                  <span
                    className="font-mono text-caption text-[var(--text-secondary)] select-all"
                    title="Salvata in questo browser"
                  >
                    {masked}
                  </span>
                </div>
                {renderOtherModelsNote(cred)}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {renderCredentialStatusBadge(cred, `fallback-${idx}`)}

                <div onClick={e => e.stopPropagation()}>
                  <KebabMenu
                    items={fallbackKebabItems}
                    ariaLabel={`Opzioni ${label}`}
                    title={`Opzioni ${label}`}
                  />
                </div>
              </div>
            </div>
          );
        })}

        {/* Empty state inside the card table */}
        {totalKeysCount === 0 && (
          <div className="p-6 text-center text-xs text-[var(--text-secondary)] space-y-1">
            <p className="font-semibold text-[var(--text-primary)]">Nessuna chiave API configurata</p>
            <p>Inserisci la tua prima chiave API nel campo qui sotto per abilitare le trascrizioni.</p>
          </div>
        )}
      </div>

      {/* 4. Add Key Bar, stacked on narrow phones so the placeholder stays readable */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <input
            type={showNewKeyInput ? 'text' : 'password'}
            value={newKeyInput}
            onChange={e => {
              setNewKeyInput(e.target.value);
              if (notice) setNotice(null);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              hasPrimaryConfigured
                ? 'Aggiungi chiave di riserva (AIzaSy…)'
                : 'Inserisci chiave principale (AIzaSy…)'
            }
            aria-label={hasPrimaryConfigured ? 'Nuova chiave di riserva' : 'Nuova chiave API principale'}
            autoComplete="off"
            data-lpignore="true"
            data-1p-ignore="true"
            data-form-type="other"
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            className={`app-input is-settings-input pr-11 ${
              notice?.type === 'error' ? 'is-invalid' : ''
            }`}
          />
          <button
            type="button"
            onClick={() => setShowNewKeyInput(prev => !prev)}
            className="touch-hit absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            aria-label={showNewKeyInput ? 'Nascondi nuova chiave' : 'Mostra nuova chiave'}
            title={showNewKeyInput ? 'Nascondi nuova chiave' : 'Mostra nuova chiave'}
          >
            {showNewKeyInput ? <EyeOff className={`w-4 h-4${visibilitySwap}`} aria-hidden="true" /> : <Eye className={`w-4 h-4${visibilitySwap}`} aria-hidden="true" />}
          </button>
        </div>
        <button
          type="button"
          onClick={handleAddKey}
          disabled={!newKeyInput.trim()}
          className="settings-pill-button"
          aria-label={hasPrimaryConfigured ? 'Aggiungi chiave di riserva' : 'Aggiungi chiave principale'}
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Aggiungi</span>
        </button>
      </div>

      {/* Validation / Format Notice */}
      {notice && (
        <div
          className={`alert-card ${
            notice.type === 'warning' ? 'is-warning' : 'is-error'
          } text-xs flex-row items-center gap-2 py-2 px-3 animate-fade-in`}
        >
          {notice.type === 'warning' ? (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span className="font-medium leading-snug">{notice.message}</span>
        </div>
      )}

      {/* 5. AI Studio link beside the field it helps fill; the rotation note sits above the list */}
      <div className="text-xs leading-relaxed">
        <a
          href="https://aistudio.google.com/apikey"
          target="_blank"
          rel="noopener noreferrer"
          onClick={e => {
            e.preventDefault();
            window.pywebview?.api?.open_url?.('https://aistudio.google.com/apikey');
          }}
          className="font-medium underline hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer text-[var(--accent-text)] shrink-0"
        >
          <span>Crea una chiave su aistudio.google.com</span>
          <ExternalLink className="w-3 h-3 shrink-0" />
        </a>
      </div>

      <QuotasSection
        apiUsage={apiUsage}
        isLoadingUsage={isLoadingUsage}
        preferredModel={preferredModel}
      />

      <ConfirmActionModal
        isOpen={Boolean(deleteTarget)}
        title="Rimuovi chiave API"
        description={
          deleteTarget?.type === 'primary'
            ? cleanedFallbackKeys.length > 0
              ? `Sei sicuro di voler rimuovere la Chiave Principale (${deleteTarget.maskedKey})? La Chiave Riserva 1 verrà promossa automaticamente a nuova chiave principale.`
              : `Sei sicuro di voler rimuovere la Chiave Principale (${deleteTarget?.maskedKey})? Non sarà più possibile eseguire trascrizioni fino all'inserimento di una nuova chiave.`
            : `Sei sicuro di voler rimuovere ${deleteTarget?.label || 'questa chiave di riserva'} (${deleteTarget?.maskedKey})?`
        }
        confirmLabel="Rimuovi"
        cancelLabel="Annulla"
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
});

ApiKeySection.displayName = 'ApiKeySection';
