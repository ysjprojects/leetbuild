import {type FC, memo} from 'react';

import type {CheckResult} from '@/lib/judge';
import type {StepAttempt} from '@/lib/scoring';
import {
  type Company,
  type Concept,
  type Difficulty,
  type Language,
  type Problem,
  type ProblemTag,
  CONCEPT_LABEL,
  LANGUAGE_LABEL,
  LANGUAGES,
  stepKey,
  TAG_LABEL,
} from '@/lib/types';
import {concept} from '@/styles/palette';

/**
 * Difficulty is a level, not a tag: a filled badge with 1–3 bars, unlike the outlined concept pills. The
 * fill is a 15 % tint with the hue's 200 text (≥ 6.4:1 in both themes), so a catalogue of mostly hard
 * courses reads as a list rather than a wall of red, and the title stays the loudest thing on a row.
 */
export const DIFFICULTY_CLASS: Record<Difficulty, string> = {
  easy: 'bg-success-400/15 text-success-200',
  medium: 'bg-warning-400/15 text-warning-200',
  hard: 'bg-danger-400/15 text-danger-200',
};

const DIFFICULTY_LEVEL: Record<Difficulty, number> = {easy: 1, medium: 2, hard: 3};

/** Chip text and border; the chip sits on the panel colour, since a hue tint over the grey page drops the 10 px text below 4.5:1 by day. */
export const CONCEPT_CLASS: Record<Concept, string> = {
  http: 'border-concept-http/50 text-concept-http',
  grpc: 'border-concept-grpc/50 text-concept-grpc',
  kafka: 'border-concept-kafka/50 text-concept-kafka',
  redis: 'border-concept-redis/50 text-concept-redis',
  pytorch: 'border-concept-pytorch/50 text-concept-pytorch',
  cuda: 'border-concept-cuda/50 text-concept-cuda',
};

/** Solid colour per concept for bars and dots (the diagram palette). */
export const CONCEPT_COLOR: Record<Concept, string> = concept;

export const DifficultyChip: FC<{difficulty: Difficulty}> = memo(({difficulty}) => {
  const level = DIFFICULTY_LEVEL[difficulty];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${DIFFICULTY_CLASS[difficulty]}`}>
      <svg aria-hidden fill="currentColor" height={8} viewBox="0 0 10 8" width={10}>
        <rect height={3} rx={0.5} width={2.5} x={0} y={5} />
        <rect height={5.5} opacity={level >= 2 ? 1 : 0.3} rx={0.5} width={2.5} x={3.75} y={2.5} />
        <rect height={8} opacity={level >= 3 ? 1 : 0.3} rx={0.5} width={2.5} x={7.5} y={0} />
      </svg>
      {difficulty}
    </span>
  );
});
DifficultyChip.displayName = 'DifficultyChip';

export const ConceptChip: FC<{concept: Concept}> = memo(({concept}) => (
  <span className={`font-code bg-ink-850 rounded-full border px-1.5 py-0.5 text-[10px] ${CONCEPT_CLASS[concept]}`}>
    {CONCEPT_LABEL[concept]}
  </span>
));
ConceptChip.displayName = 'ConceptChip';

/** The company's logo, in the colours its brand guidelines use (see `src/data/companies.ts`). */
export const CompanyMark: FC<{company: Company; size?: 'sm' | 'lg'}> = memo(({company, size = 'sm'}) => {
  const {path, fill, tile, cutout} = company.logo;
  const px = size === 'lg' ? 36 : 14;
  return (
    <svg aria-hidden className="shrink-0" height={px} viewBox="0 0 24 24" width={px}>
      {tile !== undefined ? <rect fill={tile} height={24} rx={5.5} width={24} /> : null}
      {cutout !== undefined ? <circle cx={12} cy={12} fill={cutout} r={11} /> : null}
      <path d={path} fill={fill} transform={tile !== undefined ? 'translate(4.5 4.5) scale(0.625)' : undefined} />
    </svg>
  );
});
CompanyMark.displayName = 'CompanyMark';

/** "Company tagged": the company's logo and name, outlined like the concept pills. */
export const CompanyChip: FC<{company: Company}> = memo(({company}) => (
  <span
    className="border-ink-500 text-ink-100 inline-flex items-center gap-1 rounded-full border py-0.5 pl-1 pr-1.5 text-[10px] font-semibold"
    title={`company tagged: derived from the ${company.publication}`}>
    <CompanyMark company={company} />
    {company.name}
  </span>
));
CompanyChip.displayName = 'CompanyChip';

/** A course's tag beside its difficulty (`AI Systems`), in the tint its filter chip wears. */
export const TagChip: FC<{tag: ProblemTag}> = memo(({tag}) => (
  <span
    className="border-iris-400/40 bg-iris-400/10 text-iris-300 shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
    title="a system with a model at its core">
    {TAG_LABEL[tag]}
  </span>
));
TagChip.displayName = 'TagChip';

/**
 * Where the runtime decided a check and the static matcher read the code differently: advisory, the
 * run decides. Nothing when they agree, or when the check was judged statically.
 */
export const ShapeNote: FC<{result: CheckResult}> = memo(({result}) =>
  result.shape === undefined || result.shape === result.passed ? null : (
    <span
      className={`ml-auto shrink-0 rounded-full border px-1.5 text-[10px] ${
        result.passed ? 'border-ink-600 text-ink-400' : 'border-warning-400/50 text-warning-300'
      }`}
      title={
        result.passed
          ? 'Your code passes this check but is shaped differently from the reference solution — that is fine; the runtime result decides.'
          : 'Your code is shaped like the reference solution but does not pass when run: the logic, not the spelling, is off.'
      }>
      {result.passed ? 'unlike the reference' : 'looks right, fails'}
    </span>
  ),
);
ShapeNote.displayName = 'ShapeNote';

export const ghostButtonClass =
  'rounded-lg px-3 py-1.5 text-[12px] font-semibold text-ink-200 transition hover:bg-ink-800 hover:text-ink-50 disabled:cursor-not-allowed disabled:opacity-30';

export const primaryButtonClass =
  'rounded-lg bg-iris-400 px-3 py-1.5 text-[12px] font-semibold text-ink-950 transition hover:bg-iris-300 disabled:cursor-not-allowed disabled:opacity-30';

const languageOption = (language: Language): {value: Language; label: string} => ({
  value: language,
  label: LANGUAGE_LABEL[language],
});

/** The course languages as `Select` options, shared by every language picker. */
export const LANGUAGE_OPTIONS = LANGUAGES.map(languageOption);

export const linkClass = 'text-iris-300 underline decoration-iris-400/50 hover:text-iris-200';

export type PaneTab = 'problem' | 'step';

/** A step is playable once the previous one is accepted or revealed. */
export function unlocked(problem: Problem, index: number, attempts: Record<string, StepAttempt>): boolean {
  if (index === 0) return true;
  const previous = attempts[stepKey(problem.id, problem.steps[index - 1].id)];
  return previous !== undefined && previous.status !== 'open';
}
