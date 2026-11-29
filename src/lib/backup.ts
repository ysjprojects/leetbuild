/**
 * Progress backup and restore. Everything LeetBuild remembers lives in this browser alone (storage.ts:
 * attempts, scores, badges, streak days, timed runs, code, scratchpads; mockSession.ts: the mock
 * interviews' history) and there is no server to keep a copy, so the learner keeps one: a JSON file
 * they download, and restore in another browser or after clearing site data. A restore replaces;
 * nothing is merged.
 */
import {BADGES, dayKey} from './gamify';
import {type MockAttempt, loadMockHistory, normalizeMockHistory, replaceMockHistory} from './mockSession';
import {profile} from './scoring';
import {type Snapshot, getProgressStore, normalizeSnapshot} from './storage';
import type {ProblemSummary} from './types';

const BACKUP_FORMAT = 'leetbuild-backup';
/** Raised when the file's shape changes; a backup newer than this build reads is refused, not guessed at. */
const BACKUP_VERSION = 1;

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  /** When it was made, as an ISO timestamp. */
  exportedAt: string;
  snapshot: Snapshot;
  /** Every mock scenario's attempts, newest first. */
  mockHistory: Record<string, MockAttempt[]>;
}

/** What this browser holds now: the records a backup would carry and a restore would replace. */
export interface LocalState {
  snapshot: Snapshot;
  mockHistory: Record<string, MockAttempt[]>;
}

export async function localState(): Promise<LocalState> {
  return {snapshot: await getProgressStore().current(), mockHistory: loadMockHistory()};
}

/** Write what is pending, then download everything as `leetbuild-progress-YYYY-MM-DD.json`. */
export async function downloadBackup(): Promise<void> {
  const {snapshot, mockHistory} = await localState();
  const now = new Date();
  const backup: Backup = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    snapshot,
    mockHistory,
  };
  const blob = new Blob([JSON.stringify(backup)], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `leetbuild-progress-${dayKey(now)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * A chosen file as a backup, every record repaired as a load repairs it (malformed ones dropped), or
 * why it is refused: unreadable JSON (a truncated download), not a LeetBuild backup, or made by a
 * newer LeetBuild than this one.
 */
export async function readBackup(file: File): Promise<{backup: Backup} | {error: string}> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return {error: `“${file.name}” cannot be read: it is not valid JSON, perhaps cut short while downloading.`};
  }
  const notBackup = {error: `“${file.name}” is not a LeetBuild progress backup.`};
  if (typeof parsed !== 'object' || parsed === null) return notBackup;
  const {format, version, exportedAt, snapshot, mockHistory} = parsed as Record<string, unknown>;
  if (format !== BACKUP_FORMAT || typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return notBackup;
  }
  if (version > BACKUP_VERSION) {
    return {
      error: `“${file.name}” was made by a newer LeetBuild (backup version ${version}; this page reads version ${BACKUP_VERSION}). Reload the page for the latest LeetBuild and try again.`,
    };
  }
  // Without its records it would restore an empty profile over this one: refused, not repaired.
  if (typeof snapshot !== 'object' || snapshot === null) return notBackup;
  return {
    backup: {
      format: BACKUP_FORMAT,
      version,
      exportedAt: typeof exportedAt === 'string' ? exportedAt : '',
      snapshot: normalizeSnapshot(snapshot),
      mockHistory: normalizeMockHistory(mockHistory),
    },
  };
}

/** What a restore confirmation compares, for this browser and for the backup. */
export interface StateSummary {
  stepsAccepted: number;
  points: number;
  badges: number;
  savedFiles: number;
  scratchpads: number;
  mockAttempts: number;
}

export function summarize({snapshot, mockHistory}: LocalState, problems: readonly ProblemSummary[]): StateSummary {
  const {progress, workspaces, scratchpads} = snapshot;
  const scored = profile(problems, progress.attempts, progress.submissions, progress.acceptedSubmissions);
  return {
    stepsAccepted: scored.stepsAccepted,
    points: scored.score,
    badges: BADGES.filter(b => progress.badges[b.id] !== undefined).length,
    savedFiles: Object.keys(workspaces).length,
    scratchpads: Object.values(scratchpads).filter(pad => pad.shapes.length > 0).length,
    mockAttempts: Object.values(mockHistory).reduce((sum, list) => sum + list.length, 0),
  };
}

/**
 * Replace this browser's progress and mock history with the backup's. The mock history goes first
 * and is put back if the records cannot be replaced, so a failure changes nothing. Either way the
 * page must reload after: its state is the replaced one, and the store no longer writes it.
 */
export async function restoreBackup(backup: Backup): Promise<void> {
  const undo = replaceMockHistory(backup.mockHistory);
  try {
    await getProgressStore().replaceAll(backup.snapshot);
  } catch (error) {
    undo();
    throw error;
  }
}
