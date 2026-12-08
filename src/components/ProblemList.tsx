import Link from 'next/link';
import {useRouter} from 'next/router';
import {
  type FC,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {createPortal} from 'react-dom';

import {
  type CourseKind,
  type TrackFilter,
  applyListQuery,
  inTrack,
  isDefaultQuery,
  KIND,
  kindOf,
  problemStatus,
  TRACK_HINT,
  TRACK_LABEL,
  TRACK_TINT,
} from '@/lib/catalog';
import {type NextPick, type Streak, activityByDay, badgeProgress, BADGES, nextPick} from '@/lib/gamify';
import {type LandingStart, LandingFrame} from '@/lib/landing';
import {useListQuery} from '@/lib/listQuery';
import {LIST_ROOT_ID, rememberListView, restoreListView} from '@/lib/listReturn';
import {rememberReturning} from '@/lib/returning';
import {type Profile, type StepAttempt, OPEN_ATTEMPT, problemScore, rankProgress} from '@/lib/scoring';
import {type TimedSession, bestSession, formatClock} from '@/lib/timer';
import {type Difficulty, type ProblemSummary, stepKey, stepPath} from '@/lib/types';

import {BackupActions} from './Backup';
import {BadgeCatalog, BadgeGlyph} from './Badges';
import {useDialog} from './Dialog';
import {ActivityHeatmap} from './Heatmap';
import {ListControls} from './ListControls';
import {CompanyChip, ConceptChip, DifficultyChip, TagChip} from './paneShared';
import {Clock, SessionList} from './Timer';

/**
 * The landing page: a short profile strip — where you stand (points inside a rank ring, the next
 * rank), the streak, the badges you have — one row of progress per track, and then the problems,
 * which are the point of the page. Everything secondary (difficulty breakdown, acceptance rate,
 * the full badge catalog with progress) is one click away, not on the page.
 */

const DIFFICULTY_BAR: Record<Difficulty, string> = {
  easy: 'bg-success-400',
  medium: 'bg-warning-400',
  hard: 'bg-danger-400',
};

/** The row number carries the difficulty colour, the way the mock scenario cards carry their accent. */
const DIFFICULTY_RING: Record<Difficulty, string> = {
  easy: 'border-success-400/50 text-success-300',
  medium: 'border-warning-400/50 text-warning-300',
  hard: 'border-danger-400/50 text-danger-300',
};

/**
 * The row's catalogue number in a ring of its difficulty colour. A solved problem keeps its number on an
 * iris disc, the colour of its "solved" label: the digits are cut out of it, so the card shows through.
 */
const RowNumber: FC<{n: number; difficulty: Difficulty; solved: boolean; started: boolean}> = memo(
  ({n, difficulty, solved, started}) => {
    const maskId = useId();
    if (!solved)
      return (
        <span
          className={`font-code flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold ${
            DIFFICULTY_RING[difficulty]
          } ${started ? 'bg-ink-800' : ''}`}>
          {n}
        </span>
      );
    return (
      <svg aria-label={`${n}, solved`} className="text-iris-400 h-7 w-7 shrink-0" role="img" viewBox="0 0 28 28">
        <mask id={maskId}>
          <rect fill="white" height={28} width={28} />
          <text
            className="font-code"
            dominantBaseline="central"
            fill="black"
            fontSize={11}
            fontWeight={600}
            textAnchor="middle"
            x={14}
            y={14}>
            {n}
          </text>
        </mask>
        <circle cx={14} cy={14} fill="currentColor" mask={`url(#${maskId})`} r={14} />
      </svg>
    );
  },
);
RowNumber.displayName = 'RowNumber';

const RING = {size: 60, stroke: 5};

/** Points inside a ring that fills as the learner approaches the next rank. */
const RankRing: FC<{score: number; share: number; top: boolean}> = memo(({score, share, top}) => {
  const r = (RING.size - RING.stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative inline-flex shrink-0" style={{width: RING.size, height: RING.size}}>
      <svg aria-hidden className="-rotate-90" height={RING.size} width={RING.size}>
        <circle
          className="stroke-ink-700"
          cx={RING.size / 2}
          cy={RING.size / 2}
          fill="none"
          r={r}
          strokeWidth={RING.stroke}
        />
        <circle
          className="stroke-iris-400 transition-[stroke-dashoffset] duration-500"
          cx={RING.size / 2}
          cy={RING.size / 2}
          fill="none"
          r={r}
          strokeDasharray={c}
          strokeDashoffset={c * (1 - (top ? 1 : share))}
          strokeLinecap="round"
          strokeWidth={RING.stroke}
        />
      </svg>
      <span className="font-code text-ink-50 absolute inset-0 flex items-center justify-center text-[15px] font-semibold">
        {score}
      </span>
    </span>
  );
});
RankRing.displayName = 'RankRing';

const Flame: FC<{lit: boolean}> = memo(({lit}) => (
  <svg
    aria-hidden
    className={lit ? 'text-warning-400' : 'text-ink-500'}
    fill="currentColor"
    height={18}
    viewBox="0 0 16 16"
    width={18}>
    <path d="M8.6 1.2c.3 2.3 2.9 3.4 3.4 6.2.6 3.2-1.7 5.9-4.3 5.9S3.3 11 3.9 8.3c.3-1.3 1.1-2.2 1.6-2.9.2 1 .7 1.6 1.4 1.9-.4-2.3.3-4.5 1.7-6.1Zm-.7 5.9c-.9 1.1-1.6 2-1.5 3.1.1 1.3 1 2 1.9 2s1.8-.8 1.7-2.1c0-1.1-.9-1.8-2.1-3Z" />
  </svg>
));
Flame.displayName = 'Flame';

const DIFFICULTY_TEXT: Record<Difficulty, string> = {
  easy: 'text-success-300',
  medium: 'text-warning-300',
  hard: 'text-danger-300',
};

const DIFFICULTY_SHORT: Record<Difficulty, string> = {easy: 'Easy', medium: 'Med.', hard: 'Hard'};

/** Problems solved by difficulty, the way LeetCode counts them: a problem is solved when every step is accepted. */
const SolvedByDifficulty: FC<{profile: Profile}> = memo(({profile}) => {
  const solved = profile.solved.easy + profile.solved.medium + profile.solved.hard;
  const total = profile.problems.easy + profile.problems.medium + profile.problems.hard;
  return (
    <div className="min-w-[13rem]" title="a problem counts as solved when every step is accepted">
      <p className="flex items-baseline justify-between text-[12px]">
        <span className="text-ink-300 font-bold uppercase tracking-wider">Solved</span>
        <span className="font-code text-ink-100">
          {solved}
          <span className="text-ink-400">/{total}</span>
        </span>
      </p>
      <ul className="mt-1 space-y-1">
        {(['easy', 'medium', 'hard'] as const).map(d => (
          <li className="flex items-center gap-2 text-[12px]" key={d}>
            <span className={`w-9 font-semibold ${DIFFICULTY_TEXT[d]}`}>{DIFFICULTY_SHORT[d]}</span>
            <span className="bg-ink-700 h-2 flex-1 overflow-hidden rounded-full">
              <span
                className={`block h-full rounded-full ${DIFFICULTY_BAR[d]}`}
                style={{
                  width: profile.problems[d] === 0 ? '0%' : `${(100 * profile.solved[d]) / profile.problems[d]}%`,
                }}
              />
            </span>
            <span className="font-code text-ink-100 w-9 text-right">
              {profile.solved[d]}
              <span className="text-ink-400">/{profile.problems[d]}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
});
SolvedByDifficulty.displayName = 'SolvedByDifficulty';

const DIFFICULTY_WORD: Record<Difficulty, string> = {easy: 'Easy', medium: 'Medium', hard: 'Hard'};

const NEXT_LABEL: Record<NextPick['reason'], string> = {
  start: 'Start here:',
  continue: 'Continue',
  daily: 'Today’s step:',
};

const NEXT_TITLE: Record<NextPick['reason'], string> = {
  start: 'an easy first course',
  continue: 'the next step of the course you worked on last',
  daily: 'the step of the day, one you can open right now',
};

/** Where to go next, in a line: an easy first course, the course in progress, or the step of the day. */
const NextLink: FC<{pick: NextPick}> = memo(({pick}) => (
  <Link
    className="border-iris-400/40 bg-iris-400/10 text-iris-300 hover:bg-iris-400/20 mt-1 inline-flex max-w-full items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-semibold transition"
    href={stepPath(pick.problem, pick.step)}
    title={`${NEXT_TITLE[pick.reason]}: ${pick.problem.title}, step ${pick.index + 1}, ${pick.step.title}`}>
    <span className="shrink-0">{NEXT_LABEL[pick.reason]}</span>
    <span className="text-ink-50 min-w-0 truncate font-bold">{pick.problem.title}</span>
    <span className="shrink-0">
      ·{' '}
      {pick.reason === 'start'
        ? `${DIFFICULTY_WORD[pick.problem.difficulty]} · ~${pick.problem.minutes} min`
        : `step ${pick.index + 1}`}{' '}
      ›
    </span>
  </Link>
));
NextLink.displayName = 'NextLink';

const ProfileStrip: FC<{
  profile: Profile;
  streak: Streak;
  badges: Record<string, number>;
  problems: readonly ProblemSummary[];
  attempts: Record<string, StepAttempt>;
  activeDays: readonly string[];
  today: string;
  sessions: readonly TimedSession[];
  next: NextPick | null;
}> = memo(({profile, streak, badges, problems, attempts, activeDays, today, sessions, next}) => {
  const rank = rankProgress(profile.score, profile.max);
  const share = Math.min(1, Math.max(0, (profile.score - rank.from) / Math.max(1, rank.nextAt - rank.from)));
  const earned = useMemo(() => BADGES.filter(b => badges[b.id] !== undefined), [badges]);
  const progress = useMemo(
    () => badgeProgress(problems, attempts, activeDays, today, sessions),
    [problems, attempts, activeDays, today, sessions],
  );
  const [statsOpen, setStatsOpen] = useState(false);
  const toggleStats = useCallback(() => setStatsOpen(v => !v), []);
  const [dialog, openDialog] = useDialog();
  const onAllBadges = useCallback(() => {
    void openDialog({
      title: `Badges · ${earned.length} of ${BADGES.length}`,
      body: <BadgeCatalog earned={badges} progress={progress} />,
      wide: true,
    });
  }, [openDialog, earned.length, badges, progress]);
  const counted = useMemo(() => sessions.filter(s => s.counted).length, [sessions]);
  const activity = useMemo(() => activityByDay(attempts, activeDays), [attempts, activeDays]);
  const onRuns = useCallback(() => {
    void openDialog({
      title: `Timed runs · ${sessions.length}`,
      body:
        sessions.length === 0 ? (
          <p>No timed runs yet. Open a problem and press Start under “Timed run” to race its estimate from step 1.</p>
        ) : (
          <SessionList problems={problems} sessions={sessions} showProblem />
        ),
      wide: sessions.length > 0,
    });
  }, [openDialog, sessions, problems]);
  const shown = earned.slice(-5);
  return (
    <section className="border-iris-400/20 from-iris-400/[0.06] bg-ink-850 rounded-2xl border bg-gradient-to-br to-transparent px-5 py-4">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
        {/* Where you stand */}
        <div className="flex min-w-0 items-center gap-3">
          <RankRing score={profile.score} share={share} top={rank.next === null} />
          <div className="min-w-0">
            <p className="from-iris-200 to-ink-50 bg-gradient-to-r bg-clip-text text-[17px] font-extrabold leading-tight text-transparent">
              {rank.rank}
            </p>
            <p className="text-ink-300 text-[12px]">
              <span className="font-code text-ink-100">{profile.score}</span>
              <span className="text-ink-400"> / {profile.max} pts</span>
              {rank.next === null ? (
                <span> · top of the ladder</span>
              ) : (
                <span>
                  {' '}
                  · <span className="font-code text-ink-100">{rank.nextAt - profile.score}</span> to {rank.next}
                </span>
              )}
            </p>
          </div>
        </div>

        <SolvedByDifficulty profile={profile} />

        {/* The habit and what to aim for: the streak with where to go next, the badges under it */}
        <div className="flex min-w-0 max-w-[24rem] flex-col items-start gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Flame lit={streak.current > 0} />
            <div className="min-w-0" title="accept a step on consecutive days">
              <p
                className={`text-[14px] font-bold leading-tight ${
                  streak.current > 0 ? 'text-ink-50' : 'text-ink-200'
                }`}>
                {streak.current > 0 ? `${streak.current}-day streak` : 'No streak yet'}
                <span className="text-ink-400 text-[12px] font-normal">
                  {streak.today ? ' · safe today' : streak.current > 0 ? ' · keep it today' : ''}
                  {streak.best > streak.current ? ` · best ${streak.best}` : ''}
                </span>
              </p>
              {next !== null ? (
                <NextLink pick={next} />
              ) : (
                <p className="text-ink-400 text-[12px]">every step is done: start a course over to keep it</p>
              )}
            </div>
          </div>

          <button
            className="hover:bg-ink-800 group -mx-1.5 flex items-center gap-2 rounded-lg px-1.5 py-1 text-left transition"
            onClick={onAllBadges}
            title="every badge, with how far along you are"
            type="button">
            <span className="flex items-center gap-1">
              {shown.length === 0 ? (
                <BadgeGlyph badge={BADGES[0]} earned={false} size="sm" />
              ) : (
                shown.map(b => (
                  <span key={b.id} title={b.title}>
                    <BadgeGlyph badge={b} earned size="sm" />
                  </span>
                ))
              )}
              {earned.length > shown.length ? (
                <span className="font-code text-ink-400 text-[10px]">+{earned.length - shown.length}</span>
              ) : null}
            </span>
            <span className="text-[12px] leading-tight">
              <span className="text-ink-50 font-bold">{earned.length}</span>
              <span className="text-ink-400"> / {BADGES.length} badges · </span>
              <span className="text-iris-300 group-hover:text-iris-200">
                {earned.length === 0 ? 'see what to aim for ›' : 'all badges ›'}
              </span>
            </span>
          </button>
        </div>
      </div>

      {/* Progress: one row, one bar per track */}
      <div className="border-ink-700/70 mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 border-t pt-2.5">
        {profile.tracks.map(t => (
          <div
            className="flex min-w-[11rem] flex-1 items-center gap-2.5 text-[12px]"
            key={t.track}
            title={`${TRACK_HINT[t.track] ?? TRACK_LABEL[t.track]}: ${t.accepted} of ${t.total} steps accepted`}>
            <span className="text-ink-200 shrink-0 whitespace-nowrap font-semibold">{TRACK_LABEL[t.track]}</span>
            <span className="bg-ink-700 h-2 min-w-[2.5rem] flex-1 overflow-hidden rounded-full">
              <span
                className={`block h-full rounded-full ${TRACK_TINT[t.track].bg}`}
                style={{width: t.total === 0 ? '0%' : `${(100 * t.accepted) / t.total}%`}}
              />
            </span>
            <span className="font-code text-ink-300 shrink-0 text-right text-[11px] tabular-nums">
              {t.accepted}/{t.total}
            </span>
          </div>
        ))}
        <button
          aria-expanded={statsOpen}
          className="text-ink-400 hover:text-ink-50 ml-auto basis-full rounded-md px-1.5 py-0.5 text-right text-[12px] transition sm:basis-auto"
          onClick={toggleStats}
          type="button">
          stats {statsOpen ? '▴' : '▾'}
        </button>
      </div>

      {statsOpen ? (
        <div className="border-ink-700/70 mt-2.5 space-y-3 border-t pt-3">
          <ActivityHeatmap days={activity} streak={streak} today={today} />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12px]">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-ink-300">steps accepted</dt>
              <dd className="font-code text-ink-100">{profile.stepsAccepted}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-ink-300">revealed</dt>
              <dd className="font-code text-ink-100">{profile.stepsRevealed}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-ink-300">submissions</dt>
              <dd className="font-code text-ink-100">{profile.submissions}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-ink-300">acceptance</dt>
              <dd className="font-code text-ink-100">{Math.round(profile.acceptance * 100)}%</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-ink-300">timed runs</dt>
              <dd className="text-ink-100 flex items-baseline gap-2">
                <span className="font-code">
                  {sessions.length === 0 ? (
                    '0'
                  ) : (
                    <>
                      {counted} counted <span className="text-ink-400">/ {sessions.length}</span>
                    </>
                  )}
                </span>
                <button
                  className="text-iris-300 hover:text-iris-200 text-[12px] transition"
                  onClick={onRuns}
                  title={sessions.length === 0 ? 'how timed runs work' : 'every timed run, newest first'}
                  type="button">
                  {sessions.length === 0 ? 'race a problem’s estimate ›' : 'history ›'}
                </button>
              </dd>
            </div>
            <p className="text-ink-400 col-span-2 text-[11px]">
              Scored like a contest: each hint −20%, each wrong submission −5% (floor 25%), a revealed step 0.
            </p>
          </dl>
          <BackupActions problems={problems} />
        </div>
      ) : null}
      {dialog}
    </section>
  );
});
ProfileStrip.displayName = 'ProfileStrip';

/** One square per step, as on the share card: solid = first try, tinted = with help, outlined = revealed, dim = open. */
const StepSquares: FC<{problem: ProblemSummary; attempts: Record<string, StepAttempt>}> = memo(
  ({problem, attempts}) => (
    <span aria-hidden className="flex items-center gap-[3px]">
      {problem.steps.map(step => {
        const attempt = attempts[stepKey(problem.id, step.id)] ?? OPEN_ATTEMPT;
        const tone =
          attempt.status === 'accepted'
            ? attempt.hints === 0 && attempt.wrong === 0
              ? 'bg-iris-400'
              : 'bg-iris-400/45'
            : attempt.status === 'revealed'
            ? 'border-warning-400/70 border'
            : 'bg-ink-700';
        return <span className={`h-2.5 w-2.5 rounded-[3px] ${tone}`} key={step.id} />;
      })}
    </span>
  ),
);
StepSquares.displayName = 'StepSquares';

/**
 * What a track asks of the learner, as a strip under the toolbar while its tab is selected: how its
 * courses work in a line, then the skills they test as chips that explain themselves on hover. The
 * DL/LM track writes the internals of frontier models; the systems track needs no strip, its
 * courses say what they are.
 */
const TRACK_BRIEF: Partial<
  Record<TrackFilter, {lead: string; skills: readonly {title: string; body: string}[]; frame: string; chip: string}>
> = {
  dllm: {
    lead: 'In these courses you write the internals of frontier models from scratch, in PyTorch or CUDA. The six skills they test:',
    skills: [
      {
        title: 'Architecture',
        body: 'Attention, RoPE, norms, a GPT-2 block, MoE routing, LoRA and diffusion from their equations, every tensor shape accounted for.',
      },
      {
        title: 'Numerics',
        body: 'Finite and exact at the edges: max-shifted softmax, float32 statistics under bf16, loss scaling, Welford merges.',
      },
      {
        title: 'Training',
        body: 'Optimizer state, warmup and cosine, gradient clipping and accumulation, mixed precision.',
      },
      {
        title: 'Parallelism',
        body: 'Work mapped onto the GPU: grids, blocks, warps, shuffles, shared-memory tiles and barriers.',
      },
      {
        title: 'Bandwidth',
        body: 'Fewer bytes moved: coalesced and vector loads, fusion, tiling, tensor cores, copies overlapped with compute.',
      },
      {
        title: 'Verification',
        body: 'Proof against a reference: PyTorch to 1e-5, gradcheck in float64, a CPU reference, then PASS.',
      },
    ],
    frame: 'border-concept-cuda/30 from-concept-cuda/[0.10]',
    chip: 'border-concept-cuda/30 bg-concept-cuda/[0.08] text-concept-cuda',
  },
};

const TrackBrief: FC<{track: TrackFilter}> = memo(({track}) => {
  const brief = TRACK_BRIEF[track];
  if (brief === undefined) return null;
  return (
    <div
      className={`${brief.frame} mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border bg-gradient-to-r via-transparent to-transparent px-4 py-3`}>
      <p className="text-ink-200 text-[12px]">{brief.lead}</p>
      <div className="flex flex-wrap gap-1.5">
        {brief.skills.map(skill => (
          <span
            className={`${brief.chip} rounded-full border px-2.5 py-0.5 text-[11px] font-semibold`}
            key={skill.title}
            title={skill.body}>
            {skill.title}
          </span>
        ))}
      </div>
    </div>
  );
});
TrackBrief.displayName = 'TrackBrief';

/** The debugging courses' marker: every step's starter works but hides flaws. */
const DebuggingChip: FC = memo(() => (
  <span
    className="border-ink-500 text-ink-100 inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
    title={KIND.debug.blurb}>
    <svg aria-hidden fill="none" height={10} stroke="currentColor" strokeWidth={1.5} viewBox="0 0 16 16" width={10}>
      <ellipse cx={8} cy={9.5} rx={3.5} ry={4.5} />
      <path
        d="M8 6v8M5.5 2.5 6.6 5M10.5 2.5 9.4 5M1.5 9h3M11.5 9h3M2 13.5l2.8-1.3M14 13.5l-2.8-1.3"
        strokeLinecap="round"
      />
    </svg>
    {KIND.debug.label}
  </span>
));
DebuggingChip.displayName = 'DebuggingChip';

const ProblemRow: FC<{
  problem: ProblemSummary;
  index: number;
  attempts: Record<string, StepAttempt>;
  best: TimedSession | null;
  /** Under a section header that already names the kind, the row leaves out its kind chip. */
  sectioned: boolean;
}> = memo(({problem, index, attempts, best, sectioned}) => {
  const score = problemScore(problem, attempts);
  const status = problemStatus(problem, attempts);
  const solved = status === 'solved';
  const started = status === 'started';
  /** Where a started problem picks up: its first step not yet done. */
  const resume =
    started && !solved
      ? problem.steps.find(s => (attempts[stepKey(problem.id, s.id)] ?? OPEN_ATTEMPT).status === 'open')
      : undefined;
  return (
    <li>
      <Link
        className="border-ink-700 bg-ink-850 hover:border-iris-400/60 hover:bg-ink-800 group flex w-full items-center gap-3 rounded-xl border px-4 py-3.5 text-left transition"
        href={resume === undefined ? `/${problem.id}` : stepPath(problem, resume)}>
        <RowNumber difficulty={problem.difficulty} n={index + 1} solved={solved} started={started} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-ink-50 group-hover:text-iris-200 text-[14px] font-bold">{problem.title}</span>
            <DifficultyChip difficulty={problem.difficulty} />
            {!sectioned && kindOf(problem) === 'debug' ? <DebuggingChip /> : null}
            {problem.tag !== undefined ? <TagChip tag={problem.tag} /> : null}
            {problem.company !== undefined ? <CompanyChip company={problem.company} /> : null}
            {/* A course covers every concept, so its chips would say nothing; a single-topic problem names its one. */}
            {problem.concepts.length === 1 ? <ConceptChip concept={problem.concepts[0]} /> : null}
          </span>
          <span className="text-ink-300 mt-1 block text-[13px] leading-5">{problem.tagline}</span>
          <span className="text-ink-300 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
            <StepSquares attempts={attempts} problem={problem} />
            <span className="font-code">
              {score.done}/{score.total} steps
            </span>
            <span className="font-code">
              {score.score}/{score.max} pts
            </span>
            <span className="font-code">~{problem.minutes} min</span>
            {best !== null ? (
              <span
                className="font-code text-success-300 flex items-center gap-1"
                title="your fastest timed run within the budget">
                <Clock />
                {formatClock(best.elapsed)}
              </span>
            ) : null}
            {score.accepted < score.done ? (
              <span className="font-code text-warning-300">{score.done - score.accepted} revealed</span>
            ) : null}
          </span>
        </span>
        <span className="hidden shrink-0 text-right sm:block">
          <span
            className={`block text-[12px] font-semibold ${
              solved ? 'text-iris-300' : 'text-ink-400 group-hover:text-iris-200'
            }`}>
            {solved ? 'solved' : started ? 'continue ›' : 'start ›'}
          </span>
          {resume !== undefined ? (
            <span className="text-ink-400 block max-w-[12rem] truncate text-[11px]">
              step {problem.steps.indexOf(resume) + 1} · {resume.title}
            </span>
          ) : null}
        </span>
      </Link>
    </li>
  );
});
ProblemRow.displayName = 'ProblemRow';

/** A section of the list: the kind, how many of its rows are shown, and what its courses ask. Sticks while its rows scroll. */
const SectionHeader: FC<{id: string; kind: CourseKind; count: number}> = memo(({id, kind, count}) => (
  <h2 className="bg-ink-900/95 sticky top-0 z-10 flex items-baseline gap-2 pb-1.5 pt-1 backdrop-blur" id={id}>
    <span className="text-ink-50 shrink-0 text-[14px] font-bold">{KIND[kind].section}</span>
    <span className="font-code bg-ink-800 text-ink-200 shrink-0 rounded-full px-1.5 text-[11px]">{count}</span>
    <span className="text-ink-400 hidden min-w-0 truncate text-[12px] sm:inline">{KIND[kind].blurb}</span>
  </h2>
));
SectionHeader.displayName = 'SectionHeader';

const ProblemList: FC<{
  problems: readonly ProblemSummary[];
  attempts: Record<string, StepAttempt>;
  profile: Profile;
  streak: Streak;
  badges: Record<string, number>;
  activeDays: readonly string[];
  today: string;
  sessions: readonly TimedSession[];
}> = memo(({problems, attempts, profile, streak, badges, activeDays, today, sessions}) => {
  const [query, update, reset] = useListQuery();
  const router = useRouter();
  const shown = useMemo(() => applyListQuery(problems, attempts, query), [problems, attempts, query]);
  // The way back: every navigation off the list (a row, the header, Back) and a reload keep its query
  // and scroll; mounting on that view again, once the query is read, puts the scroll back before paint.
  useEffect(() => {
    router.events.on('routeChangeStart', rememberListView);
    window.addEventListener('pagehide', rememberListView);
    return () => {
      router.events.off('routeChangeStart', rememberListView);
      window.removeEventListener('pagehide', rememberListView);
    };
  }, [router.events]);
  // The list renders under the page's hero, into `list` (src/lib/landing.ts); off the landing route there is none.
  const {list, setStart} = useContext(LandingFrame);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (!router.isReady || list === null || restored.current) return;
    restored.current = true;
    restoreListView();
  }, [router.isReady, list]);
  // The next visit opens on the compact hero once there is progress (src/lib/returning.ts).
  useEffect(() => rememberReturning({submissions: profile.submissions, attempts}), [profile.submissions, attempts]);
  const numbers = useMemo(() => new Map(problems.map((p, i) => [p.id, i])), [problems]);
  // In the catalogue order, the rows fall into sections by kind, in the order each kind first appears;
  // other sorts mix the kinds, and a single kind needs no header.
  const sections = useMemo(() => {
    if (query.sort !== 'order') return null;
    const groups: {kind: CourseKind; rows: ProblemSummary[]}[] = [];
    for (const problem of shown) {
      const kind = kindOf(problem);
      const group = groups.find(g => g.kind === kind);
      if (group === undefined) groups.push({kind, rows: [problem]});
      else group.rows.push(problem);
    }
    return groups.length > 1 ? groups : null;
  }, [shown, query.sort]);
  const row = useCallback(
    (problem: ProblemSummary) => (
      <ProblemRow
        attempts={attempts}
        best={bestSession(sessions, problem.id)}
        index={numbers.get(problem.id) ?? 0}
        key={problem.id}
        problem={problem}
        sectioned={sections !== null}
      />
    ),
    [attempts, sessions, numbers, sections],
  );
  const next = useMemo(() => nextPick(problems, attempts, today), [problems, attempts, today]);
  // The tab's courses: what "n/total solved" counts, before any search or filter narrows the rows.
  const inTab = useMemo(() => problems.filter(p => inTrack(p, query.track)), [problems, query.track]);
  const solvedCount = useMemo(
    () => inTab.filter(p => problemStatus(p, attempts) === 'solved').length,
    [inTab, attempts],
  );
  const start = useMemo<LandingStart | undefined>(
    () =>
      next === null
        ? undefined
        : {
            href: stepPath(next.problem, next.step),
            label: next.reason === 'continue' ? 'Continue practising' : 'Start practising',
            title: `${next.problem.title}, step ${next.index + 1}: ${next.step.title}`,
          },
    [next],
  );
  // The hero's button follows progress before the frame is painted.
  useLayoutEffect(() => setStart(start), [setStart, start]);
  if (list === null) return null;
  return createPortal(
    <div className="w-full" id={LIST_ROOT_ID}>
      <div className="mx-auto w-full max-w-5xl space-y-6 px-5 py-6">
        <ProfileStrip
          activeDays={activeDays}
          attempts={attempts}
          badges={badges}
          next={next}
          problems={problems}
          profile={profile}
          sessions={sessions}
          streak={streak}
          today={today}
        />
        <section id="problems">
          <div className="mb-3">
            <ListControls
              query={query}
              reset={reset}
              shown={shown.length}
              solved={solvedCount}
              total={inTab.length}
              update={update}
            />
          </div>
          <TrackBrief track={query.track} />
          {/* The list's one status line: how many rows the query keeps, or (visibly) that none does. Positioned, so
              the hidden count stays inside the scrolling list instead of stretching the page below it. */}
          <div className="relative" role="status">
            {shown.length === 0 ? (
              <p className="border-ink-700 text-ink-300 rounded-xl border border-dashed px-4 py-6 text-center text-[12px]">
                No course matches{query.q.trim() !== '' ? ` “${query.q.trim()}”` : ''} with these filters.{' '}
                <button className="text-iris-300 hover:text-iris-200 transition" onClick={reset} type="button">
                  Clear them ›
                </button>
              </p>
            ) : isDefaultQuery(query) ? null : (
              <p className="sr-only">{`${shown.length} of ${inTab.length} courses`}</p>
            )}
          </div>
          {shown.length === 0 ? null : sections === null ? (
            <ul className="space-y-2.5">{shown.map(row)}</ul>
          ) : (
            <div className="space-y-4">
              {sections.map(s => (
                <section aria-labelledby={`kind-${s.kind}`} key={s.kind}>
                  <SectionHeader count={s.rows.length} id={`kind-${s.kind}`} kind={s.kind} />
                  <ul className="space-y-2.5">{s.rows.map(row)}</ul>
                </section>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>,
    list,
  );
});
ProblemList.displayName = 'ProblemList';

export default ProblemList;
