/**
 * The problem list's track tabs, search, filters and sort, as pure functions over a `ListQuery` —
 * the same shape the landing page keeps in its URL (`/?track=dllm&q=redis&difficulty=hard&sort=points`),
 * so a filtered view is a link. Rows keep their catalogue number whatever the order on screen.
 */
import {debuggingCourses} from '@/data/problems/summaries';

import {worked} from './gamify';
import {type StepAttempt, OPEN_ATTEMPT, problemScore, STEP_POINTS} from './scoring';
import {
  type Difficulty,
  type ProblemSummary,
  type ProblemTag,
  type Track,
  CONCEPT_LABEL,
  DIFFICULTIES,
  stepKey,
  TAG_LABEL,
} from './types';

export type StatusFilter = 'all' | 'open' | 'started' | 'solved';
export type SortKey = 'order' | 'difficulty' | 'points' | 'minutes' | 'progress' | 'title';
/** The tabs above the list, LeetCode-style: every course, the systems track, or the deep-learning track. */
export type TrackFilter = 'all' | 'systems' | 'dllm';

/**
 * The kinds of course, which the list's sections follow in catalogue order: a systems course where
 * you build a service step by step, a one-step drill, a debugging course (every step starts from a
 * starter that works but hides flaws) and a deep-learning problem.
 */
export type CourseKind = 'build' | 'drill' | 'debug' | 'dllm';
/** The kinds the filter menu offers; deep learning has its own track tab. */
export type KindFilter = Exclude<CourseKind, 'dllm'> | 'all';
export const KIND_FILTERS: readonly Exclude<KindFilter, 'all'>[] = ['build', 'drill', 'debug'];

/** `label`: the filter chip, the row marker and what search matches; `section`: the list's header over the kind. */
export const KIND: Record<CourseKind, {label: string; section: string; blurb: string}> = {
  build: {label: 'Build', section: 'Build a system', blurb: 'A real service, built one step at a time.'},
  drill: {label: 'Drills', section: 'Drills', blurb: 'One step, one technique.'},
  debug: {
    label: 'Debugging',
    section: 'Debugging courses',
    blurb: 'Each step’s starter works but hides flaws: find them, fix them, prove the fix.',
  },
  dllm: {
    label: 'Deep learning',
    section: 'Deep learning',
    blurb: 'Models and kernels from scratch, in PyTorch or CUDA.',
  },
};

export const kindOf = (problem: ProblemSummary): CourseKind =>
  problem.track === 'dllm'
    ? 'dllm'
    : debuggingCourses[problem.id] === true
    ? 'debug'
    : problem.steps.length === 1
    ? 'drill'
    : 'build';

export interface ListQuery {
  /** Which track the list shows; a view rather than a filter, so `reset` and "clear" leave it alone. */
  track: TrackFilter;
  /** Free text; every word must appear somewhere in the course. */
  q: string;
  difficulty: Difficulty | 'all';
  status: StatusFilter;
  /** Only company-tagged courses. */
  company: boolean;
  /** Only courses carrying this tag (`ai-systems`). */
  tag: ProblemTag | 'all';
  /** Only courses of this kind (`debug`: the debugging courses). */
  kind: KindFilter;
  sort: SortKey;
  /** Reverse the sort's natural direction. */
  desc: boolean;
}

export const DEFAULT_LIST_QUERY: ListQuery = {
  track: 'all',
  q: '',
  difficulty: 'all',
  status: 'all',
  company: false,
  tag: 'all',
  kind: 'all',
  sort: 'order',
  desc: false,
};

export const TRACK_LABEL: Record<Track, string> = {systems: 'Systems', dllm: 'DL/LM'};

/** What a short label stands for, shown when the pointer rests on it. */
export const TRACK_HINT: Partial<Record<Track, string>> = {dllm: 'Deep Learning / Language Models'};

/** Each track's colour: its tab icon wears `text`, its progress bar on the profile `bg`. */
export const TRACK_TINT: Record<Track, {text: string; bg: string}> = {
  systems: {text: 'text-warning-300', bg: 'bg-warning-300'},
  dllm: {text: 'text-concept-cuda', bg: 'bg-concept-cuda'},
};

export const TRACKS: readonly {key: TrackFilter; label: string; hint?: string}[] = [
  {key: 'all', label: 'All topics'},
  {key: 'systems', label: TRACK_LABEL.systems},
  {key: 'dllm', label: TRACK_LABEL.dllm, hint: TRACK_HINT.dllm},
];

export const inTrack = (problem: ProblemSummary, track: TrackFilter): boolean =>
  track === 'all' || (problem.track ?? 'systems') === track;

export const STATUS_LABEL: Record<StatusFilter, string> = {
  all: 'All',
  open: 'Not started',
  started: 'In progress',
  solved: 'Solved',
};

/** Sort keys with the direction that reads naturally: hardest, richest and furthest first; shortest and A first. */
export const SORTS: readonly {key: SortKey; label: string; blurb: string}[] = [
  {key: 'order', label: 'Catalogue', blurb: 'the order the courses are taught in'},
  {key: 'difficulty', label: 'Difficulty', blurb: 'easy → hard'},
  {key: 'points', label: 'Points', blurb: 'most points first'},
  {key: 'minutes', label: 'Estimate', blurb: 'shortest first'},
  {key: 'progress', label: 'Progress', blurb: 'furthest along first'},
  {key: 'title', label: 'Title', blurb: 'A → Z'},
];

/** Solved: every step done; started: any step worked on (`worked`), as the landing page's "continue" counts it. */
export function problemStatus(
  problem: ProblemSummary,
  attempts: Record<string, StepAttempt>,
): Exclude<StatusFilter, 'all'> {
  const score = problemScore(problem, attempts);
  if (score.done === score.total) return 'solved';
  const started = problem.steps.some(s => worked(attempts[stepKey(problem.id, s.id)] ?? OPEN_ATTEMPT));
  return started ? 'started' : 'open';
}

/** Words of the query, lower-cased; an empty query has none and matches everything. */
const tokens = (q: string): string[] =>
  q
    .toLowerCase()
    .split(/\s+/)
    .filter(t => t !== '');

/** Everything a search may hit: title, tagline, id, difficulty, kind, concepts, company, step titles. */
const haystack = (problem: ProblemSummary): string =>
  [
    problem.title,
    problem.tagline,
    problem.id,
    problem.difficulty,
    ...problem.concepts.map(c => CONCEPT_LABEL[c]),
    problem.company?.name ?? '',
    problem.tag === undefined ? '' : TAG_LABEL[problem.tag],
    KIND[kindOf(problem)].label,
    ...problem.steps.map(s => s.title),
  ]
    .join('\n')
    .toLowerCase();

export function matchesSearch(problem: ProblemSummary, q: string): boolean {
  const words = tokens(q);
  if (words.length === 0) return true;
  const text = haystack(problem);
  return words.every(w => text.includes(w));
}

const DIFFICULTY_RANK: Record<Difficulty, number> = Object.fromEntries(DIFFICULTIES.map((d, i) => [d, i])) as Record<
  Difficulty,
  number
>;

/** The problems `query` keeps, in the order it asks for; `problems` is the catalogue and decides ties. */
export function applyListQuery(
  problems: readonly ProblemSummary[],
  attempts: Record<string, StepAttempt>,
  query: ListQuery,
): ProblemSummary[] {
  const order = new Map(problems.map((p, i) => [p.id, i]));
  const kept = problems.filter(
    p =>
      inTrack(p, query.track) &&
      (query.difficulty === 'all' || p.difficulty === query.difficulty) &&
      (query.status === 'all' || problemStatus(p, attempts) === query.status) &&
      (!query.company || p.company !== undefined) &&
      (query.tag === 'all' || p.tag === query.tag) &&
      (query.kind === 'all' || kindOf(p) === query.kind) &&
      matchesSearch(p, query.q),
  );
  const byOrder = (a: ProblemSummary, b: ProblemSummary): number => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
  const natural = (a: ProblemSummary, b: ProblemSummary): number => {
    switch (query.sort) {
      case 'difficulty':
        return DIFFICULTY_RANK[a.difficulty] - DIFFICULTY_RANK[b.difficulty];
      case 'points':
        return STEP_POINTS[b.difficulty] * b.steps.length - STEP_POINTS[a.difficulty] * a.steps.length;
      case 'minutes':
        return a.minutes - b.minutes;
      case 'progress': {
        const sa = problemScore(a, attempts);
        const sb = problemScore(b, attempts);
        return sb.done / sb.total - sa.done / sa.total || sb.done - sa.done;
      }
      case 'title':
        return a.title.localeCompare(b.title);
      default:
        return 0;
    }
  };
  return kept.sort((a, b) => {
    const n = natural(a, b);
    if (n !== 0) return query.desc ? -n : n;
    return query.sort === 'order' && query.desc ? byOrder(b, a) : byOrder(a, b);
  });
}

export const isDefaultQuery = (query: ListQuery): boolean =>
  query.q === '' &&
  query.difficulty === 'all' &&
  query.status === 'all' &&
  !query.company &&
  query.tag === 'all' &&
  query.kind === 'all';

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** The query a URL carries; anything missing or malformed is the default. */
export function parseListQuery(params: Record<string, string | string[] | undefined>): ListQuery {
  const track = one(params.track);
  const difficulty = one(params.difficulty);
  const status = one(params.status);
  const sort = one(params.sort);
  const tag = one(params.tag);
  const kind = one(params.kind);
  return {
    // `ai` was a tab once; its courses are in the systems track now, so an old link lands there.
    track: track === 'systems' || track === 'ai' ? 'systems' : track === 'dllm' ? 'dllm' : 'all',
    q: one(params.q) ?? '',
    difficulty: (DIFFICULTIES as readonly string[]).includes(difficulty ?? '') ? (difficulty as Difficulty) : 'all',
    status: status !== undefined && status in STATUS_LABEL && status !== 'all' ? (status as StatusFilter) : 'all',
    company: one(params.company) === '1',
    tag: tag !== undefined && tag in TAG_LABEL ? (tag as ProblemTag) : 'all',
    kind: KIND_FILTERS.find(k => k === kind) ?? 'all',
    sort: SORTS.some(s => s.key === sort) ? (sort as SortKey) : 'order',
    desc: one(params.desc) === '1',
  };
}

/** Only what differs from the defaults, so the plain landing URL stays `/`. */
export function serializeListQuery(query: ListQuery): Record<string, string> {
  const params: Record<string, string> = {};
  if (query.track !== 'all') params.track = query.track;
  if (query.q.trim() !== '') params.q = query.q.trim();
  if (query.difficulty !== 'all') params.difficulty = query.difficulty;
  if (query.status !== 'all') params.status = query.status;
  if (query.company) params.company = '1';
  if (query.tag !== 'all') params.tag = query.tag;
  if (query.kind !== 'all') params.kind = query.kind;
  if (query.sort !== 'order') params.sort = query.sort;
  if (query.desc) params.desc = '1';
  return params;
}
