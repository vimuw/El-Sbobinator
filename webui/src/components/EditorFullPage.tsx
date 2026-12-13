import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ArrowLeft, Check, Copy, Download, FileText, ListTree, Loader2, Moon, MoreHorizontal, Search, Sun, TriangleAlert, X, ZoomIn } from 'lucide-react';
import type { Heading } from './RichTextEditor';
import { prepareHtmlForClipboardSync } from '../editorImages';
import { createNativeClipboardFormats, writeEditorClipboard } from '../editorClipboard';
import { downloadDocx } from '../docxExport';
import { prepareHtmlLineSpacing } from '../editorLineSpacing';
import { clipboardPlainText } from '../documentFormatting';
import { reportClientError } from '../diagnostics';
import { useTheme } from '../hooks/useTheme';
import { useKeyboardInsets } from '../hooks/useKeyboardInsets';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { useEditorAutosave, type EditorSaveController } from '../hooks/useEditorAutosave';
import { STORAGE_KEYS } from '../storageKeys';
import { isTouchWeb } from '../hostCapabilities';
import { EditorShortcuts } from './EditorShortcuts';
import { KebabMenu, type KebabMenuItem } from './KebabMenu';
import { ConfirmActionModal } from './modals/ConfirmActionModal';
import { ThemeToggleIcon } from './ThemeToggleIcon';
import { ZOOM_OPTIONS } from './editor/toolbar/formatOptions';
// Bundled with the editor page: a lazy player flashed "Caricamento player..." on every first open.
import { AudioDockEmpty } from './AudioDockEmpty';
import { AudioDockLoading } from './AudioDockLoading';
import type { AudioDockKind } from '../editorSessions';
import { AudioPlayer } from './AudioPlayer';
import { RichTextEditorChunk } from '../editorPreload';
import { DURATION, enterTransition, exitTransition } from '../motion';

// Shared with the idle warm-up, so a preloaded editor opens without the Suspense fallback.
const LazyRichTextEditor = RichTextEditorChunk.Component;

export interface EditorDocumentProps {
  content: string | null;
  title: string;
  htmlPath: string;
  initScrollTop?: number;
  initialSearchTerm?: string;
  /** Web with Drive sync: this sbobina changed on another device while open here. */
  changedElsewhere?: boolean;
  /** Renames the sbobina (title only); without it the title is plain text. Rejects with the message to show. */
  onRename?: (title: string) => Promise<void>;
}

export const RENAME_ERROR_NOTICE = 'Non è stato possibile rinominare la sbobina.';

// iPad, phones and Safari give Google Docs only HTML, whose images arrive grey or not at all.
export const COPY_IMAGES_NOTICE = 'Da iPad, telefono o Safari le immagini non arrivano in Google Docs con la copia. Usa “Scarica .docx” (l’icona di download) e apri il file con Google Docs: testo e immagini arrivano insieme.';
// On a phone the .docx waits under "…", not behind a header icon.
export const COPY_IMAGES_NOTICE_PHONE = 'Dal telefono le immagini non arrivano in Google Docs con la copia. Usa “Scarica .docx” dal menu “…” e apri il file con Google Docs: testo e immagini arrivano insieme.';
export const DOCX_ERROR_NOTICE = 'Non è stato possibile creare il file .docx. Riprova; se succede ancora, usa “Copia documento”.';

export const CHANGED_ELSEWHERE_NOTICE = 'Questa sbobina è stata modificata su un altro dispositivo. La nuova versione arriva quando chiudi l’editor; se intanto la modifichi anche qui, verranno tenute tutte e due (una con “(conflitto)” nel nome).';

export interface EditorAudioProps {
  src: string | null;
  relinkNeeded: boolean;
  loading?: boolean;
  /** The dock drawn while loading: the one this sbobina showed last time (a player by default). */
  expected?: AudioDockKind;
  warning?: string;
  onRelink: () => Promise<boolean | undefined>;
  /** Web: a copy of the playing file is kept in this browser (size in bytes). */
  kept?: boolean;
  size?: number;
  onKeepChange?: (keep: boolean) => Promise<boolean | undefined>;
  init: { time?: number; duration?: number; playbackRate?: number; volume?: number };
  onStateChange: (state: { currentTime: number; duration?: number; playbackRate: number; volume: number }) => void;
}

export interface EditorThemeProps {
  mode?: 'light' | 'dark';
  setMode?: React.Dispatch<React.SetStateAction<'light' | 'dark'>>;
}

export interface EditorFullPageProps {
  document?: EditorDocumentProps;
  audio?: EditorAudioProps;
  theme?: EditorThemeProps;
  onClose: () => void;
  onScrollTopChange?: (scrollTop: number) => void;
  saveControllerRef?: React.RefObject<EditorSaveController | null>;

  // Flat props for backwards compatibility
  previewContent?: string | null;
  previewTitle?: string;
  htmlPath?: string;
  audioSrc?: string | null;
  audioRelinkNeeded?: boolean;
  onRelink?: () => Promise<boolean | undefined>;
  previewInitAudio?: { time?: number; duration?: number; playbackRate?: number; volume?: number };
  previewInitScrollTop?: number | undefined;
  initialSearchTerm?: string;
  themeMode?: 'light' | 'dark';
  setThemeMode?: React.Dispatch<React.SetStateAction<'light' | 'dark'>>;
  onAudioStateChange?: (state: { currentTime: number; duration?: number; playbackRate: number; volume: number }) => void;
}

export function EditorFullPage({
  document: docProp,
  audio: audioProp,
  theme: themeProp,
  onClose,
  onScrollTopChange: propOnScrollTopChange,
  saveControllerRef,
  previewContent: flatPreviewContent,
  previewTitle: flatPreviewTitle,
  htmlPath: flatHtmlPath,
  audioSrc: flatAudioSrc,
  audioRelinkNeeded: flatAudioRelinkNeeded,
  onRelink: flatOnRelink,
  previewInitAudio: flatPreviewInitAudio,
  previewInitScrollTop: flatPreviewInitScrollTop,
  initialSearchTerm: flatInitialSearchTerm,
  themeMode: flatThemeMode,
  setThemeMode: flatSetThemeMode,
  onAudioStateChange: flatOnAudioStateChange,
}: EditorFullPageProps) {
  const previewContent = docProp?.content !== undefined ? docProp.content : (flatPreviewContent ?? null);
  const previewTitle = docProp?.title ?? flatPreviewTitle ?? '';
  const htmlPath = docProp?.htmlPath ?? flatHtmlPath ?? '';
  const previewInitScrollTop = docProp?.initScrollTop ?? flatPreviewInitScrollTop;
  const initialSearchTerm = docProp?.initialSearchTerm ?? flatInitialSearchTerm;
  const onRename = docProp?.onRename;

  const audioSrc = audioProp?.src !== undefined ? audioProp.src : (flatAudioSrc ?? null);
  const audioRelinkNeeded = audioProp?.relinkNeeded ?? flatAudioRelinkNeeded ?? false;
  const audioLoading = audioProp?.loading ?? false;
  const audioExpected = audioProp?.expected ?? 'player';
  const onRelink = audioProp?.onRelink ?? flatOnRelink ?? (() => Promise.resolve(undefined));
  const onKeepChange = audioProp?.onKeepChange;
  const previewInitAudio = audioProp?.init ?? flatPreviewInitAudio ?? {};
  const onAudioStateChange = audioProp?.onStateChange ?? flatOnAudioStateChange ?? (() => {});

  const propThemeMode = themeProp?.mode ?? flatThemeMode;
  const propSetThemeMode = themeProp?.setMode ?? flatSetThemeMode;
  const onScrollTopChange = propOnScrollTopChange ?? (() => {});
  // Only an editor with no theme from its host owns the page's theme.
  const fallbackTheme = useTheme({ owner: propThemeMode === undefined });
  const themeMode = propThemeMode ?? fallbackTheme.themeMode;
  const setThemeMode = propSetThemeMode ?? fallbackTheme.setThemeMode;
  const [isTocOpen, setIsTocOpen] = useState(false);
  // Each change opens find and replace in the editor once (the phone header menu).
  const [findRequest, setFindRequest] = useState(0);
  // The audio warning is closed per message: a new warning (another relink) shows again.
  const [dismissedAudioWarning, setDismissedAudioWarning] = useState('');
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [isCopied, setIsCopied] = useState(false);
  const [isCopying, setIsCopying] = useState(false);
  const isCopyingRef = useRef(false);
  const [exportNotice, setExportNotice] = useState('');
  // The title being typed after a click on it (null: the title is shown).
  const [titleDraft, setTitleDraftState] = useState<string | null>(null);
  // Read by the save, so the blur of a field that Enter or Escape just closed saves nothing again.
  const titleDraftRef = useRef<string | null>(null);
  const setTitleDraft = (draft: string | null) => {
    titleDraftRef.current = draft;
    setTitleDraftState(draft);
  };
  const [isRenaming, setIsRenaming] = useState(false);
  const isRenamingRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);
  const getHtmlRef = useRef<(() => string) | null>(null);
  // On a tablet the editor shrinks to the area above the on-screen keyboard, player included.
  const keyboard = useKeyboardInsets(true);
  const isPhone = usePhoneLayout();
  const footerRef = useRef<HTMLDivElement>(null);
  const [footerHeight, setFooterHeight] = useState(0);

  // The dock changes height with its state (player, relink prompt, warning), so measure it live.
  useEffect(() => {
    const footer = footerRef.current;
    if (!footer) return;
    const measure = () => setFooterHeight(Math.ceil(footer.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(footer);
    return () => observer.disconnect();
  }, []);

  const [zoomLevel, setZoomLevel] = useState<number>(() => {
    const stored = localStorage.getItem(STORAGE_KEYS.EDITOR_ZOOM);
    if (stored) {
      const n = parseInt(stored, 10);
      if (!isNaN(n) && n >= 50 && n <= 200) return n;
    }
    return 100;
  });

  // Desktop and tablet: the title bar folds away from the toolbar's button or Ctrl+Shift+F, as
  // "Hide the menus" does in Google Docs, and stays folded for the next sbobina. A phone keeps it:
  // its "…" menu holds the export, and its toolbar shows only while the text is edited.
  const [titleBarHidden, setTitleBarHidden] = useState(() => {
    try { return localStorage.getItem(STORAGE_KEYS.EDITOR_TITLE_BAR_HIDDEN_V1) === '1'; } catch (_) { return false; }
  });
  const toggleTitleBar = useCallback(() => {
    setTitleBarHidden(hidden => {
      const next = !hidden;
      try {
        if (next) localStorage.setItem(STORAGE_KEYS.EDITOR_TITLE_BAR_HIDDEN_V1, '1');
        else localStorage.removeItem(STORAGE_KEYS.EDITOR_TITLE_BAR_HIDDEN_V1);
      } catch (_) {}
      return next;
    });
  }, []);
  const showTitleBar = isPhone || !titleBarHidden;

  const handleZoomChange = useCallback((level: number) => {
    const clamped = Math.max(50, Math.min(200, level));
    setZoomLevel(clamped);
    try { localStorage.setItem(STORAGE_KEYS.EDITOR_ZOOM, String(clamped)); } catch (_) {}
  }, []);

  const zoomLevelRef = useRef(zoomLevel);
  useEffect(() => {
    zoomLevelRef.current = zoomLevel;
    // EDITOR_ZOOM_EVENT in imageDrag.ts, kept literal so the editor stays lazy.
    window.dispatchEvent(new Event('editor-zoom-change'));
  }, [zoomLevel]);

  useEffect(() => {
    if (copiedTimerRef.current) { window.clearTimeout(copiedTimerRef.current); copiedTimerRef.current = null; }
    setIsCopied(false);
    setExportNotice('');
    setIsTocOpen(false);
    titleDraftRef.current = null;
    setTitleDraftState(null);
  }, [previewContent]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  // The control that opened the editor (a session card, "Apri") gets the focus back on close.
  // The page behind is inert meanwhile, which only blurs it; App lifts inert in the same commit
  // that closes the editor, before this effect's cleanup runs.
  const rootRef = useRef<HTMLDivElement>(null);
  const isOpen = previewContent !== null;
  useEffect(() => {
    if (!isOpen) return;
    const active = document.activeElement;
    const opener = active instanceof HTMLElement && active !== document.body ? active : null;
    const root = rootRef.current;
    return () => {
      // Only when the focus is still in the editor or was dropped: never pull it out of elsewhere.
      const current = document.activeElement;
      const focusLeftInEditor = !current || current === document.body || Boolean(root?.contains(current));
      if (focusLeftInEditor && opener?.isConnected && !opener.closest('[inert]')) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  const [confirmDiscardClose, setConfirmDiscardClose] = useState(false);

  const {
    autosaveStatus,
    lastPersistedRef,
    scheduleAutosave,
    flushAndClose,
    forceClose,
    retryAutosave,
  } = useEditorAutosave({
    htmlPath,
    previewContent,
    getHtmlRef,
    onClose,
    saveControllerRef,
  });

  const handleRequestClose = useCallback(async () => {
    const closed = await flushAndClose();
    if (!closed) setConfirmDiscardClose(true);
  }, [flushAndClose]);

  useEffect(() => {
    if (autosaveStatus === 'saved') setConfirmDiscardClose(false);
  }, [autosaveStatus]);

  useEffect(() => {
    if (previewContent === null) return;
    const handler = (e: KeyboardEvent) => {
      // Open menus, the find bar and the discard confirm catch Escape before it gets here.
      // Through handleRequestClose a failed save asks before discarding the changes.
      if (e.key === 'Escape') { void handleRequestClose(); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (!isPhone) toggleTitleBar();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        handleZoomChange(zoomLevelRef.current + 10);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        e.preventDefault();
        handleZoomChange(zoomLevelRef.current - 10);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault();
        handleZoomChange(100);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [previewContent, handleRequestClose, handleZoomChange, isPhone, toggleTitleBar]);

  const handleCopy = async () => {
    if (isCopyingRef.current) return;
    isCopyingRef.current = true;
    setIsCopying(true);
    try {
      // The copy below blocks the page: let the button show it was pressed first.
      // execCommand('copy') still runs well within the click's user activation on Chromium;
      // WebKit (Safari, macOS WKWebView) only allows the copy while the click is handled.
      if (!/Apple/.test(navigator.vendor ?? '')) {
        await new Promise<void>(resolve => requestAnimationFrame(() => window.setTimeout(resolve)));
      }
      const rawHtml = getHtmlRef.current?.() ?? lastPersistedRef.current;
      const sourceRoot = document.querySelector<HTMLElement>('.tiptap-editor') ?? undefined;
      const clipboardHtml = prepareHtmlForClipboardSync(rawHtml, sourceRoot);
      // The native formats already carry the plain text; parse it separately only for the HTML fallback.
      let formats = createNativeClipboardFormats(clipboardHtml, sourceRoot, false, undefined, true);
      if (!formats) {
        const temp = document.createElement('div');
        temp.innerHTML = clipboardHtml;
        formats = { 'text/html': prepareHtmlLineSpacing(clipboardHtml), 'text/plain': clipboardPlainText(temp) };
      }
      await writeEditorClipboard(clipboardHtml, formats['text/plain'], sourceRoot, formats);
      if ((isTouchWeb() || /Apple/.test(navigator.vendor ?? '')) && /<img[\s>]/i.test(clipboardHtml)) setExportNotice(isPhone ? COPY_IMAGES_NOTICE_PHONE : COPY_IMAGES_NOTICE);
    } catch (error) {
      reportClientError('Clipboard error', error);
      return;
    } finally {
      isCopyingRef.current = false;
      setIsCopying(false);
    }
    setIsCopied(true);
    if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setIsCopied(false), 2000);
  };

  // Synchronous: Safari only lets the download start while the tap is being handled.
  const handleDownloadDocx = () => {
    try {
      const sourceRoot = document.querySelector<HTMLElement>('.tiptap-editor') ?? undefined;
      downloadDocx(getHtmlRef.current?.() ?? lastPersistedRef.current, previewTitle, sourceRoot);
      setExportNotice('');
    } catch (error) {
      reportClientError('Docx export error', error);
      setExportNotice(DOCX_ERROR_NOTICE);
    }
  };

  // Enter and leaving the field both save; an empty or unchanged name keeps the title as it was.
  const commitTitle = async () => {
    const draft = titleDraftRef.current;
    if (draft === null || isRenamingRef.current) return;
    const next = draft.trim();
    if (!onRename || !next || next === previewTitle) {
      setTitleDraft(null);
      return;
    }
    isRenamingRef.current = true;
    setIsRenaming(true);
    try {
      await onRename(next);
    } catch (error) {
      setExportNotice(error instanceof Error && error.message ? error.message : RENAME_ERROR_NOTICE);
    } finally {
      isRenamingRef.current = false;
      setIsRenaming(false);
      setTitleDraft(null);
    }
  };

  const scrollToHeading = (heading: Heading) => {
    const { text, level, id } = heading;
    const idx = headings.findIndex(h => h.id === id);
    if (idx === -1) return;
    const occurrencesBefore = headings
      .slice(0, idx)
      .filter(h => h.level === level && h.text.trim() === text.trim())
      .length;
    const els = Array.from(document.querySelectorAll(`.tiptap-editor h${level}`))
      .filter(el => el.textContent?.trim() === text.trim());
    els[occurrencesBefore]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const toggleTheme = () => setThemeMode(prev => prev === 'dark' ? 'light' : 'dark');
  // Export first, then the editing tools, then the preference. On a phone the copy is no longer the
  // whole export (images stay behind), so it sits by name beside the .docx instead of a filled pill.
  const phoneMenuItems: KebabMenuItem[] = [
    { label: 'Copia documento', icon: <Copy className="w-4 h-4" />, onClick: () => void handleCopy() },
    { label: 'Scarica .docx', icon: <Download className="w-4 h-4" />, onClick: handleDownloadDocx },
    { separator: true },
    { label: 'Indice', icon: <ListTree className="w-4 h-4" />, checked: isTocOpen, onClick: () => setIsTocOpen(p => !p) },
    { label: 'Trova e sostituisci', icon: <Search className="w-4 h-4" />, onClick: () => setFindRequest(n => n + 1) },
    { separator: true },
    // A view setting, not a text one: off the toolbar row, which then fits a phone without scrolling.
    {
      label: `Zoom ${zoomLevel}%`,
      icon: <ZoomIn className="w-4 h-4" />,
      children: ZOOM_OPTIONS.map(level => ({ label: `${level}%`, checked: level === zoomLevel, onClick: () => handleZoomChange(level) })),
    },
    {
      label: themeMode === 'dark' ? 'Tema chiaro' : 'Tema scuro',
      icon: themeMode === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />,
      onClick: toggleTheme,
    },
  ];

  return (
    <AnimatePresence>
      {previewContent !== null && (
        <motion.div
          ref={rootRef}
          className="editor-fullpage"
          style={keyboard.bottom ? { top: keyboard.top, bottom: keyboard.bottom } : undefined}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={enterTransition(DURATION.fast)}
        >
          <div className="editor-fullpage-header" hidden={!showTitleBar}>
            <button
              type="button"
              className="editor-fullpage-back"
              onClick={() => void handleRequestClose()}
              title={autosaveStatus === 'error' ? 'Chiudi editor (modifiche non salvate)' : 'Torna indietro'}
              aria-label={autosaveStatus === 'error' ? 'Chiudi editor (modifiche non salvate)' : 'Torna indietro'}
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            </button>

            <div className="editor-fullpage-title">
              <FileText className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              {/* Phone: cut short beside the editing tools, which keeps the lecture in view and the
                  header from looking empty; the whole title heads the "…" menu. */}
              {titleDraft !== null ? (
                // The hidden copy of the name sizes the field, so it grows with the typing instead
                // of jumping to its widest at the click.
                <span className="editor-fullpage-title-field" data-value={titleDraft}>
                <input
                  className="editor-fullpage-title-input"
                  type="text"
                  size={1}
                  value={titleDraft}
                  maxLength={200}
                  readOnly={isRenaming}
                  aria-label="Nome sbobina"
                  aria-busy={isRenaming}
                  autoFocus
                  onFocus={event => event.currentTarget.select()}
                  onChange={event => setTitleDraft(event.target.value)}
                  onBlur={() => void commitTitle()}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void commitTitle();
                    }
                    // Escape only drops the new name: the editor closes on a window-level Escape.
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      if (!isRenamingRef.current) setTitleDraft(null);
                    }
                  }}
                />
                </span>
              ) : onRename ? (
                <button
                  type="button"
                  className="editor-fullpage-title-button truncate"
                  title="Rinomina sbobina"
                  onClick={() => setTitleDraft(previewTitle)}
                >
                  {previewTitle}
                </button>
              ) : (
                <span className="truncate">{previewTitle}</span>
              )}
              <span
                className="editor-autosave-badge shrink-0"
                data-status={autosaveStatus}
                role="status"
                aria-label={
                  autosaveStatus === 'saving' ? 'Salvataggio in corso'
                  : autosaveStatus === 'error' ? 'Errore salvataggio'
                  : 'Modifiche salvate automaticamente'
                }
                style={{
                  color:
                    autosaveStatus === 'error' ? 'var(--error-text)'
                    : autosaveStatus === 'saved' ? 'var(--success-text)'
                    : 'var(--text-muted)',
                  borderColor:
                    autosaveStatus === 'error' ? 'var(--error-ring)'
                    : autosaveStatus === 'saved' ? 'var(--success-ring)'
                    : 'var(--border-subtle)',
                }}
              >
                {autosaveStatus === 'saving' ? (
                  <>
                    <Loader2 className="w-3 h-3 animate-spin mr-1.5" aria-hidden="true" />
                    <span className="editor-autosave-label">Salvataggio…</span>
                  </>
                ) : autosaveStatus === 'saved' ? (
                  <>
                    <Check className="w-3 h-3 mr-1.5" aria-hidden="true" />
                    <span className="editor-autosave-label">Salvato</span>
                  </>
                ) : autosaveStatus === 'error' ? (
                  <span>Errore salvataggio</span>
                ) : (
                  <>
                    <Check className="w-3 h-3 mr-1.5 opacity-60" aria-hidden="true" />
                    <span className="editor-autosave-label">Salvato</span>
                  </>
                )}
              </span>
              {/* The menu closes on the tap, so the phone confirms the copy here, beside the tools
                  and "…", where the eye still is. The title shortens for it, so they do not move. */}
              <AnimatePresence>
                {isPhone && isCopied && (
                  <motion.span
                    key="editor-copied-toast"
                    role="status"
                    data-testid="editor-copied-toast"
                    className="editor-copied-toast"
                    initial={{ opacity: 0, scale: 0.94 }}
                    animate={{ opacity: 1, scale: 1, transition: enterTransition(DURATION.state) }}
                    exit={{ opacity: 0, scale: 0.96, transition: exitTransition }}
                  >
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Copiato!
                  </motion.span>
                )}
              </AnimatePresence>
            </div>

            <div className="editor-fullpage-actions">
              {!isPhone && (
                <button
                  type="button"
                  onClick={handleDownloadDocx}
                  className="settings-pill-button editor-fullpage-docx"
                  title="Scarica un file Word (.docx) con testo e immagini: aprilo con Google Docs, anche da iPad o telefono."
                  aria-label="Scarica .docx"
                >
                  <Download className="w-4 h-4" />
                  <span className="editor-fullpage-copy-label">Scarica .docx</span>
                </button>
              )}
              {!isPhone && (
                <button
                  onClick={() => void handleCopy()}
                  type="button"
                  className={`icon-button editor-fullpage-copy${isCopied ? ' is-copied' : ''}`}
                  title={isCopied ? 'Copiato!' : 'Copia tutto il documento mantenendo la formattazione, pronto da incollare in Google Docs o Word.'}
                  aria-label="Copia documento"
                  aria-busy={isCopying}
                >
                  {isCopied ? <Check className="w-4 h-4" /> : isCopying ? <Loader2 className="w-4 h-4 animate-spin" /> : <Copy className="w-4 h-4" />}
                  <span className="editor-fullpage-copy-label">{isCopied ? 'Copiato!' : 'Copia documento'}</span>
                </button>
              )}
              {isPhone ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setIsTocOpen(p => !p)}
                    className={`editor-button editor-fullpage-menu${isTocOpen ? ' is-active' : ''}`}
                    title="Indice"
                    aria-label="Indice del documento"
                    aria-expanded={isTocOpen}
                  >
                    <ListTree className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <KebabMenu
                    items={phoneMenuItems}
                    heading={previewTitle}
                    icon={<MoreHorizontal className="w-4 h-4" />}
                    buttonClassName="editor-fullpage-menu"
                    ariaLabel="Altre opzioni"
                  />
                </div>
              ) : (
                <div className="editor-fullpage-utilities">
                  <EditorShortcuts audioAvailable={Boolean(audioSrc)} />
                  <button
                    onClick={toggleTheme}
                    className="icon-button theme-toggle-btn"
                    aria-label={themeMode === 'dark' ? 'Attiva tema chiaro' : 'Attiva tema scuro'}
                    title={themeMode === 'dark' ? 'Tema chiaro' : 'Tema scuro'}
                  >
                    <ThemeToggleIcon themeMode={themeMode} className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          </div>

          {autosaveStatus === 'error' && (
            <div role="alert" data-testid="editor-autosave-error-banner" className="editor-audio-warning">
              <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <p className="min-w-0 flex-1">
                Impossibile salvare automaticamente le modifiche in questo browser. Riprova o scarica una copia di sicurezza.
              </p>
              <button
                type="button"
                onClick={() => void retryAutosave()}
                className="queue-text-button is-accent shrink-0"
              >
                Riprova salvataggio
              </button>
              <button
                type="button"
                onClick={handleDownloadDocx}
                className="queue-text-button shrink-0"
              >
                Scarica .docx
              </button>
            </div>
          )}

          {docProp?.changedElsewhere && (
            <p
              role="status"
              data-testid="editor-changed-elsewhere"
              className="px-4 py-2 text-xs"
              style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-subtle)' }}
            >
              {CHANGED_ELSEWHERE_NOTICE}
            </p>
          )}

          {exportNotice && (
            <div role="status" data-testid="editor-export-notice" className="editor-audio-warning">
              <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <p className="min-w-0 flex-1">{exportNotice}</p>
              <button
                type="button"
                className="editor-audio-warning-close"
                aria-label="Chiudi avviso"
                title="Chiudi avviso"
                onClick={() => setExportNotice('')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Under the header like the notice above, so the player row never carries text over its controls. */}
          {audioProp?.warning && audioProp.warning !== dismissedAudioWarning && (
            <div
              role="status"
              data-testid="editor-audio-warning"
              className="editor-audio-warning"
            >
              <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <p className="min-w-0 flex-1">{audioProp.warning}</p>
              <button
                type="button"
                className="editor-audio-warning-close"
                aria-label="Chiudi avviso audio"
                title="Chiudi avviso"
                onClick={() => setDismissedAudioWarning(audioProp.warning ?? '')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="editor-fullpage-body">
            {/* The fallback fills the body so the footer player stays at the bottom while the editor chunk loads. */}
            <Suspense fallback={<div className="editor-fullpage-loading flex-1 min-h-0 p-6 text-sm" style={{ color: 'var(--text-muted)' }}>Caricamento editor...</div>}>
              <LazyRichTextEditor
                key={htmlPath}
                initialContent={previewContent}
                onChange={scheduleAutosave}
                onEditorReady={getHtml => { getHtmlRef.current = getHtml; }}
                initialScrollTop={previewInitScrollTop}
                initialSearchTerm={initialSearchTerm}
                onScrollTopChange={onScrollTopChange}
                onHeadingsChange={setHeadings}
                isTocOpen={isTocOpen}
                onTocToggle={() => setIsTocOpen(p => !p)}
                findRequest={findRequest}
                tocHeadings={headings}
                onScrollToHeading={scrollToHeading}
                zoomLevel={zoomLevel}
                onZoomChange={handleZoomChange}
                zoomInHeaderMenu={isPhone}
                titleBar={isPhone ? undefined : { hidden: titleBarHidden, onToggle: toggleTitleBar }}
                bottomInset={footerHeight}
              />
            </Suspense>

            {/* The player floats over the page bottom; the editor reserves its height so text never hides under it. */}
            <div ref={footerRef} className="editor-fullpage-footer">
              <div className="editor-player-dock">
                {/* While the audio gets ready the dock already looks like what it showed last time:
                    the player's shell, or the empty dock with its buttons on hold. */}
                {audioLoading && audioExpected === 'player' ? (
                  <AudioDockLoading initialTime={previewInitAudio.time} initialDuration={previewInitAudio.duration} />
                ) : audioSrc && !audioLoading ? (
                  <AudioPlayer
                    src={audioSrc}
                    initialTime={previewInitAudio.time}
                    initialDuration={previewInitAudio.duration}
                    initialPlaybackRate={previewInitAudio.playbackRate}
                    initialVolume={previewInitAudio.volume}
                    onStateChange={onAudioStateChange}
                    onRelink={onRelink}
                    // Nothing to unlink: the user decides whether this browser keeps a copy.
                    keep={onKeepChange ? { kept: Boolean(audioProp?.kept), size: audioProp?.size ?? 0, onChange: onKeepChange } : undefined}
                  />
                ) : (
                  <AudioDockEmpty
                    key={htmlPath}
                    state={audioLoading ? (audioExpected === 'missing' ? 'missing' : 'none') : audioRelinkNeeded ? 'missing' : 'none'}
                    onRelink={onRelink}
                    pending={audioLoading}
                  />
                )}
              </div>
            </div>
          </div>
          <ConfirmActionModal
            isOpen={confirmDiscardClose}
            title="Modifiche non salvate"
            description="Le ultime modifiche non sono state salvate in questo browser. Se chiudi l'editor adesso verranno perse."
            confirmLabel="Chiudi senza salvare"
            cancelLabel="Resta nell'editor"
            onClose={() => setConfirmDiscardClose(false)}
            onConfirm={() => {
              setConfirmDiscardClose(false);
              forceClose();
            }}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
