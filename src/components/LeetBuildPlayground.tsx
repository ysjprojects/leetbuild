import type {EditorView} from '@codemirror/view';
import Router from 'next/router';
import {
  type CSSProperties,
  type FC,
  type FocusEvent,
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {loadedProblem, loadProblem} from '@/data/problems/load';
import {problemSummaries} from '@/data/problems/summaries';
import {downloadCertificate} from '@/lib/certificate';
import {type BottomTab, type ConsoleRun, finished} from '@/lib/console';
import {downloadMarkdown, exportFileName, problemToMarkdown, problemUrl, siteUrl} from '@/lib/export';
import {type TreeNode, buildTree} from '@/lib/fileTree';
import {type Badge, badgeOf, dayKey, earnedBadges, streakOf} from '@/lib/gamify';
import {type Verdict, exampleCheck, judge, narrow, withRuntime} from '@/lib/judge';
import {listHref} from '@/lib/listReturn';
import {scrollBehavior} from '@/lib/motion';
import {type CompileFailure, checkTimeout, compileFailure} from '@/lib/outcome';
import {type ProvidedFile, isProvidedId, providedFiles, providedId, providedPath} from '@/lib/provided';
import {stepIssueUrl} from '@/lib/report';
import {rememberReturning} from '@/lib/returning';
import {type RuntimeStatus, getRunner, runtimeHarness} from '@/lib/runtime/client';
import type {OutputLine, RunJob, RunResult} from '@/lib/runtime/types';
import {
  type StepAttempt,
  type Submission,
  type SubmissionCheck,
  HISTORY_LENGTH,
  OPEN_ATTEMPT,
  profile as computeProfile,
  stepScore,
} from '@/lib/scoring';
import {type Scratchpad as ScratchpadRecord, type Shape} from '@/lib/scratchpad';
import {
  type CertificateDetails,
  badgeShareText,
  certificateDetails,
  certificateUrl,
  linkedInPostUrl,
  resultShareText,
  stepShareText,
} from '@/lib/social';
import {type Progress, type Workspace, EMPTY_PROGRESS, getProgressStore, workspaceKey} from '@/lib/storage';
import {
  type SessionOutcome,
  elapsedSeconds,
  finishSession,
  formatClock,
  isComplete,
  SESSION_HISTORY,
  startTimer,
  stepsDone,
} from '@/lib/timer';
import {
  type Language,
  type Problem,
  type ProblemSummary,
  type Step,
  type StepCheck,
  codeFor,
  fileName,
  LANGUAGE_LABEL,
  LANGUAGE_STACK,
  LANGUAGES,
  problemLanguages,
  runsAsProgram,
  stepKey,
  stepPath,
} from '@/lib/types';

import {BadgeGlyph} from './Badges';
import Confetti from './Confetti';
import {useDialog} from './Dialog';
import {EditorSettingsForm, GearIcon} from './EditorSettings';
import {type CoursePanes, loadCoursePanes, loadedCoursePanes} from './loadCoursePanes';
import {BrandLockup, CONTENT_ID, LoadingScreen} from './LoadingScreen';
import ModeSwitch from './ModeSwitch';
import {type PaneTab, ghostButtonClass, LANGUAGE_OPTIONS, unlocked} from './paneShared';
import ProblemList from './ProblemList';
import Scratchpad, {ScratchpadIcon} from './Scratchpad';
import {Select} from './Select';
import {isEditable, KeyboardIcon, MAC, mod, ShortcutList} from './Shortcuts';
import {CertificateForm, LinkedInButton, POST_HINT} from './Social';
import SplitGutter from './SplitGutter';
import ThemeToggle from './ThemeToggle';
import {BudgetPicker, SessionList, TimerIdlePill, TimerPill} from './Timer';

const summaryById = new Map(problemSummaries.map(summary => [summary.id, summary]));

/**
 * The open course: the `Problem` once its chunk and the course view's components (`panes`) have
 * arrived, `null` while either is on its way (and on the list). `failed` when a fetch failed;
 * `retry` asks again.
 */
const useProblem = (
  id: string | null,
): {problem: Problem | null; panes: CoursePanes | null; failed: boolean; retry: () => void} => {
  const [, setArrived] = useState(0);
  const [failedId, setFailedId] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (id === null || (loadedProblem(id) !== undefined && loadedCoursePanes() !== null)) return undefined;
    let live = true;
    setFailedId(null);
    Promise.all([loadProblem(id), loadCoursePanes()]).then(
      () => {
        if (live) setArrived(n => n + 1);
      },
      () => {
        if (live) setFailedId(id);
      },
    );
    return () => {
      live = false;
    };
  }, [id, tries]);
  const retry = useCallback(() => setTries(n => n + 1), []);
  const panes = loadedCoursePanes();
  return {
    problem: id === null || panes === null ? null : loadedProblem(id) ?? null,
    panes,
    failed: id !== null && failedId === id,
    retry,
  };
};

/** The first step not yet accepted or revealed: where a learner heading for a later step goes next. */
const firstOpenIndex = (problem: Problem, attempts: Record<string, StepAttempt>): number => {
  const index = problem.steps.findIndex(s => (attempts[stepKey(problem.id, s.id)]?.status ?? 'open') === 'open');
  return index < 0 ? 0 : index;
};

/**
 * The step an address opens: the named one when it exists and is reachable; for a locked one, the
 * first open step (the address keeps naming the locked step, shown as locked); otherwise the first.
 * `/<problem>` passes the step last visited (or nothing, for a never-opened problem).
 */
const resolveStep = (problem: Problem, attempts: Record<string, StepAttempt>, wanted: string | undefined): Step => {
  const index = wanted === undefined ? 0 : problem.steps.findIndex(s => s.id === wanted);
  if (index >= 0 && unlocked(problem, index, attempts)) return problem.steps[index];
  return problem.steps[index > 0 ? firstOpenIndex(problem, attempts) : 0];
};

/** The submit and run shortcuts as this platform writes them. */
const SUBMIT_KEYS = mod('⏎');
const SUBMIT_SHORTCUT = MAC ? '⌘ Enter' : 'Ctrl + Enter';
const RUN_KEYS = mod("'");
const RUN_SHORTCUT = MAC ? "⌘ '" : "Ctrl + '";

/** Below `lg` the checks sit under the editor instead of beside it. */
const STACKED = '(max-width: 1023px)';
/** From here the explorer has room beside an editor of about 80 columns, so it starts open. */
const ROOMY = '(min-width: 1366px)';

// ---- resizable layout ----------------------------------------------------------------------------

/**
 * Panel layout at `lg` and up: problem pane vs IDE share (x), editor vs checks share inside the IDE
 * (y), and whether the problem pane and the file explorer are shown. Saved in localStorage.
 */
interface Layout {
  x: number;
  y: number;
  pane: boolean;
  explorer: boolean;
}

const SPLIT_BOUNDS = {x: {min: 0.22, max: 0.7}, y: {min: 0.25, max: 0.85}};
const DEFAULT_SPLIT = {x: 0.44, y: 0.6};
const LAYOUT_KEY = 'leetbuild:layout';
/** Width of the problem pane while collapsed: a strip with the step title and the expand control. */
const COLLAPSED_PANE = '2.25rem';
/** The explorer beside the editor (`lg:w-52`), and folded into its strip (`w-7`). */
const EXPLORER_PX = 208;
const EXPLORER_STRIP_PX = 28;
/** The editor column never gets narrower than this: one file tab, then Run and Submit, always on screen. */
const MIN_EDITOR_PX = 420;
/** The narrowest the IDE side of the split gets: the editor column's minimum plus the explorer or its strip. */
const ideMinPx = (explorer: boolean): number => MIN_EDITOR_PX + (explorer ? EXPLORER_PX : EXPLORER_STRIP_PX);
/**
 * The editor bar folds its secondary controls as the editor column narrows, so one file tab, Run and
 * Submit always fit: below the first width the library label goes (the step pane names it too), below
 * the second reset becomes an icon and Run and Submit drop their shortcuts (still in their tooltips).
 */
const LABEL_BAR_PX = 620;
const COMPACT_BAR_PX = 480;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/**
 * The explorer starts open where an editor of about 80 columns still fits beside it (1366 px and up),
 * folded below that and closed where it would sit above a stacked editor. A saved layout wins.
 */
const loadLayout = (): Layout => {
  const fallback: Layout = {...DEFAULT_SPLIT, pane: true, explorer: window.matchMedia(ROOMY).matches};
  try {
    const raw = window.localStorage.getItem(LAYOUT_KEY);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw) as Partial<Layout>;
    return {
      x: typeof parsed.x === 'number' ? clamp(parsed.x, SPLIT_BOUNDS.x.min, SPLIT_BOUNDS.x.max) : fallback.x,
      y: typeof parsed.y === 'number' ? clamp(parsed.y, SPLIT_BOUNDS.y.min, SPLIT_BOUNDS.y.max) : fallback.y,
      pane: typeof parsed.pane === 'boolean' ? parsed.pane : fallback.pane,
      explorer: typeof parsed.explorer === 'boolean' ? parsed.explorer : fallback.explorer,
    };
  } catch {
    return fallback;
  }
};

/**
 * Width of an element, followed as it resizes; 0 until measured. Returns a callback ref, so an
 * element that mounts later (after the course loads) is still observed.
 */
const useWidth = <T extends HTMLElement>(): [(el: T | null) => void, number] => {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (el === null) return;
    observer.current = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.current.observe(el);
  }, []);
  return [ref, width];
};

const TOAST_MS = 6000;
const EMPTY_SHAPES: readonly Shape[] = [];
/** The per-problem run history names no other problem, so the list needs none. */
const EMPTY_PROBLEMS: readonly ProblemSummary[] = [];

/** What the checks panel showed for a step in a language after its last Run or Submit. */
interface StepOutcome {
  verdict: Verdict | null;
  /** The step's file as it was judged, so a later edit still marks the verdict stale. */
  code: string;
  consoleRun: ConsoleRun | null;
  earned: number | null;
  tab: BottomTab;
  /** The compile, syntax or import error the run stopped at, for the editor to underline. */
  failure: CompileFailure | null;
}

/**
 * Each step's last outcome by `workspaceKey`, for the visit: leaving the step (another step, a guide,
 * any page) unmounts the playground, and coming back shows the verdict it left instead of unrun checks.
 */
const outcomes = new Map<string, StepOutcome>();

/** Remember a step's outcome, keeping what `patch` leaves out (a program run keeps the last verdict). */
const remember = (key: string, patch: Partial<StepOutcome>): void => {
  const previous = outcomes.get(key) ?? {
    verdict: null,
    code: '',
    consoleRun: null,
    earned: null,
    tab: 'checks',
    failure: null,
  };
  outcomes.set(key, {...previous, ...patch});
};

/** Whether a file a runtime names (`api.ts`, `/work/booking/api.ts`) is the workspace file `path`. */
const sameFile = (reported: string, path: string): boolean =>
  reported === path || reported.endsWith(`/${path}`) || path.endsWith(`/${reported}`);

/** A check's message as a submission keeps it: enough to recognise the failure, not a whole traceback. */
const CHECK_MESSAGE_CHARS = 400;

/**
 * A fresh badge, announced politely: dismisses itself after a while, though never while the pointer
 * is over it or focus is in it (it holds the LinkedIn action and its own dismiss).
 */
const BadgeToast: FC<{id: number; badge: Badge; onDismiss: (id: number) => void}> = memo(({id, badge, onDismiss}) => {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (hovered || focused) return undefined;
    const timer = window.setTimeout(() => onDismiss(id), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [id, onDismiss, hovered, focused]);
  const onClick = useCallback(() => onDismiss(id), [id, onDismiss]);
  const onEnter = useCallback(() => setHovered(true), []);
  const onLeave = useCallback(() => setHovered(false), []);
  const onFocus = useCallback(() => setFocused(true), []);
  // Focus moving between the toast's own buttons is not leaving it.
  const onBlur = useCallback((event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  }, []);
  return (
    <div
      className="border-iris-400/60 bg-ink-800 pointer-events-auto flex items-center gap-3 rounded-xl border p-3 shadow-2xl"
      onBlur={onBlur}
      onFocus={onFocus}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      role="status">
      <BadgeGlyph badge={badge} earned size="lg" />
      <span className="min-w-0 flex-1">
        <span className="text-iris-400 block text-[11px] font-bold uppercase tracking-wider">Badge earned</span>
        <span className="text-ink-50 block text-[13px] font-semibold">{badge.title}</span>
        <span className="text-ink-300 block text-[11px]">{badge.blurb}</span>
        <span className="mt-1 flex items-center gap-2">
          <LinkedInButton
            label="Share on LinkedIn"
            title={POST_HINT}
            url={linkedInPostUrl(badgeShareText(badge, siteUrl()))}
          />
          <button
            className="text-ink-400 hover:text-ink-50 rounded-md px-1.5 py-0.5 text-[11px] transition"
            onClick={onClick}
            type="button">
            dismiss
          </button>
        </span>
      </span>
    </div>
  );
});
BadgeToast.displayName = 'BadgeToast';

/** Marks the step's own file wherever it is listed: Submit judges that one. */
const TaskDot: FC = memo(() => (
  <span aria-label="this step's file" className="bg-iris-400 h-1.5 w-1.5 shrink-0 rounded-full" />
));
TaskDot.displayName = 'TaskDot';

/**
 * An open file as an editor tab, VS Code style: full height of the strip, the active one on the editor's
 * own surface under an accent line with the strip's rule broken beneath it, click to show, × to close
 * (always on the active tab, on hover elsewhere).
 */
const FileTab: FC<{
  step: Step;
  index: number;
  language: Language;
  active: boolean;
  task: boolean;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
}> = memo(({step, index, language, active, task, onOpen, onClose}) => {
  const onClick = useCallback(() => onOpen(step.id), [onOpen, step.id]);
  const onCloseClick = useCallback(() => onClose(step.id), [onClose, step.id]);
  const name = fileName(step.file, language);
  return (
    <div
      className={`border-ink-700 group relative flex shrink-0 items-stretch border-r text-[11px] transition-colors ${
        active ? 'bg-ink-850 text-ink-50' : 'text-ink-300 hover:bg-ink-800/50 hover:text-ink-100 border-b'
      }`}
      data-active={active || undefined}>
      {active ? <span aria-hidden className="bg-iris-400 absolute inset-x-0 top-0 h-0.5" /> : null}
      <button
        aria-pressed={active}
        className="font-code flex items-center gap-2 pl-3 pr-1"
        onClick={onClick}
        title={task ? 'the file this step builds — Submit judges it' : `built in step ${index + 1}: ${step.title}`}
        type="button">
        {task ? <TaskDot /> : null}
        <span className="whitespace-nowrap">{name}</span>
      </button>
      <button
        aria-label={`close ${name}`}
        className={`hover:bg-ink-700 hover:text-ink-50 touch:h-6 touch:w-6 touch:opacity-100 mr-1.5 flex h-5 w-5 items-center justify-center self-center rounded transition ${
          active ? 'text-ink-300 opacity-80 hover:opacity-100' : 'opacity-0 focus:opacity-100 group-hover:opacity-100'
        }`}
        onClick={onCloseClick}
        title="close"
        type="button">
        <svg
          aria-hidden
          fill="none"
          height={9}
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth={1.5}
          viewBox="0 0 10 10"
          width={9}>
          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
        </svg>
      </button>
    </div>
  );
});
FileTab.displayName = 'FileTab';

/** A provided file's tab: view-only, so it carries an eye instead of the task dot. */
const ProvidedTab: FC<{path: string; active: boolean; onOpen: (id: string) => void; onClose: (id: string) => void}> =
  memo(({path, active, onOpen, onClose}) => {
    const id = providedId(path);
    const onClick = useCallback(() => onOpen(id), [onOpen, id]);
    const onCloseClick = useCallback(() => onClose(id), [onClose, id]);
    return (
      <div
        className={`border-ink-700 group relative flex shrink-0 items-stretch border-r text-[11px] transition-colors ${
          active ? 'bg-ink-850 text-ink-200' : 'text-ink-400 hover:bg-ink-800/50 hover:text-ink-200 border-b'
        }`}
        data-active={active || undefined}>
        {active ? <span aria-hidden className="bg-ink-500 absolute inset-x-0 top-0 h-0.5" /> : null}
        <button
          aria-pressed={active}
          className="font-code flex items-center gap-1.5 pl-3 pr-1 italic"
          onClick={onClick}
          title={`${path} — provided by the course, read-only`}
          type="button">
          <EyeGlyph />
          <span className="whitespace-nowrap">{path.slice(path.lastIndexOf('/') + 1)}</span>
        </button>
        <button
          aria-label={`close ${path}`}
          className={`hover:bg-ink-700 hover:text-ink-50 touch:h-6 touch:w-6 touch:opacity-100 mr-1.5 flex h-5 w-5 items-center justify-center self-center rounded transition ${
            active ? 'text-ink-300 opacity-80 hover:opacity-100' : 'opacity-0 focus:opacity-100 group-hover:opacity-100'
          }`}
          onClick={onCloseClick}
          title="close"
          type="button">
          <svg
            aria-hidden
            fill="none"
            height={9}
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={1.5}
            viewBox="0 0 10 10"
            width={9}>
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
          </svg>
        </button>
      </div>
    );
  });
ProvidedTab.displayName = 'ProvidedTab';

/** The open files, in the order they were opened; the step's own file opens itself when the step does. */
const FileTabs: FC<{
  problem: Problem;
  language: Language;
  provided: readonly ProvidedFile[];
  openTabs: readonly string[];
  openFile: string | null;
  /** The step being played: its file is marked. */
  stepId: string;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
}> = memo(({problem, language, provided, openTabs, openFile, stepId, onOpen, onClose}) => {
  const strip = useRef<HTMLDivElement | null>(null);
  const [measure, width] = useWidth<HTMLDivElement>();
  const stripRef = useCallback(
    (el: HTMLDivElement | null) => {
      strip.current = el;
      measure(el);
    },
    [measure],
  );
  // The strip scrolls sideways: keep the active tab in view as it changes and as the strip resizes, its
  // start (the step's dot, the name) first when it is wider than the strip. The page never scrolls.
  useEffect(() => {
    const box = strip.current;
    const tab = box?.querySelector<HTMLElement>('[data-active]');
    if (!box || !tab) return;
    const left = tab.getBoundingClientRect().left - box.getBoundingClientRect().left + box.scrollLeft;
    const right = left + tab.offsetWidth;
    if (left < box.scrollLeft || tab.offsetWidth > box.clientWidth) box.scrollLeft = left;
    else if (right > box.scrollLeft + box.clientWidth) box.scrollLeft = right - box.clientWidth;
  }, [openFile, openTabs, width]);
  return (
    <div
      aria-label="open files"
      className="flex min-w-[7.5rem] flex-1 items-stretch overflow-x-auto overflow-y-hidden"
      ref={stripRef}
      role="group">
      {openTabs.map(id => {
        if (isProvidedId(id)) {
          const path = providedPath(id);
          return provided.some(f => f.path === path) ? (
            <ProvidedTab active={id === openFile} key={id} onClose={onClose} onOpen={onOpen} path={path} />
          ) : null;
        }
        const index = problem.steps.findIndex(s => s.id === id);
        return index < 0 ? null : (
          <FileTab
            active={id === openFile}
            index={index}
            key={id}
            language={language}
            onClose={onClose}
            onOpen={onOpen}
            step={problem.steps[index]}
            task={id === stepId}
          />
        );
      })}
      <div aria-hidden className="border-ink-700 min-w-2 flex-1 border-b" />
    </div>
  );
});
FileTabs.displayName = 'FileTabs';

/** View-only: an eye, so a provided file never reads as a locked step (the padlock means "not yet"). */
const EyeGlyph: FC = memo(() => (
  <svg aria-hidden fill="none" height={10} stroke="currentColor" strokeWidth={1.3} viewBox="0 0 12 10" width={12}>
    <path d="M1 5c1.4-2.4 3.1-3.6 5-3.6S9.6 2.6 11 5c-1.4 2.4-3.1 3.6-5 3.6S2.4 7.4 1 5Z" strokeLinejoin="round" />
    <circle cx={6} cy={5} r={1.6} />
  </svg>
));
EyeGlyph.displayName = 'EyeGlyph';

/** Indent per nesting level, the same for files and folders so siblings align: a glyph or chevron, then the name. */
const indent = (depth: number): CSSProperties => ({paddingLeft: 8 + depth * 12});

/** A provided file in the tree: muted like a locked step, in italics, an eye for the glyph — readable, not editable. */
const ProvidedRow: FC<{
  file: ProvidedFile;
  name: string;
  depth: number;
  active: boolean;
  onOpen: (id: string) => void;
}> = memo(({file, name, depth, active, onOpen}) => {
  const onClick = useCallback(() => onOpen(providedId(file.path)), [onOpen, file.path]);
  const style = useMemo(() => indent(depth), [depth]);
  return (
    <li>
      <button
        className={`flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-[11px] transition ${
          active ? 'bg-ink-800 text-ink-300' : 'text-ink-400 hover:bg-ink-800/60 hover:text-ink-300'
        }`}
        onClick={onClick}
        style={style}
        title={`${file.path} — provided by the course, read-only`}
        type="button">
        <span aria-hidden className="flex w-3 shrink-0 justify-center">
          <EyeGlyph />
        </span>
        <span className="font-code min-w-0 truncate italic">{name}</span>
      </button>
    </li>
  );
});
ProvidedRow.displayName = 'ProvidedRow';

const STATUS_GLYPH: Record<StepAttempt['status'], {glyph: string; className: string; word: string}> = {
  accepted: {glyph: '✓', className: 'text-success-300', word: 'accepted'},
  revealed: {glyph: '◐', className: 'text-warning-300', word: 'solution revealed'},
  open: {glyph: '○', className: 'text-ink-400', word: 'open'},
};

const ExplorerRow: FC<{
  step: Step;
  index: number;
  name: string;
  depth: number;
  status: StepAttempt['status'];
  locked: boolean;
  active: boolean;
  task: boolean;
  onOpen: (id: string) => void;
}> = memo(({step, index, name, depth, status, locked, active, task, onOpen}) => {
  const onClick = useCallback(() => onOpen(step.id), [onOpen, step.id]);
  const style = useMemo(() => indent(depth), [depth]);
  const mark = STATUS_GLYPH[status];
  return (
    <li>
      <button
        className={`flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-[11px] transition disabled:cursor-not-allowed ${
          active
            ? 'bg-ink-800 text-ink-50'
            : locked
            ? 'text-ink-400'
            : 'text-ink-200 hover:bg-ink-800/60 hover:text-ink-50'
        }`}
        disabled={locked}
        onClick={onClick}
        style={style}
        title={
          locked
            ? `step ${index + 1}: ${step.title} — unlocks once step ${index} is done`
            : `step ${index + 1}: ${step.title} — ${mark.word}${task ? '; Submit judges this file' : ''}`
        }
        type="button">
        <span aria-hidden className={`font-code w-3 shrink-0 text-center text-[10px] ${locked ? '' : mark.className}`}>
          {locked ? '🔒' : mark.glyph}
        </span>
        <span className="font-code min-w-0 truncate">{name}</span>
        {task ? <TaskDot /> : null}
      </button>
    </li>
  );
});
ExplorerRow.displayName = 'ExplorerRow';

/** A folder in the tree: a chevron that folds it, VS Code style. `depth` 0 is the course root itself. */
const FolderRow: FC<{name: string; path: string; depth: number; open: boolean; onToggle: (path: string) => void}> =
  memo(({name, path, depth, open, onToggle}) => {
    const onClick = useCallback(() => onToggle(path), [onToggle, path]);
    const style = useMemo(() => indent(depth), [depth]);
    return (
      <li>
        <button
          aria-expanded={open}
          className={`hover:bg-ink-800/60 flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-[11px] transition ${
            depth === 0 ? 'text-ink-100 font-semibold' : 'text-ink-200'
          }`}
          onClick={onClick}
          style={style}
          title={open ? `fold ${name}` : `unfold ${name}`}
          type="button">
          <span
            aria-hidden
            className={`text-ink-400 w-3 text-center text-[9px] transition ${open ? '' : '-rotate-90'}`}>
            ▼
          </span>
          <span className="min-w-0 truncate">{name}</span>
        </button>
      </li>
    );
  });
FolderRow.displayName = 'FolderRow';

/** What a file row in the tree stands for: a step's own file, or something the course provides. */
type Leaf = {kind: 'step'; step: Step; index: number} | {kind: 'provided'; file: ProvidedFile};

const TreeNodes: FC<{
  nodes: readonly TreeNode<Leaf>[];
  depth: number;
  folded: ReadonlySet<string>;
  onToggle: (path: string) => void;
  problem: Problem;
  attempts: Record<string, StepAttempt>;
  stepId: string;
  openFile: string | null;
  onOpen: (id: string) => void;
}> = memo(({nodes, depth, folded, onToggle, problem, attempts, stepId, openFile, onOpen}) => (
  <>
    {nodes.map(node =>
      node.kind === 'folder' ? (
        <Fragment key={node.path}>
          <FolderRow
            depth={depth}
            name={node.name}
            onToggle={onToggle}
            open={!folded.has(node.path)}
            path={node.path}
          />
          {folded.has(node.path) ? null : (
            <TreeNodes
              attempts={attempts}
              depth={depth + 1}
              folded={folded}
              nodes={node.children}
              onOpen={onOpen}
              onToggle={onToggle}
              openFile={openFile}
              problem={problem}
              stepId={stepId}
            />
          )}
        </Fragment>
      ) : node.leaf.kind === 'step' ? (
        <ExplorerRow
          active={node.leaf.step.id === openFile}
          depth={depth}
          index={node.leaf.index}
          key={node.path}
          locked={!unlocked(problem, node.leaf.index, attempts)}
          name={node.name}
          onOpen={onOpen}
          status={attempts[stepKey(problem.id, node.leaf.step.id)]?.status ?? 'open'}
          step={node.leaf.step}
          task={node.leaf.step.id === stepId}
        />
      ) : (
        <ProvidedRow
          active={providedId(node.leaf.file.path) === openFile}
          depth={depth}
          file={node.leaf.file}
          key={node.path}
          name={node.name}
          onOpen={onOpen}
        />
      ),
    )}
  </>
));
TreeNodes.displayName = 'TreeNodes';

/**
 * The problem's virtual filesystem in the current language as a VS Code-style tree: the course
 * root, then folders (fold with their chevron) and files at the paths the step code refers to.
 * Every step file is listed so the shape of the system is visible from step 1; locked ones wait
 * for their step, every other one opens in a tab and is editable from any step. What the course
 * provides and no step builds — generated protobuf modules, helpers, the `.proto` behind a
 * generated package — is there too, readable in a tab, never editable.
 */
const Explorer: FC<{
  problem: Problem;
  language: Language;
  provided: readonly ProvidedFile[];
  attempts: Record<string, StepAttempt>;
  stepId: string;
  openFile: string | null;
  onOpen: (id: string) => void;
  /** Fold the explorer into a strip beside the editor (`lg` and up), as the problem pane folds. */
  onCollapse: () => void;
}> = memo(({problem, language, provided, attempts, stepId, openFile, onOpen, onCollapse}) => {
  const tree = useMemo(
    () =>
      buildTree<Leaf>([
        ...problem.steps.map((step, index) => ({
          path: fileName(step.file, language),
          leaf: {kind: 'step' as const, step, index},
        })),
        ...provided.map(file => ({path: file.path, leaf: {kind: 'provided' as const, file}})),
      ]),
    [problem, language, provided],
  );
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const onToggle = useCallback((path: string) => {
    setFolded(current => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);
  const rootOpen = !folded.has('');
  return (
    <nav aria-label="files" className="flex h-full min-h-0 flex-col">
      <div className="text-ink-400 flex h-9 shrink-0 items-center justify-between pl-3 pr-1.5 text-[10px] font-bold uppercase tracking-wider">
        Explorer
        <button
          aria-label="hide the file explorer"
          className="text-ink-400 hover:text-ink-50 hidden h-6 w-6 items-center justify-center rounded-md transition lg:flex"
          onClick={onCollapse}
          title={`hide the file explorer (${mod('B')})`}
          type="button">
          <svg
            aria-hidden
            fill="none"
            height={13}
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.8}
            viewBox="0 0 16 16"
            width={13}>
            <path d="M10 3 5 8l5 5" />
          </svg>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        <ul>
          <FolderRow depth={0} name={problem.id} onToggle={onToggle} open={rootOpen} path="" />
          {rootOpen ? (
            <TreeNodes
              attempts={attempts}
              depth={1}
              folded={folded}
              nodes={tree}
              onOpen={onOpen}
              onToggle={onToggle}
              openFile={openFile}
              problem={problem}
              stepId={stepId}
            />
          ) : null}
        </ul>
      </div>
    </nav>
  );
});
Explorer.displayName = 'Explorer';

/** The problem pane folded into a strip (`lg` and up): the step title on its side, click to expand. */
const CollapsedPane: FC<{title: string; onExpand: () => void}> = memo(({title, onExpand}) => (
  <button
    className="border-ink-700 text-ink-300 hover:bg-ink-800 hover:text-ink-50 hidden h-full w-full flex-col items-center gap-3 overflow-hidden border-r py-2 transition lg:flex"
    onClick={onExpand}
    title={`show the problem pane (${mod('\\')})`}
    type="button">
    <span aria-hidden className="text-[14px] leading-none">
      ›
    </span>
    <span className="min-h-0 text-[11px] font-semibold [writing-mode:vertical-rl]">{title}</span>
  </button>
));
CollapsedPane.displayName = 'CollapsedPane';

/** The explorer folded into a strip (`lg` and up): "Explorer" on its side, click to expand. */
const CollapsedExplorer: FC<{onExpand: () => void}> = memo(({onExpand}) => (
  <button
    className="border-ink-700 text-ink-300 hover:bg-ink-800 hover:text-ink-50 hidden h-full w-7 shrink-0 flex-col items-center gap-3 overflow-hidden border-r py-2 transition lg:flex"
    onClick={onExpand}
    title={`show the file explorer (${mod('B')})`}
    type="button">
    <span aria-hidden className="text-[14px] leading-none">
      ›
    </span>
    <span className="min-h-0 text-[10px] font-bold uppercase tracking-wider [writing-mode:vertical-rl]">Explorer</span>
  </button>
));
CollapsedExplorer.displayName = 'CollapsedExplorer';

/** `problemId`/`stepId` come from the address (`/`, `/<problem>`, `/<problem>/<step>`); the URL is the source of truth. */
const LeetBuildPlayground: FC<{problemId: string | null; stepId: string | null}> = memo(({problemId, stepId}) => {
  const store = useMemo(() => getProgressStore(), []);
  const [progress, setProgress] = useState<Progress>(EMPTY_PROGRESS);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<PaneTab>('step');
  const [dialog, openDialog] = useDialog();
  /**
   * The open problem's filesystem in the current language: every step's file by step id, with the
   * learner's saved code or the starter. Edits to any file persist to that step's workspace, so
   * what step 1 wrote is there, as written, when step 2 opens.
   */
  const [files, setFiles] = useState<Record<string, string>>({});
  /** Files open as editor tabs (step ids, in opening order); the step's own file joins when the step opens. */
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  /** Step id of the file in the editor (the active tab), or null when every tab was closed. */
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [verdictCode, setVerdictCode] = useState('');
  const [earned, setEarned] = useState<number | null>(null);
  /** The compile, syntax or import error the last Run or Submit stopped at: the editor underlines its line. */
  const [failure, setFailure] = useState<CompileFailure | null>(null);
  /** A line to bring up once its file is in the editor (a verdict's `file:line`). */
  const [reveal, setReveal] = useState<{id: string; line: number} | null>(null);
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatus>({state: 'idle'});
  /** A Run or Submit is executing in the runtime, which button started it and when; its result is still to come. */
  const [pending, setPending] = useState<{kind: 'run' | 'submit'; since: number} | null>(null);
  const running = pending !== null;
  /** The reference solution's verdict for the accepted step, once compared; the run is in progress while `comparing`. */
  const [reference, setReference] = useState<Verdict | null>(null);
  const [comparing, setComparing] = useState(false);
  /** The runtime is taken (a Run, a Submit, or the comparison with the reference): Run and Submit wait for it. */
  const busy = running || comparing;
  /** The last run's console (what it printed, how it ended) and which view the bottom panel shows. */
  const [consoleRun, setConsoleRun] = useState<ConsoleRun | null>(null);
  const [bottomTab, setBottomTab] = useState<BottomTab>('checks');
  /** Bumped per submit and on every mount: a run that finishes after the step changed must not show its verdict. */
  const submitSeq = useRef(0);
  /** Below `lg` the problem pane is an accordion over the editor; this is its state (the `lg` sidebar is `layout.pane`). */
  const [paneOpen, setPaneOpen] = useState(true);
  /** What focus mode folded away, to bring back when it ends. */
  const focusRestore = useRef<{explorer: boolean; pane: boolean; paneOpen: boolean} | null>(null);
  /** Bumped on every fresh accept; each value mounts one confetti burst. */
  const [celebration, setCelebration] = useState(0);
  const [toasts, setToasts] = useState<{id: number; badge: Badge}[]>([]);
  const toastId = useRef(0);
  /** Badges found on the first reconciliation after load are recorded silently, not announced. */
  const announceBadges = useRef(false);
  const [layout, setLayout] = useState<Layout>(loadLayout);
  /** The layout as loaded: not saved until the learner changes it, so a default follows the screen it opens on. */
  const loadedLayout = useRef(layout);
  const mainRef = useRef<HTMLElement>(null);
  const ideRef = useRef<HTMLDivElement>(null);
  /** The editor column (tabs, editor bar, editor): its width decides how much of the bar folds. */
  const [editorColumnRef, editorColumnWidth] = useWidth<HTMLDivElement>();
  const editorRef = useRef<EditorView | null>(null);
  const verdictRef = useRef<HTMLDivElement>(null);
  /** Bumped to bring the step's debrief into view in the problem pane. */
  const [debriefRequest, setDebriefRequest] = useState(0);
  const filesRef = useRef(files);
  const openTabsRef = useRef(openTabs);
  const openFileRef = useRef(openFile);
  const progressRef = useRef(progress);
  /** Problem whose filesystem is mounted; tabs survive step and language changes within it, not across problems. */
  const mounted = useRef<string | null>(null);
  /** Saved code per `problem/step/language`, restored from the store and written through on every edit. */
  const workspaces = useRef<Record<string, Workspace>>({});
  const [scratchpads, setScratchpads] = useState<Record<string, ScratchpadRecord>>({});
  const [scratchOpen, setScratchOpen] = useState(false);
  filesRef.current = files;
  openTabsRef.current = openTabs;
  openFileRef.current = openFile;
  progressRef.current = progress;

  /** The course the address names, as the list knows it; the course itself arrives through `useProblem`. */
  const summary = problemId === null ? null : summaryById.get(problemId) ?? null;
  const {problem, panes, failed: problemFailed, retry: retryProblem} = useProblem(summary === null ? null : summary.id);
  const step: Step | null =
    problem === null ? null : resolveStep(problem, progress.attempts, stepId ?? progress.lastStep[problem.id]);
  const stepIndex = problem === null || step === null ? -1 : problem.steps.indexOf(step);
  /**
   * The address names a step that is not unlocked yet (a guide's "Practise it" link, an old bookmark):
   * the pane shows it locked, with the way there; the workspace holds the first open step meanwhile.
   */
  const lockedIndex =
    problem === null || stepId === null || step === null || step.id === stepId
      ? -1
      : problem.steps.findIndex(s => s.id === stepId);
  const lockedStep = problem !== null && lockedIndex > 0 ? problem.steps[lockedIndex] : null;
  // A deep-learning problem is written in one language; everything else follows the learner's choice.
  const language = problem?.language ?? progress.language;
  const runner = useMemo(() => getRunner(language), [language]);
  /** A PyTorch problem's step runs as a program in the browser: Run executes the file's self-test; Submit stays static. */
  const program = problem !== null && step !== null && runsAsProgram(problem, step, language);
  const attemptKey = problem !== null && step !== null ? stepKey(problem.id, step.id) : null;
  const attempt: StepAttempt = attemptKey === null ? OPEN_ATTEMPT : progress.attempts[attemptKey] ?? OPEN_ATTEMPT;
  /** The step's own file — what Submit judges and the solution diffs against, whichever tab is open. */
  const stepCode = step === null ? '' : files[step.id] ?? codeFor(step, language).starter;
  const openCode = openFile === null ? '' : files[openFile] ?? '';
  /** What the editor's gutter marks the open file's changes against: its starter, what reset restores. */
  const openStarter = useMemo(() => {
    const owner = problem?.steps.find(s => s.id === openFile);
    return owner === undefined ? null : codeFor(owner, language).starter;
  }, [problem, openFile, language]);
  /** What the course provides beside the learner's files in this language; read-only in the explorer. */
  const provided = useMemo(() => (problem === null ? [] : providedFiles(problem, language)), [problem, language]);
  const openProvided =
    openFile !== null && isProvidedId(openFile) ? provided.find(f => f.path === providedPath(openFile)) ?? null : null;
  /** The open step file's name, the editor's accessible name. */
  const openOwner = problem?.steps.find(s => s.id === openFile);
  const openName = openOwner === undefined ? undefined : fileName(openOwner.file, language);
  /** The compile error's line when it is in the open file (no file named: the step's own). */
  const editorError = useMemo(() => {
    if (failure?.line === undefined || step === null) return null;
    const here =
      failure.file === undefined ? openFile === step.id : openName !== undefined && sameFile(failure.file, openName);
    return here ? {line: failure.line, message: failure.message} : null;
  }, [failure, step, openFile, openName]);
  /** Why Run and Submit wait while the address names a locked step. */
  const lockedTitle = `step ${lockedIndex + 1} is locked: go to step ${stepIndex + 1} to run or submit`;
  /** What the checks pane says instead of another step's checks while a locked step is shown. */
  const lockedNotice =
    lockedStep === null
      ? undefined
      : `Step ${lockedIndex + 1} is locked: its checks open with it. Go to step ${stepIndex + 1} to run or submit.`;
  /** How much of the editor bar folds in this editor column (0 until measured: nothing folds). */
  const showLibrary = editorColumnWidth === 0 || editorColumnWidth >= LABEL_BAR_PX;
  const compactBar = editorColumnWidth > 0 && editorColumnWidth < COMPACT_BAR_PX;
  const profile = useMemo(
    () => computeProfile(problemSummaries, progress.attempts, progress.submissions, progress.acceptedSubmissions),
    [progress.attempts, progress.submissions, progress.acceptedSubmissions],
  );
  const today = dayKey(new Date());
  const streak = useMemo(() => streakOf(progress.activeDays, today), [progress.activeDays, today]);

  // Badges are a function of the attempts and the timed runs; new ones are stored (never revoked) and announced.
  useEffect(() => {
    if (!loaded) return;
    const earnedNow = earnedBadges(
      problemSummaries,
      progress.attempts,
      progress.activeDays,
      dayKey(new Date()),
      progress.sessions,
    );
    const fresh = earnedNow.filter(id => progress.badges[id] === undefined);
    if (fresh.length === 0) {
      announceBadges.current = true;
      return;
    }
    const now = Date.now();
    if (announceBadges.current) {
      setToasts(t => [
        ...t,
        ...fresh
          .map(id => ({id: ++toastId.current, badge: badgeOf(id)}))
          .filter((x): x is {id: number; badge: Badge} => x.badge !== undefined),
      ]);
    }
    announceBadges.current = true;
    setProgress(p => {
      const badges = {...p.badges};
      for (const id of fresh) badges[id] = now;
      return {...p, badges};
    });
  }, [loaded, progress.attempts, progress.activeDays, progress.badges, progress.sessions]);

  const dismissToast = useCallback((id: number) => setToasts(t => t.filter(x => x.id !== id)), []);
  const onCelebrated = useCallback(() => setCelebration(0), []);

  /** Show a file in the editor, opening a tab for it if it has none. */
  const openTab = useCallback((id: string) => {
    setOpenTabs(t => (t.includes(id) ? t : [...t, id]));
    setOpenFile(id);
  }, []);

  /** Close a tab; closing the active one shows its right-hand neighbour, else the left one, else nothing. */
  const closeTab = useCallback((id: string) => {
    const tabs = openTabsRef.current;
    const i = tabs.indexOf(id);
    if (i < 0) return;
    const next = tabs.filter(t => t !== id);
    setOpenTabs(next);
    if (openFileRef.current === id) setOpenFile(next[i] ?? next[i - 1] ?? null);
  }, []);

  /**
   * Mount the problem's filesystem in `lang` — every step's saved code or starter — and open
   * `targetStep`'s file, with the step's last outcome in that language if it had one this visit.
   * Tabs of the same problem stay open; another problem starts with one tab.
   */
  const mount = useCallback(
    (target: Problem, targetStep: Step, lang: Language) => {
      const next: Record<string, string> = {};
      for (const s of target.steps) {
        next[s.id] = workspaces.current[workspaceKey(target.id, s.id, lang)]?.code ?? codeFor(s, lang).starter;
      }
      setFiles(next);
      // Tabs of the same problem stay open, except provided files this language does not have.
      const kept = new Set(providedFiles(target, lang).map(f => providedId(f.path)));
      setOpenTabs(t => (mounted.current === target.id ? t.filter(id => !isProvidedId(id) || kept.has(id)) : []));
      mounted.current = target.id;
      openTab(targetStep.id);
      setResetKey(k => k + 1);
      submitSeq.current += 1;
      const outcome = outcomes.get(workspaceKey(target.id, targetStep.id, lang));
      setVerdict(outcome?.verdict ?? null);
      setReference(null);
      setVerdictCode(outcome?.code ?? '');
      setEarned(outcome?.earned ?? null);
      setConsoleRun(outcome?.consoleRun ?? null);
      setBottomTab(outcome?.tab ?? 'checks');
      setFailure(outcome?.failure ?? null);
    },
    [openTab],
  );

  /** Rewrite one file of the mounted filesystem: state, the in-memory snapshot and the store. */
  const writeFile = useCallback(
    (id: string, value: string) => {
      if (problem === null) return;
      setFiles(f => ({...f, [id]: value}));
      const key = workspaceKey(problem.id, id, language);
      const state: Workspace = {code: value, updatedAt: Date.now()};
      workspaces.current[key] = state;
      store.saveWorkspace(key, state);
    },
    [problem, language, store],
  );

  // Restore progress and workspaces on first mount.
  useEffect(() => {
    let cancelled = false;
    void store.load().then(snapshot => {
      if (cancelled) return;
      workspaces.current = snapshot.workspaces;
      setScratchpads(snapshot.scratchpads);
      setProgress(snapshot.progress);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
      void store.flush();
    };
  }, [store]);

  // Canonical address: `/<problem>` and an unknown step resolve to a real step; show it. A locked step
  // keeps its address: the pane shows it locked.
  useEffect(() => {
    if (loaded && problem !== null && step !== null && lockedStep === null && step.id !== stepId) {
      void Router.replace(stepPath(problem, step));
    }
  }, [loaded, problem, step, lockedStep, stepId]);

  // Arriving at a step (by link, chip, Back or Forward): load its saved code and remember the position.
  // A problem never touched opens on its description, like LeetCode; afterwards straight to the step.
  useEffect(() => {
    if (!loaded || problem === null || step === null) return;
    const current = progressRef.current;
    const fresh =
      current.lastStep[problem.id] === undefined &&
      problem.steps.every(s => current.attempts[stepKey(problem.id, s.id)] === undefined);
    setTab(fresh ? 'problem' : 'step');
    setPaneOpen(true);
    mount(problem, step, problem.language ?? current.language);
    setProgress(p =>
      p.lastStep[problem.id] === step.id ? p : {...p, lastStep: {...p.lastStep, [problem.id]: step.id}},
    );
  }, [loaded, problem, step, mount]);

  // A locked step's address shows the step tab, where it says why it is locked and how to get there.
  useEffect(() => {
    if (lockedStep === null) return;
    setTab('step');
    setPaneOpen(true);
  }, [lockedStep]);

  // Persist progress (debounced by the store); files are written through by `writeFile` as they change.
  useEffect(() => {
    if (!loaded) return;
    store.saveProgress(progress);
    rememberReturning(progress);
  }, [progress, loaded, store]);

  // Navigation: every move is a route change, so Back and Forward retrace the learner's path ---------
  /** Back to the list as it was left: its track, filters and search, and (ProblemList restores it) its scroll. */
  const onBack = useCallback(() => {
    void Router.push(listHref());
  }, []);

  const onSelectStep = useCallback(
    (id: string) => {
      if (problem === null || step === null) return;
      if (id === step.id && lockedStep === null) {
        // The open step's own chip, clicked from the description tab: nothing to navigate to.
        setTab('step');
        setPaneOpen(true);
        return;
      }
      const index = problem.steps.findIndex(s => s.id === id);
      if (index < 0 || !unlocked(problem, index, progress.attempts)) return;
      void Router.push(stepPath(problem, problem.steps[index]));
    },
    [problem, step, lockedStep, progress.attempts],
  );

  /** Skip ahead to `id`: reveal every step before it still open (each scores 0), which unlocks it. */
  const onRevealUpTo = useCallback(
    (id: string) => {
      if (problem === null) return;
      const index = problem.steps.findIndex(s => s.id === id);
      const now = Date.now();
      setProgress(p => {
        const attempts = {...p.attempts};
        for (const s of problem.steps.slice(0, Math.max(0, index))) {
          const key = stepKey(problem.id, s.id);
          const current = attempts[key] ?? OPEN_ATTEMPT;
          if (current.status === 'open') attempts[key] = {...current, status: 'revealed', language, solvedAt: now};
        }
        return {...p, attempts};
      });
    },
    [problem, language],
  );

  const onNextStep = useCallback(() => {
    if (problem === null || stepIndex < 0 || stepIndex + 1 >= problem.steps.length) return;
    onSelectStep(problem.steps[stepIndex + 1].id);
  }, [problem, stepIndex, onSelectStep]);

  const onPrevStep = useCallback(() => {
    if (problem === null || stepIndex <= 0) return;
    onSelectStep(problem.steps[stepIndex - 1].id);
  }, [problem, stepIndex, onSelectStep]);

  /** Clear every attempt and saved workspace of the problem and reopen it on step 1. */
  const resetProblem = useCallback(
    (target: Problem) => {
      for (const s of target.steps) {
        for (const lang of problemLanguages(target)) {
          const key = workspaceKey(target.id, s.id, lang);
          delete workspaces.current[key];
          store.deleteWorkspace(key);
          outcomes.delete(key);
        }
      }
      const first = target.steps[0];
      setProgress(p => {
        const attempts = {...p.attempts};
        for (const s of target.steps) delete attempts[stepKey(target.id, s.id)];
        return {...p, attempts, lastStep: {...p.lastStep, [target.id]: first.id}};
      });
      setTab('step');
      setOpenTabs([first.id]);
      // Step 1 opens: the address moves there (every later step is locked again), and when step 1 is
      // already open the step does not change, so its starter has to be loaded here.
      if (stepIndex === 0) mount(target, first, language);
      if (stepId !== first.id) void Router.replace(stepPath(target, first));
    },
    [stepIndex, stepId, language, mount, store],
  );

  const onResetProblem = useCallback(() => {
    if (problem === null) return;
    void openDialog({
      title: `Start "${problem.title}" over?`,
      body: 'Step results, hints used and your code for this problem in every language will be cleared.',
      confirm: 'Start over',
      danger: true,
    }).then(ok => {
      if (ok) resetProblem(problem);
    });
  }, [problem, resetProblem, openDialog]);

  // Timer mode -------------------------------------------------------------------------------------
  const timer = progress.timer;
  const timedProblem = timer === null ? undefined : summaryById.get(timer.problemId);

  /** Close the run as `outcome` and file it in the history. */
  const endTimer = useCallback((outcome: SessionOutcome) => {
    setProgress(p => {
      if (p.timer === null) return p;
      const target = summaryById.get(p.timer.problemId);
      if (target === undefined) return {...p, timer: null};
      const session = finishSession(p.timer, target, p.attempts, outcome, Date.now());
      return {...p, timer: null, sessions: [...p.sessions, session].slice(-SESSION_HISTORY)};
    });
  }, []);

  // Every step done: the run is over, counted or not.
  useEffect(() => {
    if (timer === null || timedProblem === undefined) return;
    if (isComplete(timedProblem, progress.attempts)) endTimer('completed');
  }, [timer, timedProblem, progress.attempts, endTimer]);

  const budgetChoice = useRef(1);
  const onBudgetChange = useCallback((factor: number) => {
    budgetChoice.current = factor;
  }, []);

  /** Start a timed run of the open problem: pick a budget, then reset the problem and start the clock. */
  const onStartTimer = useCallback(() => {
    if (problem === null) return;
    budgetChoice.current = 1;
    void openDialog({
      title: `Timed run · ${problem.title}`,
      body: <BudgetPicker initial={1} onChange={onBudgetChange} problem={problem} />,
      confirm: timer === null ? 'Start the clock' : 'End the current run and start',
      danger: true,
    }).then(ok => {
      if (!ok) return;
      if (timer !== null) endTimer('ended');
      resetProblem(problem);
      const started = startTimer(problem, budgetChoice.current, language, Date.now());
      setProgress(p => ({...p, timer: started}));
    });
  }, [problem, timer, language, openDialog, onBudgetChange, endTimer, resetProblem]);

  /** The budget ran out: stop here, or keep going knowing the run will not be counted. */
  const onTimerExpired = useCallback(() => {
    if (timer === null || timedProblem === undefined) return;
    const done = stepsDone(timedProblem, progressRef.current.attempts);
    void openDialog({
      title: `Time’s up · ${timedProblem.title}`,
      body: `The ${formatClock(timer.budget)} budget has run out with ${done.accepted} of ${
        timedProblem.steps.length
      } steps accepted. End the run and record it, or keep going — the clock keeps counting, and the run will not be counted.`,
      confirm: 'End the run',
      cancel: 'Keep going (not counted)',
    }).then(ok => {
      if (ok) endTimer('expired');
      else setProgress(p => (p.timer === null ? p : {...p, timer: {...p.timer, overtime: true}}));
    });
  }, [timer, timedProblem, openDialog, endTimer]);

  const onTimerClick = useCallback(() => {
    if (timer === null || timedProblem === undefined) return;
    const done = stepsDone(timedProblem, progressRef.current.attempts);
    const elapsed = formatClock(elapsedSeconds(timer, Date.now()));
    void openDialog({
      title: `End this timed run?`,
      body: `${timedProblem.title} · ${elapsed} on the clock · ${done.accepted} of ${timedProblem.steps.length} steps accepted. The run is recorded as ended early; your progress on the problem stays.`,
      confirm: 'End the run',
      cancel: 'Keep going',
    }).then(ok => {
      if (ok) endTimer('ended');
    });
  }, [timer, timedProblem, openDialog, endTimer]);

  const problemSessions = useMemo(
    () => (problem === null ? [] : progress.sessions.filter(s => s.problemId === problem.id)),
    [problem, progress.sessions],
  );

  /** The open problem's timed runs, newest first, from the header pill. */
  const onTimerHistory = useCallback(() => {
    if (problem === null) return;
    void openDialog({
      title: `Timed runs · ${problem.title}`,
      body: <SessionList problems={EMPTY_PROBLEMS} sessions={problemSessions} showProblem={false} />,
      wide: true,
    });
  }, [problem, problemSessions, openDialog]);

  // Sharing and certificates ---------------------------------------------------------------------
  /** LinkedIn composer prefilled for the open step; shown once it is accepted. */
  const stepShareUrl = useMemo(
    () =>
      problem === null || step === null
        ? undefined
        : linkedInPostUrl(stepShareText(problem, step, language, `${siteUrl()}${stepPath(problem, step)}`)),
    [problem, step, language],
  );
  /** A GitHub issue prefilled with the step, the language, the browser and the last verdict. */
  const issueUrl = useMemo(
    () =>
      problem === null || step === null
        ? undefined
        : stepIssueUrl({
            problem,
            step,
            index: stepIndex,
            language,
            url: `${siteUrl()}${stepPath(problem, step)}`,
            verdict,
            userAgent: navigator.userAgent,
          }),
    [problem, step, stepIndex, language, verdict],
  );
  /** The course is complete with every step accepted: a certificate can be issued. */
  const certified = useMemo(() => {
    if (problem === null) return false;
    return problem.steps.every(
      s => (progress.attempts[stepKey(problem.id, s.id)] ?? OPEN_ATTEMPT).status === 'accepted',
    );
  }, [problem, progress.attempts]);
  const nameChoice = useRef('');
  const onNameChange = useCallback((name: string) => {
    nameChoice.current = name;
  }, []);
  const verifyUrl = useCallback((details: CertificateDetails) => certificateUrl(siteUrl(), details), []);
  const onCertificate = useCallback(() => {
    if (problem === null || !certified) return;
    const current = progressRef.current;
    const details = certificateDetails(problem, current, language);
    nameChoice.current = current.name;
    void openDialog({
      title: `Certificate · ${problem.title}`,
      body: <CertificateForm details={details} onName={onNameChange} verifyUrl={verifyUrl} />,
      confirm: '⤓ Download PNG',
      cancel: 'Close',
      wide: true,
    }).then(ok => {
      const name = nameChoice.current.trim();
      if (name !== '' && name !== current.name) setProgress(p => ({...p, name}));
      if (!ok || name === '') return;
      const final = {...details, name};
      void downloadCertificate(final, verifyUrl(final));
    });
  }, [problem, certified, language, openDialog, onNameChange, verifyUrl]);

  const onLanguage = useCallback(
    (value: string) => {
      const lang = value as Language;
      if (!LANGUAGES.includes(lang) || lang === language) return;
      setProgress(p => ({...p, language: lang}));
      if (problem !== null && step !== null) mount(problem, step, lang);
    },
    [language, problem, step, mount],
  );

  // Judging ----------------------------------------------------------------------------------------
  useEffect(() => {
    if (runner === null) {
      setRuntimeStatus({state: 'idle'});
      return undefined;
    }
    setRuntimeStatus(runner.status);
    return runner.onStatus(setRuntimeStatus);
  }, [runner]);

  // A step that runs in the browser boots the runtime as soon as it opens, so Submit does not wait for the download;
  // a PyTorch step's program loads PyTorch with it, so Run does not either.
  useEffect(() => {
    if (loaded && step !== null && (runtimeHarness(step, language) !== undefined || program)) runner?.prewarm(program);
  }, [loaded, step, language, runner, program]);

  /**
   * Record a decided verdict: the attempt, the submission history (with the code judged and each check's
   * outcome), the celebration. Returns the points the step earned, or null when it was not accepted.
   */
  const record = useCallback(
    (result: Verdict, code: string): number | null => {
      if (problem === null || attemptKey === null) return null;
      const now = Date.now();
      const previous = progressRef.current.attempts[attemptKey] ?? OPEN_ATTEMPT;
      let next: StepAttempt = previous;
      if (previous.status === 'open') {
        next = result.accepted
          ? {...previous, status: 'accepted', language, solvedAt: now}
          : {...previous, wrong: previous.wrong + 1, language};
      }
      const checks: SubmissionCheck[] = result.results.map(r =>
        r.message === undefined
          ? {id: r.id, passed: r.passed}
          : {
              id: r.id,
              passed: r.passed,
              message:
                r.message.length > CHECK_MESSAGE_CHARS ? `${r.message.slice(0, CHECK_MESSAGE_CHARS - 1)}…` : r.message,
            },
      );
      const submission: Submission = {
        at: now,
        language,
        passed: result.passed,
        total: result.total,
        accepted: result.accepted,
        code,
        checks,
      };
      next = {...next, history: [...(previous.history ?? []), submission].slice(-HISTORY_LENGTH)};
      const freshlyAccepted = previous.status === 'open' && result.accepted;
      const today = dayKey(new Date(now));
      setProgress(p => ({
        ...p,
        attempts: {...p.attempts, [attemptKey]: next},
        submissions: p.submissions + 1,
        acceptedSubmissions: p.acceptedSubmissions + (result.accepted ? 1 : 0),
        activeDays: freshlyAccepted && !p.activeDays.includes(today) ? [...p.activeDays, today] : p.activeDays,
      }));
      if (freshlyAccepted) setCelebration(c => c + 1);
      return result.accepted ? stepScore(problem.difficulty, next) : null;
    },
    [problem, attemptKey, language],
  );

  const showVerdict = useCallback(() => {
    // Stacked layout: the verdict is off-screen under the editor, so bring it up instead of raising the keyboard.
    if (window.matchMedia(STACKED).matches) {
      verdictRef.current?.scrollIntoView({behavior: scrollBehavior(), block: 'start'});
    } else editorRef.current?.focus();
  }, []);

  /** A verdict's `file:line`: open that workspace file and put the cursor on the line (other files are not the learner's). */
  const onRevealLine = useCallback(
    (file: string, line: number) => {
      const owner = problem?.steps.find(s => sameFile(file, fileName(s.file, language)));
      if (owner === undefined) return;
      openTab(owner.id);
      setReveal({id: owner.id, line});
    },
    [problem, language, openTab],
  );

  // Once the file is in the editor (the editor swaps files in its own effect, which runs first).
  useEffect(() => {
    const view = editorRef.current;
    if (reveal === null || reveal.id !== openFile || view === null) return;
    setReveal(null);
    const {doc} = view.state;
    view.dispatch({selection: {anchor: doc.line(clamp(reveal.line, 1, doc.lines)).from}, scrollIntoView: true});
    view.focus();
  }, [reveal, openFile]);

  /**
   * The step runs inside the course's real system. The step's own file is the learner's, and so is every
   * step they have passed in this language; every other step — not reached yet, revealed, or passed in
   * another language — runs its reference implementation, so the code under test talks to real neighbours
   * instead of TODO stubs. (`yarn verify` mounts the reference for every other step the same way.)
   */
  const assemble = useCallback(
    (harness: string, checks: readonly string[], own?: string): RunJob | null => {
      if (problem === null || step === null) return null;
      const attempts = progressRef.current.attempts;
      const files: Record<string, string> = {};
      for (const s of problem.steps) {
        const attempt = attempts[stepKey(problem.id, s.id)];
        const theirs = s.id === step.id || (attempt?.status === 'accepted' && attempt.language === language);
        files[fileName(s.file, language)] =
          s.id === step.id && own !== undefined
            ? own
            : theirs
            ? filesRef.current[s.id] ?? codeFor(s, language).starter
            : codeFor(s, language).solution;
      }
      return {
        files,
        support: problem.support?.[language] ?? {},
        harness,
        checks: [...checks],
        entry: fileName(step.file, language),
      };
    },
    [problem, step, language],
  );

  /**
   * Start the console for a run. `onOutput` takes its lines and `finish` closes it; both show it only
   * while the run is still the current one, and `finish` returns it whole, to remember with the outcome.
   */
  const capture = useCallback((label: string, token: number) => {
    let current: ConsoleRun = {label, lines: [], running: true};
    setConsoleRun(current);
    return {
      onOutput: (line: OutputLine): void => {
        current = {...current, lines: [...current.lines, line]};
        if (submitSeq.current === token) setConsoleRun(current);
      },
      finish: (run: RunResult, checks?: readonly StepCheck[]): ConsoleRun => {
        current = finished(current, run, checks);
        if (submitSeq.current === token) setConsoleRun(current);
        return current;
      },
    };
  }, []);

  const submit = useCallback(() => {
    if (problem === null || step === null || attemptKey === null || busy || lockedStep !== null) return;
    const src = filesRef.current[step.id] ?? codeFor(step, language).starter;
    const result = judge(step, language, src);
    const key = workspaceKey(problem.id, step.id, language);
    setVerdictCode(src);
    const token = ++submitSeq.current;
    const harness = runtimeHarness(step, language);
    if (harness === undefined) {
      const points = record(result, src);
      setVerdict(result);
      setReference(null);
      setEarned(points);
      setFailure(null);
      // The verdict is drawn under Checks: after a Run that left the panel on its console, bring it forward.
      setBottomTab('checks');
      remember(key, {verdict: result, code: src, earned: points, tab: 'checks', failure: null});
      showVerdict();
      return;
    }
    const job = assemble(
      harness,
      step.checks.map(c => c.id),
    );
    if (job === null || runner === null) return;
    setVerdict(null);
    setReference(null);
    setFailure(null);
    setPending({kind: 'submit', since: Date.now()});
    const output = capture(`submit · ${step.checks.length} checks`, token);
    void runner.run(job, output.onOutput).then(run => {
      setPending(null);
      const decided = withRuntime(result, run);
      // Code that never ran (the runtime failed, or it did not compile or import), and a run whose only
      // failures are checks out of real time (a busy machine, or code that never answered), is not a
      // wrong submission; a decided run is recorded (and remembered for its step) even if the learner
      // moved on, but its verdict is only shown for its own step.
      const failure = compileFailure(decided.results, run.error);
      const counts = run.error === undefined && failure === null && checkTimeout(decided.results) === null;
      const points = counts ? record(decided, src) : null;
      const consoleRun = output.finish(run, step.checks);
      remember(key, {verdict: decided, code: src, consoleRun, earned: points, tab: 'checks', failure});
      if (submitSeq.current !== token) return;
      setVerdict(decided);
      setEarned(points);
      setFailure(failure);
      setBottomTab('checks');
      showVerdict();
    });
  }, [problem, step, attemptKey, language, busy, lockedStep, runner, assemble, record, showVerdict, capture]);

  /** Run: execute the example check only and show what happened; no attempt, history or score is touched. */
  const trial = useCallback(() => {
    if (problem === null || step === null || busy || lockedStep !== null) return;
    const harness = runtimeHarness(step, language);
    if (harness === undefined || runner === null) return;
    const src = filesRef.current[step.id] ?? codeFor(step, language).starter;
    const example = exampleCheck(step);
    const result = narrow(judge(step, language, src), [example.id]);
    const job = assemble(harness, [example.id]);
    if (job === null) return;
    const key = workspaceKey(problem.id, step.id, language);
    setVerdictCode(src);
    const token = ++submitSeq.current;
    setVerdict(null);
    setReference(null);
    setEarned(null);
    setFailure(null);
    setPending({kind: 'run', since: Date.now()});
    const output = capture('run · example check', token);
    void runner.run(job, output.onOutput).then(run => {
      setPending(null);
      const verdictNow: Verdict = {...withRuntime(result, run), trial: true};
      const failure = compileFailure(verdictNow.results, run.error);
      const consoleRun = output.finish(run, step.checks);
      remember(key, {verdict: verdictNow, code: src, consoleRun, earned: null, tab: 'checks', failure});
      if (submitSeq.current !== token) return;
      setVerdict(verdictNow);
      setFailure(failure);
      setBottomTab('checks');
      showVerdict();
    });
  }, [problem, step, language, busy, lockedStep, runner, assemble, showVerdict, capture]);

  /**
   * Run a PyTorch step's file as a program — `python file.py`, its self-test included — in the browser,
   * beside the course's other files (as `assemble` mounts them). The console shows it; nothing is recorded.
   */
  const runProgram = useCallback(() => {
    if (problem === null || step === null || busy || lockedStep !== null || runner === null) return;
    const job = assemble('', []);
    if (job === null) return;
    const key = workspaceKey(problem.id, step.id, language);
    const token = ++submitSeq.current;
    const output = capture(`python ${fileName(step.file, language)}`, token);
    setBottomTab('console');
    setPending({kind: 'run', since: Date.now()});
    void runner.run({...job, program: true}, output.onOutput).then(run => {
      setPending(null);
      remember(key, {consoleRun: output.finish(run), tab: 'console'});
    });
  }, [problem, step, busy, lockedStep, runner, assemble, capture, language]);

  /** What Run does: the example check where a harness exists, the program for a PyTorch step. */
  const runStep = program ? runProgram : trial;

  /**
   * Against the reference: the reference solution in place of the step's file, the same checks, the
   * same neighbours — for what it did, read off the resources, beside what the learner's code did.
   */
  const compare = useCallback(() => {
    if (problem === null || step === null || running || comparing) return;
    const harness = runtimeHarness(step, language);
    if (harness === undefined || runner === null) return;
    const solution = codeFor(step, language).solution;
    const job = assemble(
      harness,
      step.checks.map(c => c.id),
      solution,
    );
    if (job === null) return;
    const token = submitSeq.current;
    setComparing(true);
    void runner.run(job).then(run => {
      setComparing(false);
      if (submitSeq.current !== token) return;
      setReference(withRuntime(judge(step, language, solution), run));
    });
  }, [problem, step, language, running, comparing, runner, assemble]);

  /** A past submission's code, read-only, with the edits since it and a way to put it back in the editor. */
  const onViewSubmission = useCallback(
    (submission: Submission) => {
      if (step === null || panes === null || submission.code === undefined || submission.language === null) return;
      const code = submission.code;
      const submitted = submission.language;
      const sameLanguage = submitted === language;
      void openDialog({
        title: `${submission.accepted ? 'Accepted' : 'Wrong Answer'} · ${submission.passed}/${submission.total} · ${
          LANGUAGE_LABEL[submitted]
        } · ${new Date(submission.at).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })}`,
        body: (
          <panes.SubmissionCode
            code={code}
            current={sameLanguage ? filesRef.current[step.id] ?? codeFor(step, language).starter : null}
            label={`${fileName(step.file, submitted)}, as submitted`}
            language={submitted}
          />
        ),
        confirm: sameLanguage ? 'Restore to editor' : undefined,
        wide: true,
      }).then(ok => {
        if (!ok || !sameLanguage) return;
        writeFile(step.id, code);
        openTab(step.id);
        setResetKey(k => k + 1);
      });
    },
    [step, panes, language, openDialog, writeFile, openTab],
  );

  const onRevealHint = useCallback(
    (count: number) => {
      if (step === null || attemptKey === null) return;
      const capped = Math.min(count, step.hints.length);
      setProgress(p => {
        const current = p.attempts[attemptKey] ?? OPEN_ATTEMPT;
        if (current.status !== 'open' || current.hints >= capped) return p;
        return {...p, attempts: {...p.attempts, [attemptKey]: {...current, hints: capped}}};
      });
    },
    [step, attemptKey],
  );

  const onRevealSolution = useCallback(() => {
    if (attemptKey === null) return;
    setProgress(p => {
      const current = p.attempts[attemptKey] ?? OPEN_ATTEMPT;
      if (current.status !== 'open') return p;
      return {
        ...p,
        attempts: {...p.attempts, [attemptKey]: {...current, status: 'revealed', language, solvedAt: Date.now()}},
      };
    });
  }, [attemptKey, language]);

  // Editor actions ---------------------------------------------------------------------------------
  const onCodeChange = useCallback(
    (value: string) => {
      // An in-place replacement (reset, load solution) echoes the document it was handed: not an edit.
      if (openFile !== null && filesRef.current[openFile] !== value) writeFile(openFile, value);
    },
    [openFile, writeFile],
  );
  const onLoadSolution = useCallback(
    (solution: string) => {
      if (step === null) return;
      writeFile(step.id, solution);
      openTab(step.id);
      setResetKey(k => k + 1);
      setPaneOpen(false);
    },
    [step, writeFile, openTab],
  );
  /** From the empty editor: reopen the step's own file. */
  const onOpenTask = useCallback(() => {
    if (step !== null) openTab(step.id);
  }, [step, openTab]);
  const onResetCode = useCallback(() => {
    if (problem === null || openFile === null) return;
    const owner = problem.steps.find(s => s.id === openFile);
    if (owner === undefined) return;
    const starter = codeFor(owner, language).starter;
    if (filesRef.current[openFile] === starter) return;
    void openDialog({
      title: `Restore the starting code of ${fileName(owner.file, language)}?`,
      body: 'Your edits to this file will be lost.',
      confirm: 'Restore',
      danger: true,
    }).then(ok => {
      if (!ok) return;
      writeFile(openFile, starter);
      setResetKey(k => k + 1);
      // The dialog hands the focus back to the reset button; the restored file is where work resumes.
      editorRef.current?.focus();
    });
  }, [problem, openFile, language, openDialog, writeFile]);
  const togglePane = useCallback(() => setPaneOpen(v => !v), []);

  // Export & share ---------------------------------------------------------------------------------
  const onDownloadProblem = useCallback(() => {
    if (problem === null) return;
    downloadMarkdown(exportFileName(problem.id, language), problemToMarkdown(problem, language));
  }, [problem, language]);
  const shareUrl = useMemo(
    () =>
      problem === null
        ? ''
        : linkedInPostUrl(resultShareText(problem, progress.attempts, language, problemUrl(problem))),
    [problem, progress.attempts, language],
  );

  // Layout: the gutters report pixel deltas; convert them to shares of the container being split. The
  // editor column keeps its pixel minimum: past it the gutter stops, so Run and Submit stay on screen.
  const dragX = useCallback((delta: number) => {
    const width = mainRef.current?.clientWidth ?? 0;
    if (width === 0) return;
    setLayout(l => {
      const max = Math.max(SPLIT_BOUNDS.x.min, Math.min(SPLIT_BOUNDS.x.max, 1 - ideMinPx(l.explorer) / (width - 8)));
      return {...l, x: clamp(l.x + delta / width, SPLIT_BOUNDS.x.min, max)};
    });
  }, []);
  const dragY = useCallback((delta: number) => {
    const height = ideRef.current?.clientHeight ?? 0;
    if (height === 0) return;
    setLayout(l => ({...l, y: clamp(l.y + delta / height, SPLIT_BOUNDS.y.min, SPLIT_BOUNDS.y.max)}));
  }, []);
  const resetX = useCallback(() => setLayout(l => ({...l, x: DEFAULT_SPLIT.x})), []);
  const resetY = useCallback(() => setLayout(l => ({...l, y: DEFAULT_SPLIT.y})), []);
  const togglePaneSidebar = useCallback(() => setLayout(l => ({...l, pane: !l.pane})), []);
  const toggleExplorer = useCallback(() => setLayout(l => ({...l, explorer: !l.explorer})), []);
  /** From the verdict: the step tab of the problem pane, shown, with the debrief brought into view. */
  const onShowDebrief = useCallback(() => {
    setTab('step');
    setPaneOpen(true);
    setLayout(l => (l.pane ? l : {...l, pane: true}));
    setDebriefRequest(n => n + 1);
  }, []);
  /**
   * Focus: the explorer and the problem pane fold together and come back together, to how they
   * were. In the stacked layout the pane is the accordion over the editor, so that is what folds.
   */
  const toggleFocus = useCallback(() => {
    const stacked = window.matchMedia(STACKED).matches;
    const focused = !layout.explorer && (stacked ? !paneOpen : !layout.pane);
    if (focused) {
      const saved = focusRestore.current ?? {explorer: true, pane: true, paneOpen: true};
      focusRestore.current = null;
      setLayout(l => ({...l, explorer: saved.explorer, pane: saved.pane}));
      setPaneOpen(saved.paneOpen);
      return;
    }
    focusRestore.current = {explorer: layout.explorer, pane: layout.pane, paneOpen};
    setLayout(l => ({...l, explorer: false, pane: false}));
    if (stacked) setPaneOpen(false);
  }, [layout.explorer, layout.pane, paneOpen]);
  const onShortcuts = useCallback(() => {
    void openDialog({title: 'Keyboard shortcuts', body: <ShortcutList />});
  }, [openDialog]);
  const onEditorSettings = useCallback(() => {
    void openDialog({title: 'Editor', body: <EditorSettingsForm />});
  }, [openDialog]);

  // Scratchpad: one sketch per course (and one for the landing page), persisted like the workspaces.
  const scratchKey = problem?.id ?? 'general';
  const toggleScratchpad = useCallback(() => setScratchOpen(v => !v), []);
  const closeScratchpad = useCallback(() => setScratchOpen(false), []);
  const onScratchChange = useCallback(
    (shapes: Shape[]) => {
      const pad: ScratchpadRecord = {shapes, updatedAt: Date.now()};
      setScratchpads(p => ({...p, [scratchKey]: pad}));
      store.saveScratchpad(scratchKey, pad);
    },
    [scratchKey, store],
  );

  // Shortcuts work from anywhere on the page; none while a dialog is open. The editor binds Mod-Enter and
  // Mod-' itself and marks the keys it handled (defaultPrevented), so those never run twice.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') !== null) return;
      const modKey = e.metaKey || e.ctrlKey;
      // A held key repeats. The repeats stay the shortcut's, so nothing of theirs reaches the browser or the
      // editor (⌥] would type there), but one press is one Submit, one Run, one toggle.
      const once = (action: () => void): void => {
        e.preventDefault();
        if (!e.repeat) action();
      };
      if (modKey && e.key === 'Enter') {
        if (e.defaultPrevented) return;
        once(submit);
      } else if (modKey && !e.shiftKey && !e.altKey && e.code === 'Quote') {
        if (e.defaultPrevented) return;
        once(runStep);
      } else if (modKey && e.shiftKey && !e.altKey && e.code === 'KeyF' && problem !== null) {
        once(toggleFocus);
      } else if (modKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b' && problem !== null) {
        once(toggleExplorer);
      } else if (modKey && !e.shiftKey && !e.altKey && e.code === 'Backslash' && problem !== null) {
        once(() => {
          if (window.matchMedia(STACKED).matches) setPaneOpen(v => !v);
          else togglePaneSidebar();
        });
      } else if (e.altKey && !modKey && e.code === 'BracketRight') {
        once(onNextStep);
      } else if (e.altKey && !modKey && e.code === 'BracketLeft') {
        once(onPrevStep);
      } else if (modKey && !e.shiftKey && !e.altKey && e.code === 'Semicolon') {
        once(toggleScratchpad);
      } else if (e.key === '?' && !modKey && !e.altKey && !isEditable(e.target)) {
        once(onShortcuts);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    submit,
    runStep,
    problem,
    toggleExplorer,
    togglePaneSidebar,
    toggleFocus,
    onNextStep,
    onPrevStep,
    onShortcuts,
    toggleScratchpad,
  ]);

  // A layout is saved once the learner changes it; until then the defaults follow the screen it opens on.
  useEffect(() => {
    if (layout === loadedLayout.current) return;
    try {
      window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch {
      // storage disabled: the layout just does not persist
    }
  }, [layout]);
  // Grid templates in `fr` so the shares need no definite container size; the 8px track is the gutter.
  // The IDE track never goes below its pixel minimum, whatever the share, so Run and Submit stay on
  // screen; the shares are in percent so that, when it does, the pane's factor alone (never under 1fr)
  // still takes all the space left. A collapsed problem pane is a fixed strip with no gutter.
  const mainStyle = useMemo(
    () =>
      ({
        '--lb-cols': layout.pane
          ? `minmax(0, ${layout.x * 100}fr) 8px minmax(${ideMinPx(layout.explorer)}px, ${(1 - layout.x) * 100}fr)`
          : `${COLLAPSED_PANE} 1fr`,
      } as CSSProperties),
    [layout.x, layout.pane, layout.explorer],
  );
  const ideStyle = useMemo(() => ({'--lb-rows': `${layout.y}fr 8px ${1 - layout.y}fr`} as CSSProperties), [layout.y]);

  if (!loaded) return <LoadingScreen phase="progress" problemId={problemId} />;
  if (summary !== null && problem === null) {
    return <LoadingScreen onRetry={problemFailed ? retryProblem : undefined} phase="course" problemId={problemId} />;
  }

  return (
    <>
      <header className="border-ink-700 bg-ink-950/60 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-2">
        <div className="flex items-center gap-2">
          <button onClick={onBack} title="all problems" type="button">
            <BrandLockup />
          </button>
        </div>
        <ModeSwitch mode="practice" />
        <div className="ml-auto flex items-center gap-2">
          <span className="text-ink-300 flex items-center gap-1.5 text-[11px]">
            <span className="hidden sm:inline">language</span>
            {problem?.language === undefined ? (
              <Select
                align="right"
                label="language"
                onChange={onLanguage}
                options={LANGUAGE_OPTIONS}
                value={language}
              />
            ) : (
              <span
                className="border-ink-600 bg-ink-850 font-code text-ink-100 rounded-full border px-2.5 py-1 text-[11px]"
                title="This problem is written in one language">
                {LANGUAGE_LABEL[language]}
              </span>
            )}
          </span>
          <span
            className="border-ink-600 font-code text-ink-200 rounded-full border px-2.5 py-1 text-[11px]"
            title={profile.rank}>
            {profile.score}
            <span className="text-ink-400">/{profile.max}</span> pts
          </span>
          {timer !== null ? (
            <TimerPill onClick={onTimerClick} onExpire={onTimerExpired} problem={timedProblem} timer={timer} />
          ) : problem !== null ? (
            <TimerIdlePill
              onHistory={onTimerHistory}
              onStart={onStartTimer}
              problem={problem}
              sessions={problemSessions}
            />
          ) : null}
          {streak.current > 0 ? (
            <span
              className="border-iris-400/40 bg-iris-400/10 font-code text-iris-200 hidden rounded-full border px-2.5 py-1 text-[11px] sm:inline"
              title={`you accepted a step on ${streak.current} consecutive day${
                streak.current === 1 ? '' : 's'
              } (best ${streak.best})`}>
              {streak.current}d streak
            </span>
          ) : null}
          <button
            aria-label="scratchpad"
            aria-pressed={scratchOpen}
            className={`border-ink-600 hover:border-iris-400/60 hover:text-ink-50 flex h-7 w-7 items-center justify-center rounded-full border transition ${
              scratchOpen ? 'bg-iris-400/20 text-iris-200' : 'bg-ink-800 text-ink-300'
            }`}
            onClick={toggleScratchpad}
            title={`scratchpad: sketch the system while you build it (${mod(';')})`}
            type="button">
            <ScratchpadIcon />
          </button>
          <button
            aria-label="keyboard shortcuts"
            className="border-ink-600 bg-ink-800 text-ink-300 hover:border-iris-400/60 hover:text-ink-50 hidden h-7 w-7 items-center justify-center rounded-full border transition sm:flex"
            onClick={onShortcuts}
            title="keyboard shortcuts (?)"
            type="button">
            <KeyboardIcon />
          </button>
          <ThemeToggle />
        </div>
      </header>

      {problem === null || step === null || panes === null ? (
        <ProblemList
          activeDays={progress.activeDays}
          attempts={progress.attempts}
          badges={progress.badges}
          problems={problemSummaries}
          profile={profile}
          sessions={progress.sessions}
          streak={streak}
          today={today}
        />
      ) : (
        <main
          className="min-h-0 min-w-0 flex-1 overflow-y-auto outline-none lg:grid lg:grid-cols-[var(--lb-cols)] lg:overflow-hidden"
          id={CONTENT_ID}
          ref={mainRef}
          style={mainStyle}
          tabIndex={-1}>
          <section className="border-ink-700 min-h-0 min-w-0 border-b lg:h-full lg:border-b-0">
            <button
              className="text-iris-300 flex w-full items-center justify-between px-4 py-2 text-left text-[12px] font-semibold lg:hidden"
              onClick={togglePane}
              type="button">
              {lockedStep === null
                ? `Step ${stepIndex + 1}: ${step.title}`
                : `Step ${lockedIndex + 1}: ${lockedStep.title} (locked)`}
              <span>{paneOpen ? '▾' : '▸'}</span>
            </button>
            {/* Stacked, the brief flows in the page's scroll (the toggle above folds it); beside the IDE it scrolls on its own. */}
            <div
              className={`${paneOpen ? 'block' : 'hidden'} lg:h-full lg:overflow-hidden ${
                layout.pane ? 'lg:block' : 'lg:hidden'
              }`}>
              <panes.ProblemPane
                attempt={attempt}
                attempts={progress.attempts}
                certified={certified}
                debriefRequest={debriefRequest}
                language={language}
                lockedStep={lockedStep}
                onBack={onBack}
                onCertificate={onCertificate}
                onCollapse={togglePaneSidebar}
                onDownload={onDownloadProblem}
                onLoadSolution={onLoadSolution}
                onNextStep={onNextStep}
                onPrevStep={onPrevStep}
                onResetProblem={onResetProblem}
                onRevealHint={onRevealHint}
                onRevealSolution={onRevealSolution}
                onRevealUpTo={onRevealUpTo}
                onSelectStep={onSelectStep}
                onTab={setTab}
                problem={problem}
                shareUrl={shareUrl}
                step={step}
                stepIndex={stepIndex}
                tab={tab}
                userCode={stepCode}
              />
            </div>
            {layout.pane ? null : (
              <CollapsedPane
                onExpand={togglePaneSidebar}
                title={
                  lockedStep === null
                    ? `Step ${stepIndex + 1}: ${step.title}`
                    : `Step ${lockedIndex + 1}: ${lockedStep.title} (locked)`
                }
              />
            )}
          </section>

          {layout.pane ? <SplitGutter axis="x" className="hidden lg:flex" onDrag={dragX} onReset={resetX} /> : null}

          <section className="flex min-h-0 min-w-0 flex-col lg:h-full lg:flex-row">
            {layout.explorer ? (
              <aside className="border-ink-700 max-h-56 shrink-0 overflow-hidden border-b lg:h-full lg:max-h-none lg:w-52 lg:border-b-0 lg:border-r">
                <Explorer
                  attempts={progress.attempts}
                  language={language}
                  onCollapse={toggleExplorer}
                  onOpen={openTab}
                  openFile={openFile}
                  problem={problem}
                  provided={provided}
                  stepId={step.id}
                />
              </aside>
            ) : (
              <CollapsedExplorer onExpand={toggleExplorer} />
            )}
            <div
              className="flex min-h-0 min-w-0 flex-1 flex-col lg:grid lg:h-full lg:grid-rows-[var(--lb-rows)]"
              ref={ideRef}
              style={ideStyle}>
              <div className="flex h-[56vh] min-h-0 min-w-0 flex-col lg:h-auto" ref={editorColumnRef}>
                {/* The tab bar: the rule along its bottom is drawn by the inactive tabs and the filler, never under the active tab, which shares the editor's surface. */}
                <div className="bg-ink-900 flex h-9 shrink-0 items-stretch">
                  <div className="border-ink-700 flex shrink-0 items-center border-b px-1.5">
                    <button
                      aria-pressed={layout.explorer}
                      className={`hover:text-ink-50 flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition ${
                        layout.explorer ? 'bg-ink-800 text-ink-100' : 'text-ink-400'
                      }`}
                      onClick={toggleExplorer}
                      title={`${layout.explorer ? 'hide' : 'show'} the file explorer (${mod('B')})`}
                      type="button">
                      <svg
                        aria-hidden
                        fill="none"
                        height={13}
                        stroke="currentColor"
                        strokeWidth={1.6}
                        viewBox="0 0 16 16"
                        width={13}>
                        <rect height={11} rx={1.5} width={13} x={1.5} y={2.5} />
                        <path d="M6 2.5v11" />
                      </svg>
                    </button>
                  </div>
                  <FileTabs
                    language={language}
                    onClose={closeTab}
                    onOpen={openTab}
                    openFile={openFile}
                    openTabs={openTabs}
                    problem={problem}
                    provided={provided}
                    stepId={step.id}
                  />
                  <div className="border-ink-700 flex shrink-0 items-center gap-2 border-b pl-2 pr-2">
                    {showLibrary ? (
                      <span
                        className="font-code text-ink-400 hidden shrink-0 text-[10px] md:inline"
                        title="library the reference solution uses">
                        {LANGUAGE_STACK[language][step.concept] ?? ''}
                      </span>
                    ) : null}
                    <button
                      aria-label="editor settings"
                      className="text-ink-300 hover:text-ink-50 flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition"
                      onClick={onEditorSettings}
                      title="editor settings: font size, long lines, Vim"
                      type="button">
                      <GearIcon />
                    </button>
                    <button
                      aria-label="reset this file"
                      className={`text-ink-300 hover:text-ink-50 flex shrink-0 items-center justify-center rounded-md text-[11px] transition disabled:cursor-not-allowed disabled:opacity-30 ${
                        compactBar ? 'h-6 w-6' : 'px-2 py-1'
                      }`}
                      disabled={openFile === null || openProvided !== null}
                      onClick={onResetCode}
                      title="restore this file's starting code"
                      type="button">
                      {compactBar ? (
                        <svg
                          aria-hidden
                          fill="none"
                          height={13}
                          stroke="currentColor"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={1.8}
                          viewBox="0 0 16 16"
                          width={13}>
                          <path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v3h3" />
                        </svg>
                      ) : (
                        'reset'
                      )}
                    </button>
                    {runtimeHarness(step, language) !== undefined || program ? (
                      <button
                        className="border-ink-600 text-ink-200 hover:border-iris-400/60 hover:text-ink-50 shrink-0 whitespace-nowrap rounded-lg border px-2.5 py-[3px] text-[12px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
                        disabled={busy || lockedStep !== null}
                        onClick={runStep}
                        title={
                          lockedStep !== null
                            ? lockedTitle
                            : `${RUN_SHORTCUT} · ${
                                program
                                  ? `runs ${fileName(
                                      step.file,
                                      language,
                                    )} as a program in the browser, its self-test included`
                                  : `runs ${fileName(step.file, language)} against the example check`
                              }; nothing is recorded`
                        }
                        type="button">
                        {pending?.kind === 'run' ? 'Running…' : compactBar ? 'Run' : `Run ${RUN_KEYS}`}
                      </button>
                    ) : null}
                    <button
                      className="bg-iris-400 text-ink-950 hover:bg-iris-300 shrink-0 whitespace-nowrap rounded-lg px-3 py-1 text-[12px] font-bold transition disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={busy || lockedStep !== null}
                      onClick={submit}
                      title={
                        lockedStep !== null
                          ? lockedTitle
                          : `${SUBMIT_SHORTCUT} · judges ${fileName(step.file, language)}`
                      }
                      type="button">
                      {pending?.kind === 'submit' ? 'Judging…' : compactBar ? 'Submit' : `Submit ${SUBMIT_KEYS}`}
                    </button>
                  </div>
                </div>
                {openFile === null ? (
                  <div className="text-ink-400 flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-[12px]">
                    <span>No file open — pick one in the explorer.</span>
                    <button className={ghostButtonClass} onClick={onOpenTask} type="button">
                      open {fileName(step.file, language)}
                    </button>
                  </div>
                ) : openProvided !== null ? (
                  <>
                    <div className="border-ink-700 bg-ink-850/60 text-ink-300 flex shrink-0 items-start gap-2 border-b px-3 py-1.5 text-[11px] leading-5">
                      <span aria-hidden className="mt-1 shrink-0">
                        <EyeGlyph />
                      </span>
                      <span>{openProvided.note}</span>
                    </div>
                    <panes.StepEditor
                      className="min-h-0 min-w-0 flex-1"
                      fileKey={`${problem.id}/${openFile}/${language}`}
                      label={`${openProvided.path}, read-only`}
                      language={openProvided.syntax}
                      readOnly
                      value={openProvided.text}
                    />
                  </>
                ) : (
                  <panes.StepEditor
                    baseline={openStarter}
                    className="min-h-0 min-w-0 flex-1"
                    error={editorError}
                    fileKey={`${problem.id}/${openFile}/${language}`}
                    label={openName}
                    language={language}
                    onChange={onCodeChange}
                    onRun={runStep}
                    onSubmit={submit}
                    resetKey={resetKey}
                    value={openCode}
                    viewRef={editorRef}
                  />
                )}
              </div>
              <SplitGutter axis="y" className="hidden lg:flex" onDrag={dragY} onReset={resetY} />
              <div
                className="border-ink-700 flex h-[40vh] min-h-0 min-w-0 flex-col border-t lg:h-auto lg:border-t-0"
                ref={verdictRef}>
                <panes.VerdictPane
                  attempt={attempt}
                  comparing={comparing}
                  consoleRun={consoleRun}
                  earned={earned}
                  executes={runtimeHarness(step, language) !== undefined}
                  issueUrl={issueUrl}
                  language={language}
                  locked={lockedNotice}
                  nextTitle={problem.steps[stepIndex + 1]?.title}
                  onCertificate={certified ? onCertificate : undefined}
                  onCompare={compare}
                  onNext={stepIndex + 1 < problem.steps.length ? onNextStep : undefined}
                  onRevealLine={onRevealLine}
                  onShowDebrief={onShowDebrief}
                  onTab={setBottomTab}
                  onViewSubmission={onViewSubmission}
                  pending={pending}
                  problemId={problem.id}
                  program={program}
                  reference={reference}
                  running={running}
                  runtime={runtimeStatus}
                  shareUrl={stepShareUrl}
                  stale={verdict !== null && verdictCode !== stepCode}
                  step={step}
                  stepHref={stepPath(problem, step)}
                  tab={bottomTab}
                  verdict={verdict}
                />
              </div>
            </div>
          </section>
        </main>
      )}
      {celebration > 0 ? <Confetti key={celebration} onDone={onCelebrated} /> : null}
      {dialog}
      {/*
       * Clear of the verdict and its "next step" and debrief links: beside the IDE the verdict fills the
       * bottom of the right column, so the stack sits at the top, under the editor's tab bar; stacked, the
       * verdict is scrolled to the top of the screen, so the stack stays at the bottom.
       */}
      {toasts.length > 0 ? (
        <div className="pointer-events-none fixed bottom-4 right-4 z-[70] flex w-[300px] flex-col gap-2 lg:bottom-auto lg:top-24">
          {toasts.map(t => (
            <BadgeToast badge={t.badge} id={t.id} key={t.id} onDismiss={dismissToast} />
          ))}
        </div>
      ) : null}
      {scratchOpen ? (
        <Scratchpad
          key={scratchKey}
          onChange={onScratchChange}
          onClose={closeScratchpad}
          problem={problem}
          shapes={scratchpads[scratchKey]?.shapes ?? EMPTY_SHAPES}
        />
      ) : null}
    </>
  );
});
LeetBuildPlayground.displayName = 'LeetBuildPlayground';

export default LeetBuildPlayground;
