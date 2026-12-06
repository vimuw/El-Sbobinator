import { useEffect } from 'react';
import type React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { FileSearch, Loader2, Search, X } from 'lucide-react';
import { useStickyStuck } from '../../hooks/useStickyStuck';
import { DURATION } from '../../motion';

export interface ArchiveSearchBarProps {
  search: string;
  onSearchChange: (value: string) => void;
  searchFocused: boolean;
  onSearchFocus: () => void;
  onSearchBlur: () => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  fullTextMode: boolean;
  onToggleFullText: () => void;
  isSearching: boolean;
  nameResultCount: number;
  showNameCount?: boolean;
  ftResultCount: number | null;
  ftTotal?: number | null;
  ftError: string | null;
  trailingControls?: React.ReactNode;
  belowInput?: React.ReactNode;
}

const BLOCKING_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  '.modal-card',
  '.editor-fullpage',
].join(', ');

const INACTIVE_SUBTREE_SELECTOR = '[inert], [hidden], [aria-hidden="true"]';

function hasActiveOverlay(): boolean {
  for (const el of document.querySelectorAll(BLOCKING_OVERLAY_SELECTOR)) {
    if (!el.closest(INACTIVE_SUBTREE_SELECTOR)) return true;
  }
  return false;
}

export function ArchiveSearchBar({
  search,
  onSearchChange,
  searchFocused,
  onSearchFocus,
  onSearchBlur,
  searchInputRef,
  fullTextMode,
  onToggleFullText,
  isSearching,
  nameResultCount,
  showNameCount = true,
  ftResultCount,
  ftTotal = null,
  ftError,
  trailingControls,
  belowInput,
}: ArchiveSearchBarProps) {
  const [toolbarRef, toolbarStuck] = useStickyStuck();
  const trimmed = search.trim();

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return;
      const input = searchInputRef.current;
      if (!input || input.closest(INACTIVE_SUBTREE_SELECTOR) || hasActiveOverlay()) return;
      e.preventDefault();
      input.focus();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [searchInputRef]);

  return (
    <div ref={toolbarRef} data-stuck={toolbarStuck} className="archive-sticky-toolbar flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <div className="search-pill-wrap">
          {isSearching
            ? <Loader2 className="search-pill-icon w-3.5 h-3.5 animate-spin" />
            : <Search className="search-pill-icon w-3.5 h-3.5" />}
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={e => onSearchChange(e.target.value)}
            onFocus={onSearchFocus}
            onBlur={onSearchBlur}
            placeholder={fullTextMode ? 'Cerca nel contenuto...' : 'Cerca per nome...'}
            className="search-pill-input"
          />
          <AnimatePresence>
            {trimmed.length > 0 ? (
              <motion.button
                key="clear"
                initial={{ opacity: 0, scale: 0.7 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.7 }}
                transition={{ duration: DURATION.fast }}
                onClick={() => { onSearchChange(''); searchInputRef.current?.focus(); }}
                className="search-pill-clear"
                aria-label="Cancella ricerca"
              >
                <X className="w-3 h-3" />
              </motion.button>
            ) : !searchFocused ? (
              <motion.span
                key="hint"
                className="search-pill-hint"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: DURATION.fast }}
              >
                <kbd>/</kbd>
              </motion.span>
            ) : null}
          </AnimatePresence>
        </div>
        <button
          type="button"
          onClick={onToggleFullText}
          className="filter-chip w-9 p-0 flex items-center justify-center group/ft"
          style={fullTextMode ? { color: 'var(--accent-text)', borderColor: 'var(--accent-text)', background: 'var(--accent-subtle)' } : undefined}
          title={fullTextMode ? 'Testo completo (Attivo - Clicca per disattivare)' : 'Testo completo (Ricerca nel contenuto)'}
          aria-label="Testo completo"
        >
          <FileSearch className="w-4 h-4 opacity-80 group-hover/ft:opacity-100" />
        </button>
        {trailingControls}
      </div>
      {belowInput}
      {!fullTextMode && showNameCount && trimmed.length > 0 && (
        <span className="search-results-count">
          {nameResultCount === 0
            ? 'Nessun risultato'
            : nameResultCount === 1
              ? '1 risultato'
              : `${nameResultCount} risultati`}
        </span>
      )}
      {fullTextMode && ftResultCount !== null && !isSearching && (
        <span className="search-results-count">
          {ftError
            ? ftError
            : ftResultCount === 0
              ? `Nessun risultato per «${trimmed}»`
              : ftTotal !== null && ftTotal > ftResultCount
                ? `${ftResultCount}+ sbobine trovate`
                : ftResultCount === 1
                  ? '1 sbobina corrisponde'
                  : `${ftResultCount} sbobine corrispondono`}
        </span>
      )}
      {fullTextMode && trimmed.length > 0 && trimmed.length < 3 && (
        <span className="search-results-count">Digita almeno 3 caratteri</span>
      )}
    </div>
  );
}
