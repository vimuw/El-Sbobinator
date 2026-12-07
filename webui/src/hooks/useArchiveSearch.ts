import { useCallback, useMemo, useState } from 'react';
import type { ArchiveSession } from '../bridge';
import { normalizeSessionPath } from '../utils';
import { getOpenedAtMs, keptAudioBytes, type SortOption } from '../components/archive/types';
import { FULL_TEXT_SEARCH_DEBOUNCE_MS, useFullTextSearch } from './useFullTextSearch';

export { FULL_TEXT_SEARCH_DEBOUNCE_MS };

export interface UseArchiveSearchOptions {
  sessions: ArchiveSession[];
  editorSessionsMap: Record<string, { openedAt?: number; savedAt?: number }>;
}

export function useArchiveSearch({
  sessions,
  editorSessionsMap,
}: UseArchiveSearchOptions) {
  const {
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
  } = useFullTextSearch();

  const [sort, setSort] = useState<SortOption>('newest');
  // Web: only the sbobine that keep their audio in this browser (the name search still applies).
  const [audioOnly, setAudioOnly] = useState(false);
  const [ftSort, setFtSort] = useState<SortOption>('relevance');

  const ftResults = useMemo(() => {
    const names = new Map(sessions.map(session => [normalizeSessionPath(session.session_dir), session.name]));
    return rawFtResults?.map(result => ({ ...result, name: names.get(normalizeSessionPath(result.session_dir)) ?? result.name })) ?? null;
  }, [rawFtResults, sessions]);

  const sortSessions = useCallback(
    (arr: ArchiveSession[]) => {
      const q = fullTextMode ? '' : search.trim().toLowerCase();
      const filtered = arr.filter((s) => (!q || s.name.toLowerCase().includes(q)) && (!audioOnly || keptAudioBytes(s) > 0));
      return [...filtered].sort((a, b) => {
        if (sort === 'audio_size') {
          const sa = keptAudioBytes(a);
          const sb = keptAudioBytes(b);
          if (sa !== sb) return sb - sa;
        }
        if (sort === 'name') {
          return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        }
        if (sort === 'recently_opened') {
          const oa = getOpenedAtMs(a, editorSessionsMap);
          const ob = getOpenedAtMs(b, editorSessionsMap);
          if (oa !== ob) return ob - oa;
        }
        const ta = a.completed_at_iso ? new Date(a.completed_at_iso).getTime() : 0;
        const tb = b.completed_at_iso ? new Date(b.completed_at_iso).getTime() : 0;
        return tb - ta;
      });
    },
    [fullTextMode, search, sort, audioOnly, editorSessionsMap]
  );

  const allSortedSessions = useMemo(() => sortSessions(sessions), [sessions, sortSessions]);

  const sortedFtResults = useMemo(() => {
    if (!ftResults) return null;
    if (ftSort === 'relevance') return ftResults;
    return [...ftResults].sort((a, b) => {
      if (ftSort === 'name') {
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      }
      if (ftSort === 'recently_opened') {
        const oa =
          editorSessionsMap[a.session_dir]?.openedAt ??
          editorSessionsMap[a.html_path]?.openedAt ??
          (a.completed_at_iso ? new Date(a.completed_at_iso).getTime() : 0);
        const ob =
          editorSessionsMap[b.session_dir]?.openedAt ??
          editorSessionsMap[b.html_path]?.openedAt ??
          (b.completed_at_iso ? new Date(b.completed_at_iso).getTime() : 0);
        if (oa !== ob) return ob - oa;
      }
      const ta = a.completed_at_iso ? new Date(a.completed_at_iso).getTime() : 0;
      const tb = b.completed_at_iso ? new Date(b.completed_at_iso).getTime() : 0;
      return tb - ta;
    });
  }, [ftResults, ftSort, editorSessionsMap]);

  return {
    search,
    setSearch,
    sort,
    setSort,
    audioOnly,
    setAudioOnly,
    searchFocused,
    setSearchFocused,
    searchInputRef,
    fullTextMode,
    setFullTextMode,
    ftSort,
    setFtSort,
    ftResults,
    sortedFtResults,
    ftTotal,
    isSearching,
    ftError,
    sortSessions,
    allSortedSessions,
  };
}
