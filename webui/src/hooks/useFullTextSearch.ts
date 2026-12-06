import { useEffect, useRef, useState } from 'react';
import type { SearchSessionResult } from '../bridge';

// Long enough to skip the intermediate keystrokes of a typed word.
export const FULL_TEXT_SEARCH_DEBOUNCE_MS = 200;

export function useFullTextSearch() {
  const [search, setSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [fullTextMode, setFullTextMode] = useState(false);
  const [rawFtResults, setRawFtResults] = useState<SearchSessionResult[] | null>(null);
  const [ftTotal, setFtTotal] = useState<number | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [ftError, setFtError] = useState<string | null>(null);
  const ftDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchGenRef = useRef(0);

  useEffect(() => {
    if (ftDebounceRef.current) clearTimeout(ftDebounceRef.current);
    const q = search.trim();
    if (!fullTextMode || q.length < 3) {
      searchGenRef.current++;
      setRawFtResults(null);
      setFtTotal(null);
      setFtError(null);
      setIsSearching(false);
      return;
    }
    setIsSearching(true);
    setFtError(null);
    const gen = ++searchGenRef.current;
    ftDebounceRef.current = setTimeout(async () => {
      try {
        const res = await window.pywebview?.api?.search_sessions?.(q, 100);
        if (searchGenRef.current !== gen) return;
        if (res?.ok) {
          setRawFtResults(res.results ?? []);
          setFtTotal(res.total ?? res.results?.length ?? 0);
        } else {
          setFtError(res?.error ?? 'Errore durante la ricerca');
          setRawFtResults([]);
          setFtTotal(null);
        }
      } catch {
        if (searchGenRef.current !== gen) return;
        setFtError('Errore durante la ricerca');
        setRawFtResults([]);
        setFtTotal(null);
      } finally {
        if (searchGenRef.current === gen) setIsSearching(false);
      }
    }, FULL_TEXT_SEARCH_DEBOUNCE_MS);
    return () => {
      if (ftDebounceRef.current) clearTimeout(ftDebounceRef.current);
    };
  }, [fullTextMode, search]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return;
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  return {
    search,
    setSearch,
    searchFocused,
    setSearchFocused,
    searchInputRef,
    fullTextMode,
    setFullTextMode,
    rawFtResults,
    ftTotal,
    isSearching,
    ftError,
  };
}
