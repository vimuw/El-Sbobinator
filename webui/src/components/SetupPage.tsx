import { useState } from 'react';
import { motion } from 'motion/react';
import { AlertCircle, ArrowRight, CheckCircle2, ExternalLink, Eye, EyeOff, Loader2 } from 'lucide-react';
import type { ValidationCheck } from '../bridge';
import { GEMINI_KEY_PATTERN } from '../utils';
import { BrandLogo } from './BrandLogo';
import { SetupErrorNotice } from './SetupErrorNotice';
import { fadeUp } from '../motion';
import { useChangedSinceMount } from '../hooks/useChangedSinceMount';
import { WEB_PRIVACY_PATH } from '../branding';

interface SetupPageProps {
  onSaved: (key: string, model?: string) => void;
  preferredModel: string;
  fallbackKeys: string[];

}

export function SetupPage({
  onSaved,
  preferredModel,
  fallbackKeys,

}: SetupPageProps) {
  const [setupKeyInput, setSetupKeyInput] = useState('');
  const [setupKeyShowRaw, setSetupKeyShowRaw] = useState(false);
  const visibilitySwap = useChangedSinceMount(setupKeyShowRaw) ? ' icon-swap-in' : '';
  const [setupKeySaving, setSetupKeySaving] = useState(false);
  const [setupKeyError, setSetupKeyError] = useState<ValidationCheck | null>(null);
  // The Gemini API terms ask for users of 18 or older and leave the key's plan to its owner:
  // the first save asks for both, as one confirmation.
  const [termsAccepted, setTermsAccepted] = useState(false);
  const setLocalError = (message: string) => setSetupKeyError({ id: 'setup', label: 'Configurazione', status: 'error', message });

  const trimmedKey = setupKeyInput.trim();
  const isValidFormat = GEMINI_KEY_PATTERN.test(trimmedKey);
  const canSave = trimmedKey.length > 0 && isValidFormat && termsAccepted && !setupKeySaving;
  // The status line under the field also tells the save button why it is off.
  const showKeyStatus = trimmedKey.length > 0 && !setupKeyError;

  const handleSetupSave = async () => {
    if (setupKeySaving || !termsAccepted) return;
    setSetupKeySaving(true);
    setSetupKeyError(null);
    try {
      if (!window.pywebview?.api?.save_settings) {
        setLocalError('Salvataggio non disponibile: impostazioni non salvate.');
        return;
      }

      let result;
      try {
        result = await window.pywebview.api.save_settings(
          trimmedKey,
          fallbackKeys,
          preferredModel,

        );
      } catch (e: unknown) {
        setLocalError(`Errore salvataggio: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      if (!result?.ok) {
        setLocalError(`Errore salvataggio: ${result?.error || 'errore sconosciuto'}`);
        return;
      }
      onSaved(trimmedKey, preferredModel);
    } finally {
      setSetupKeySaving(false);
    }
  };

  return (
    // The page's shared entrance, as the dashboard's: a short rise, not a slide.
    <motion.div
      {...fadeUp}
      className="w-full max-w-2xl mx-auto"
    >
      {/* Document Header. The first screen of every new visitor, and the one search engines
          index (they keep no key): it says what the app does before asking for anything. */}
      <div className="space-y-3 text-left">
        {/* The dashboard's mascot: same wave on arrival, rotating hover gestures and five click animations in turn. */}
        <BrandLogo size={52} variant="home" welcome mood={setupKeyError ? 'alert-error' : undefined} />
        <div className="space-y-1.5">
          <h1 className="page-title">
            Dalle lezioni registrate alle sbobine
          </h1>
          <p className="text-base leading-relaxed text-[var(--text-muted)]" data-testid="setup-intro">
            El Sbobinator trascrive con Google Gemini l’audio o il video di una lezione e lo riordina in una sbobina dettagliata e fedele all’audio, con capitoli ed elenchi. L’app non costa nulla: usa Gemini con la tua chiave API. Costi, limiti e condizioni dipendono dal tuo progetto Google.
          </p>
        </div>
      </div>

      {/* Main Setup Section */}
      <section className="mt-6 space-y-1.5" aria-labelledby="setup-key-title">
        {/* The explanation reads as its own paragraph: more room above the field than within it. */}
        <div className="space-y-3">
          <div className="space-y-1.5">
            <h2 id="setup-key-title" className="dashboard-section-title">
              Configura la tua API Key
            </h2>
            <p className="text-sm leading-relaxed text-[var(--text-muted)]" data-testid="setup-key-explainer">
              La chiave API è un codice personale che crei con il tuo account Google: permette a El Sbobinator di usare Gemini per conto tuo, con le quote e i costi del progetto Google a cui appartiene.
            </p>
          </div>
          {/* The confirmation the save needs comes before the field and the save, in reading and
              Tab order: once ticked, the enabled button is the next stop after the field. */}
          <label className="setup-terms-check" data-testid="setup-terms-check">
            <input
              type="checkbox"
              checked={termsAccepted}
              disabled={setupKeySaving}
              onChange={e => setTermsAccepted(e.target.checked)}
            />
            <span>
              Ho almeno 18 anni e accetto le{' '}
              <a href={`${WEB_PRIVACY_PATH}#condizioni`} target="_blank" rel="noopener noreferrer" className="font-medium text-[var(--accent-text)] hover:underline">
                condizioni d’uso
              </a>
              , comprese quelle di Google per la mia chiave.
            </span>
          </label>
          <label htmlFor="gemini-setup-api-key" className="sr-only">
            Chiave API Gemini
          </label>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <div className="relative flex-1">
              <input
                id="gemini-setup-api-key"
                type="text"
                data-masked={!setupKeyShowRaw ? 'true' : 'false'}
                value={setupKeyInput}
                disabled={setupKeySaving}
                onChange={e => {
                  setSetupKeyInput(e.target.value);
                  setSetupKeyError(null);
                }}
                onKeyDown={async e => {
                  if (e.key !== 'Enter') return;
                  if (!GEMINI_KEY_PATTERN.test(setupKeyInput.trim())) return;
                  if (setupKeySaving || !termsAccepted) return;
                  await handleSetupSave();
                }}
                placeholder="Incolla qui la tua API Key (AIzaSy… o AQ.…)"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                className={`app-input is-settings-input setup-key-input ${
                  !setupKeyShowRaw ? 'obscured-text' : ''
                } ${trimmedKey ? (isValidFormat ? 'is-valid' : 'is-warning') : ''}`}
              />
              {/* The same round toggle as the key field in Impostazioni, reachable with Tab too. It sits
                  inside the field's 2.5rem right padding (index.css), so right-1 + w-9 is exactly 40px. */}
              <button
                type="button"
                onClick={() => setSetupKeyShowRaw(v => !v)}
                className="touch-hit absolute right-1 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                aria-label={setupKeyShowRaw ? 'Nascondi chiave' : 'Mostra chiave'}
                title={setupKeyShowRaw ? 'Nascondi chiave' : 'Mostra chiave'}
              >
                {setupKeyShowRaw ? <EyeOff className={`w-4 h-4${visibilitySwap}`} aria-hidden="true" /> : <Eye className={`w-4 h-4${visibilitySwap}`} aria-hidden="true" />}
              </button>
            </div>

            <button
              type="button"
              disabled={!canSave}
              aria-describedby={showKeyStatus ? 'setup-key-status' : undefined}
              onClick={handleSetupSave}
              className="settings-pill-button setup-save-button"
            >
              {setupKeySaving ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
              ) : (
                <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span>{setupKeySaving ? 'Salvataggio…' : 'Salva e inizia'}</span>
            </button>
          </div>
        </div>

        {showKeyStatus ? (
          <div
            id="setup-key-status"
            className={`flex items-start gap-1.5 text-xs font-medium transition-opacity ${
              isValidFormat ? 'text-[var(--success-text)]' : 'text-[var(--warning-text)]'
            }`}
          >
            {isValidFormat ? (
              <CheckCircle2 className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
            )}
            {/* Wraps instead of truncating: on a 320px phone the invalid-format line is wider than
                the row, and cutting it lost the AQ.… example it exists to give. */}
            <span className="min-w-0" data-testid="setup-key-status-text">
              {isValidFormat
                ? termsAccepted
                  ? 'Formato valido — premi Salva per continuare'
                  : 'Formato valido — spunta la conferma'
                : 'Formato non valido — le chiavi iniziano con AIzaSy… o AQ.…'}
            </span>
          </div>
        ) : null}

        {setupKeyError && (
          <SetupErrorNotice check={setupKeyError} apiKey={trimmedKey} />
        )}

        {(
          <p className="text-xs text-[var(--text-muted)]" data-testid="setup-browser-key-note">
            La chiave resta solo in questo browser e viene inviata solo a Google. Su un dispositivo condiviso rimuovila da Impostazioni quando hai finito.
          </p>
        )}
      </section>

      {/* Callout Guide */}
      <section className="setup-guide mt-4" aria-labelledby="setup-guide-title">
        <h2 id="setup-guide-title" className="dashboard-section-title">
          Come ottenere la chiave in 1 minuto
        </h2>
        <ol className="flex flex-col gap-2.5 text-xs text-[var(--text-secondary)]">
          <li className="flex items-start gap-3">
            <span className="setup-guide-step" aria-hidden="true">
              1
            </span>
            <span className="leading-snug pt-0.5">
              Vai su{' '}
              <a
                href="https://aistudio.google.com/apikey"
                onClick={e => {
                  e.preventDefault();
                  window.pywebview?.api?.open_url?.('https://aistudio.google.com/apikey');
                }}
                className="font-medium text-[var(--accent-text)] hover:underline inline-flex items-center gap-0.5"
              >
                <span>aistudio.google.com/apikey</span>
                <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
              </a>
            </span>
          </li>
          <li className="flex items-start gap-3">
            <span className="setup-guide-step" aria-hidden="true">
              2
            </span>
            <span className="leading-snug pt-0.5">
              Clicca <strong className="font-semibold text-[var(--text-primary)]">&quot;Create API key&quot;</strong> e copia la chiave
            </span>
          </li>
          <li className="flex items-start gap-3">
            <span className="setup-guide-step" aria-hidden="true">
              3
            </span>
            <span className="leading-snug pt-0.5">
              Incollala nel campo qui sopra, spunta la conferma e premi <strong className="font-semibold text-[var(--text-primary)]">Salva e inizia</strong>
            </span>
          </li>
        </ol>
      </section>
    </motion.div>
  );
}
