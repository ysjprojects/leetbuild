import {createContext} from 'react';

import {profile} from './scoring';
import {type ProblemSummary, ALL_LANGUAGES} from './types';

/**
 * The landing page's frame. Its page renders the hero and the `<main>` around the list itself, outside
 * the playground's dynamic import: a hero rendered inside it would be thrown away and painted again
 * when the playground arrives, so the pre-rendered one would never be the one that stays. The
 * problem list, which needs the playground's progress, portals itself under the hero and tells it
 * where its primary button goes.
 */

/** Where the hero's primary button goes once progress is known: a first course, or the course in progress. */
export interface LandingStart {
  href: string;
  label: string;
  title: string;
}

export interface LandingSlots {
  /** The element under the hero the problem list renders into; `null` off the landing route. */
  list: HTMLElement | null;
  setStart: (start: LandingStart | undefined) => void;
}

export const LandingFrame = createContext<LandingSlots>({list: null, setStart: () => undefined});

/** The hero's figures, counted when the page is built so the pre-rendered hero already shows them. */
export const landingStats = (problems: readonly ProblemSummary[]): string[] => [
  `${problems.length} courses`,
  `${problems.reduce((n, p) => n + p.steps.length, 0)} steps`,
  `${ALL_LANGUAGES.length} languages`,
  `${profile(problems, {}, 0, 0).max} points`,
];
