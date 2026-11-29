import {type ChangeEvent, type FC, memo, useCallback, useRef, useState} from 'react';

import {
  type Backup,
  type StateSummary,
  downloadBackup,
  localState,
  readBackup,
  restoreBackup,
  summarize,
} from '@/lib/backup';
import type {ProblemSummary} from '@/lib/types';

import {useDialog} from './Dialog';

const ROWS: readonly {key: keyof StateSummary; label: string}[] = [
  {key: 'stepsAccepted', label: 'steps accepted'},
  {key: 'points', label: 'points'},
  {key: 'badges', label: 'badges'},
  {key: 'savedFiles', label: 'saved files'},
  {key: 'scratchpads', label: 'scratchpads'},
  {key: 'mockAttempts', label: 'mock attempts'},
];

const buttonClass =
  'border-ink-600 text-ink-200 hover:border-ink-500 hover:text-ink-50 rounded-lg border px-2.5 py-1 text-[12px] font-semibold transition disabled:opacity-50';

/** The restore confirmation's body: what this browser holds against what the backup brings. */
const RestoreComparison: FC<{here: StateSummary; backup: StateSummary; date: string}> = memo(({here, backup, date}) => (
  <div className="space-y-3">
    <p>
      The backup replaces everything this browser holds; nothing is merged. Other open LeetBuild tabs reload.
      Certificates you already downloaded are not affected.
    </p>
    <table className="w-full text-[12px]">
      <thead>
        <tr className="text-ink-400 text-left">
          <th className="py-1 font-normal" scope="col">
            <span className="sr-only">record</span>
          </th>
          <th className="py-1 text-right font-normal" scope="col">
            this browser
          </th>
          <th className="py-1 text-right font-normal" scope="col">
            backup · {date}
          </th>
        </tr>
      </thead>
      <tbody>
        {ROWS.map(r => (
          <tr className="border-ink-700/70 border-t" key={r.key}>
            <th className="text-ink-300 py-1 text-left font-normal" scope="row">
              {r.label}
            </th>
            <td className="font-code text-ink-100 py-1 text-right">{here[r.key]}</td>
            <td className="font-code text-ink-50 py-1 text-right">{backup[r.key]}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
));
RestoreComparison.displayName = 'RestoreComparison';

const backupDate = (backup: Backup): string => {
  const at = new Date(backup.exportedAt);
  return Number.isNaN(at.getTime())
    ? 'undated'
    : at.toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
};

/**
 * Back up and Restore: progress lives in this browser only, so the learner carries it as a file
 * (src/lib/backup.ts). A refused file and a failed restore say why, and change nothing.
 */
export const BackupActions: FC<{problems: readonly ProblemSummary[]}> = memo(({problems}) => {
  const [dialog, openDialog] = useDialog();
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const onBackup = useCallback(() => {
    setBusy(true);
    void downloadBackup()
      .catch((error: unknown) =>
        openDialog({
          title: 'Backup failed',
          body: <p>The progress could not be read for the file ({String(error)}). Nothing was downloaded.</p>,
        }),
      )
      .finally(() => setBusy(false));
  }, [openDialog]);

  const onPick = useCallback(() => picker.current?.click(), []);

  const restore = useCallback(
    async (file: File) => {
      const read = await readBackup(file);
      if ('error' in read) {
        await openDialog({title: 'Not restored', body: <p>{read.error} Nothing was changed.</p>});
        return;
      }
      const here = summarize(await localState(), problems);
      const ok = await openDialog({
        title: 'Replace your progress with this backup?',
        body: (
          <RestoreComparison backup={summarize(read.backup, problems)} date={backupDate(read.backup)} here={here} />
        ),
        confirm: 'Replace my progress',
        danger: true,
        wide: true,
      });
      if (!ok) return;
      try {
        await restoreBackup(read.backup);
      } catch (error) {
        // The page reloads anyway: its state is no longer written, and the other tabs were told to reload.
        await openDialog({
          title: 'Restore failed',
          body: (
            <p>This browser refused to store the backup ({String(error)}). Nothing was replaced; the page reloads.</p>
          ),
        });
      }
      window.location.reload();
    },
    [openDialog, problems],
  );

  const onFile = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      // Cleared so that choosing the same file again (after a refusal) fires again.
      e.target.value = '';
      if (file === undefined) return;
      setBusy(true);
      void restore(file).finally(() => setBusy(false));
    },
    [restore],
  );

  return (
    <div className="border-ink-700/70 flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-2.5">
      <p className="text-ink-400 mr-auto text-[11px]">
        Your progress lives only in this browser. Keep a backup to carry it to another one.
      </p>
      <button
        className={buttonClass}
        disabled={busy}
        onClick={onBackup}
        title="download your progress, code, scratchpads and mock interviews as a file"
        type="button">
        Back up progress
      </button>
      <button
        className={buttonClass}
        disabled={busy}
        onClick={onPick}
        title="replace this browser’s progress with a backup file"
        type="button">
        Restore from backup…
      </button>
      <input accept="application/json,.json" className="hidden" onChange={onFile} ref={picker} type="file" />
      {dialog}
    </div>
  );
});
BackupActions.displayName = 'BackupActions';
