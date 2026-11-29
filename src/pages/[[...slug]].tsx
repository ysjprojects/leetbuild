import type {GetStaticPaths, GetStaticProps} from 'next';
import dynamic from 'next/dynamic';
import Head from 'next/head';
import {type FC, memo, useEffect, useMemo, useState} from 'react';

import {loadCoursePanes} from '@/components/loadCoursePanes';
import {AppLoading, CONTENT_ID, LandingIntro, ListSkeleton, LoadingRoute, SkipLink} from '@/components/LoadingScreen';
import {problems} from '@/data/problems';
import {loadProblem} from '@/data/problems/load';
import {type LandingSlots, type LandingStart, LandingFrame} from '@/lib/landing';
import {profile} from '@/lib/scoring';
import {ALL_LANGUAGES, stepBySlug, stepPath, stepSlug} from '@/lib/types';

/**
 * One page for every address — `/` (the problem list), `/<problem>` (a course, reopened on the
 * step last visited) and `/<problem>/<n>-<step>` (step n, numbered like its source file) — so
 * moving between them is ordinary browser navigation with a history entry each, while the
 * playground stays mounted and keeps its state. A course's learning guide, `/<problem>/learn`, is
 * a page of its own (`[course]/learn.tsx`). Every path is pre-rendered from the course data;
 * anything else is a 404.
 */

const TITLE = 'LeetBuild — practice system design by building it';
const DESCRIPTION =
  'LeetBuild: practice system design by building it, not just algorithms. Implement a URL shortener, a match engine, a news feed, an LLM gateway, a RAG service and more in Python, TypeScript, Go or C++ — HTTPS servers, gRPC, Kafka and Redis — with hints, revealable answers, diagrams and LeetCode-style scoring. A hundred courses start every step from working code with a flaw you debug, fix and optimize. A timed mock interview mode is one switch away.';
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL;

interface Props {
  problemId: string | null;
  stepId: string | null;
  /** Site-relative canonical address of this page. */
  path: string;
  title: string;
  description: string;
  /** The landing hero's figures, counted at build time so the pre-rendered page has them; empty on a course. */
  stats: string[];
}

/** `dynamic()` wants a plain render function; `AppLoading` reads the route from `LoadingRoute` below. */
const loading = (): JSX.Element => <AppLoading />;

// CodeMirror and IndexedDB are browser-only; the playground never renders on the server.
// eslint-disable-next-line react-memo/require-memo
const LeetBuildPlayground = dynamic(() => import('@/components/LeetBuildPlayground'), {loading, ssr: false});

const Page: FC<Props> = memo(({problemId, stepId, path, title, description, stats}) => {
  // A course's own chunk and the course view's components download beside the playground's, not
  // after it; the playground reports a failure.
  useEffect(() => {
    if (problemId === null) return;
    loadProblem(problemId).catch(() => undefined);
    loadCoursePanes().catch(() => undefined);
  }, [problemId]);
  // The landing page's hero and the <main> around the list live here, outside the dynamic import, so
  // the pre-rendered hero survives hydration and the playground's arrival (src/lib/landing.ts).
  const [list, setList] = useState<HTMLElement | null>(null);
  const [start, setStart] = useState<LandingStart | undefined>(undefined);
  const landing = useMemo<LandingSlots>(() => ({list, setStart}), [list]);
  const url = SITE_URL === undefined ? undefined : `${SITE_URL}${path}`;
  return (
    <>
      <Head>
        <title>{title}</title>
        <meta content={description} name="description" />
        {url !== undefined ? <link href={url} key="canonical" rel="canonical" /> : null}
        <meta content={title} property="og:title" />
        <meta content={description} property="og:description" />
        {url !== undefined ? <meta content={url} property="og:url" /> : null}
        <meta content={title} name="twitter:title" />
        <meta content={description} name="twitter:description" />
        <meta content="width=device-width, initial-scale=1" name="viewport" />
      </Head>
      {/* One frame for every route, so the playground keeps its place in the tree (and its state) between them. */}
      <div className="leetbuild-playground bg-ink-900 text-ink-100 flex h-dvh flex-col overflow-hidden">
        <SkipLink />
        <LoadingRoute.Provider value={problemId}>
          <LandingFrame.Provider value={landing}>
            <LeetBuildPlayground problemId={problemId} stepId={stepId} />
          </LandingFrame.Provider>
        </LoadingRoute.Provider>
        {problemId === null ? (
          <main className="min-h-0 flex-1 overflow-y-auto outline-none" id={CONTENT_ID} tabIndex={-1}>
            <LandingIntro start={start} stats={stats} />
            <div ref={setList}>
              <ListSkeleton />
            </div>
          </main>
        ) : null}
      </div>
    </>
  );
});
Page.displayName = 'Page';

export default Page;

export const getStaticPaths: GetStaticPaths = () => ({
  paths: [
    {params: {slug: []}},
    ...problems.flatMap(problem => [
      {params: {slug: [problem.id]}},
      ...problem.steps.map(step => ({params: {slug: [problem.id, stepSlug(problem, step)]}})),
    ]),
  ],
  fallback: false,
});

export const getStaticProps: GetStaticProps<Props, {slug?: string[]}> = ({params}) => {
  const [problemId = null, slug = null] = params?.slug ?? [];
  if (problemId === null) {
    return {
      props: {
        problemId: null,
        stepId: null,
        path: '',
        title: TITLE,
        description: DESCRIPTION,
        // Counted here, where the build runs, so the pre-rendered hero has them and no client bundle
        // carries the scoring for them.
        stats: [
          `${problems.length} courses`,
          `${problems.reduce((n, p) => n + p.steps.length, 0)} steps`,
          `${ALL_LANGUAGES.length} languages`,
          `${profile(problems, {}, 0, 0).max} points`,
        ],
      },
    };
  }
  const problem = problems.find(p => p.id === problemId);
  if (problem === undefined) return {notFound: true};
  const step = slug === null ? null : stepBySlug(problem, slug) ?? null;
  if (slug !== null && step === null) return {notFound: true};
  return {
    props: {
      problemId,
      stepId: step === null ? null : step.id,
      path: step === null ? `/${problem.id}` : stepPath(problem, step),
      // Course first: a tab shows ~25 characters, and the course is what tells tabs apart.
      title:
        step === null
          ? `${problem.title} — LeetBuild`
          : `${problem.title} · ${problem.steps.indexOf(step) + 1}. ${step.title} — LeetBuild`,
      description: problem.tagline,
      stats: [],
    },
  };
};
