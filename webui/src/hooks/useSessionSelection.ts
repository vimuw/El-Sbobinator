import { useCallback, useEffect, useRef, useState } from 'react';
import type { ArchiveSession } from '../bridge';
import { normalizeSessionPath } from '../utils';

export interface UseSessionSelectionOptions {
  /** Sessions currently displayed (target of "Select all"). */
  visibleSessions: ArchiveSession[];
  /** Sessions still valid for selection (pruned when sessions disappear). Defaults to `visibleSessions`. */
  validSessions?: ArchiveSession[];
}

export function useSessionSelection({
  visibleSessions,
  validSessions = visibleSessions,
}: UseSessionSelectionOptions) {
  const [selectedSessionDirs, setSelectedSessionDirs] = useState<Set<string>>(new Set());
  const prevManualSelectionRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (selectedSessionDirs.size === 0) return;
    const existingDirs = new Set(validSessions.map(s => normalizeSessionPath(s.session_dir)));
    setSelectedSessionDirs(prev => {
      const filtered = new Set([...prev].filter(d => existingDirs.has(normalizeSessionPath(d))));
      return filtered.size === prev.size ? prev : filtered;
    });
  }, [validSessions, selectedSessionDirs.size]);

  const toggleSelectSession = useCallback((dir: string) => {
    setSelectedSessionDirs(prev => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      prevManualSelectionRef.current = next.size > 0 ? new Set(next) : null;
      return next;
    });
  }, []);

  const selectAllSessions = useCallback(() => {
    if (selectedSessionDirs.size < visibleSessions.length && selectedSessionDirs.size > 0) {
      prevManualSelectionRef.current = new Set(selectedSessionDirs);
    }
    setSelectedSessionDirs(new Set(visibleSessions.map(s => s.session_dir)));
  }, [visibleSessions, selectedSessionDirs]);

  const handleDeselectOrRestore = useCallback(() => {
    if (
      prevManualSelectionRef.current &&
      prevManualSelectionRef.current.size > 0 &&
      prevManualSelectionRef.current.size < visibleSessions.length
    ) {
      setSelectedSessionDirs(new Set(prevManualSelectionRef.current));
      prevManualSelectionRef.current = null;
    } else {
      setSelectedSessionDirs(new Set());
      prevManualSelectionRef.current = null;
    }
  }, [visibleSessions.length]);

  const clearSelection = useCallback(() => {
    setSelectedSessionDirs(new Set());
    prevManualSelectionRef.current = null;
  }, []);

  return {
    selectedSessionDirs,
    setSelectedSessionDirs,
    toggleSelectSession,
    selectAllSessions,
    handleDeselectOrRestore,
    clearSelection,
  };
}
