import type * as Panes from './mockPanes';

export type MockPanes = typeof Panes;

let loaded: MockPanes | null = null;
let pending: Promise<MockPanes> | null = null;

/** The mock's scenario-page components, once they have been fetched. */
export const loadedMockPanes = (): MockPanes | null => loaded;

/**
 * Fetch the mock's scenario-page components, once: concurrent callers share the request, and a
 * failed fetch (offline, or a deploy replaced the chunk) is tried again next call.
 */
export function loadMockPanes(): Promise<MockPanes> {
  if (loaded !== null) return Promise.resolve(loaded);
  pending ??= import('./mockPanes').then(
    panes => {
      loaded = panes;
      pending = null;
      return panes;
    },
    (error: unknown) => {
      pending = null;
      throw error;
    },
  );
  return pending;
}
