import type { ArchiveFolder, ArchiveSession } from '../../bridge';
import type { EditorSession } from '../../editorSessions';

export const FOLDER_COLORS = [
  '#FF6B6B', '#FF922B', '#FFD93D', '#6BCB77',
  '#4D96FF', '#CC5DE8', '#FF8FAB', '#20C997',
  '#748FFC', '#94A3B8',
];

export const FOLDER_COLOR_NAMES: Record<string, string> = {
  '#FF6B6B': 'Rosso corallo',
  '#FF922B': 'Arancione',
  '#FFD93D': 'Giallo',
  '#6BCB77': 'Verde salvia',
  '#4D96FF': 'Blu',
  '#CC5DE8': 'Viola',
  '#FF8FAB': 'Rosa',
  '#20C997': 'Verde acqua',
  '#748FFC': 'Indaco',
  '#94A3B8': 'Grigio ardesia',
};

export const DEFAULT_FOLDER_COLOR = FOLDER_COLORS[0];

export interface ArchivePageProps {
  sessions: ArchiveSession[];
  total?: number;
  folders: ArchiveFolder[];
  onFoldersChange: (folders: ArchiveFolder[]) => void;
  onPreview: (htmlPath: string, filename: string, sourcePath?: string, fileId?: string, sessionDir?: string, searchTerm?: string) => void;
  onDeleteSession: (sessionDir: string, name: string) => void;
  onRenameSession?: (sessionDir: string, name: string) => Promise<unknown>;
  onDeleteMultipleSessions?: (sessions: { sessionDir: string; name: string }[]) => void;
  onRefresh?: () => void;
  onRetryFailedRevisionBlocks?: (sessionDir: string) => Promise<void>;
  /** Web: set by "Vedi quali" in Archiviazione: show the sbobine with kept audio, heaviest first. */
  showKeptAudioRequest?: boolean;
  /** The request above was applied: the archive keeps its own filter from here on. */
  onShowKeptAudioHandled?: () => void;
}

export type FolderModalState =
  | { type: 'create'; parentId?: string | null; pendingSessionDirs?: string[] }
  | { type: 'edit'; folder: ArchiveFolder };

export type DeleteFolderConfirmState = { folder: ArchiveFolder };
export type DeleteMultipleSessionsConfirmState = { sessions: { sessionDir: string; name: string }[] };

export type SortOption = 'newest' | 'recently_opened' | 'name' | 'relevance' | 'audio_size';

export const SORT_OPTIONS: { id: SortOption; label: string }[] = [
  { id: 'newest', label: 'Create di recente' },
  { id: 'recently_opened', label: 'Aperte di recente' },
  { id: 'name', label: 'Nome (A-Z)' },
];

/** Web: offered only while some sbobina keeps its audio in this browser. */
export const AUDIO_SIZE_SORT_OPTION: { id: SortOption; label: string } = { id: 'audio_size', label: 'Audio più pesante' };

/** Bytes of audio a sbobina keeps in this browser (0 without a kept copy). */
export function keptAudioBytes(session: ArchiveSession): number {
  return session.kept_audio_bytes && session.kept_audio_bytes > 0 ? session.kept_audio_bytes : 0;
}

export const FULL_TEXT_SORT_OPTIONS: { id: SortOption; label: string }[] = [
  { id: 'relevance', label: 'Più occorrenze' },
  { id: 'newest', label: 'Create di recente' },
  { id: 'recently_opened', label: 'Aperte di recente' },
  { id: 'name', label: 'Nome (A-Z)' },
];

export function getOpenedAtMs(
  session: ArchiveSession,
  editorSessionsMap: Record<string, EditorSession>,
): number {
  let backendMs = 0;
  if (session.last_opened_at_iso) {
    const parsed = new Date(session.last_opened_at_iso).getTime();
    if (!isNaN(parsed) && parsed > 0) {
      backendMs = parsed;
    }
  }
  const localOpened = editorSessionsMap[session.session_dir]?.openedAt
    ?? editorSessionsMap[session.html_path]?.openedAt;
  return Math.max(backendMs, localOpened || 0);
}
