/**
 * The Python runtime's Web Worker (an ES-module worker — Pyodide refuses classic ones): boots
 * Pyodide from the CDN (the core is ~10 MB, cached by the browser), the runtime's assets from
 * `/py`, and runs harness jobs off the main thread. One worker holds one runtime; a hung run is
 * handled by the main thread terminating the worker.
 */
import type {PyodideInterface} from 'pyodide';

import {createDbBridge, openPgliteFromCdn} from './db';
import {luaEval} from './lua';
import {
  type Assets,
  bootPython,
  loadServices,
  loadTorch,
  needsTorch,
  prefetchBoot,
  PYODIDE_INDEX_URL,
  runPython,
} from './python';
import type {WorkerIn, WorkerOut} from './types';

/** Pyodide comes from the CDN at run time: it locates its own .wasm/.data next to its module URL. */
const PYODIDE_MODULE_URL = `${PYODIDE_INDEX_URL}pyodide.mjs`;

interface WorkerScope {
  postMessage(message: WorkerOut): void;
  onmessage: ((event: MessageEvent<WorkerIn>) => void) | null;
}

const scope = self as unknown as WorkerScope;
const post = (message: WorkerOut): void => scope.postMessage(message);

let booting: Promise<PyodideInterface> | null = null;
/** PyTorch, once loaded or loading: by a PyTorch step's boot, or later for the first program that imports it. */
let torch: Promise<void> | null = null;
/**
 * FastAPI and protobuf, once loaded or loading: by any other boot, or after a PyTorch step's for the
 * first harness run.
 */
let services: Promise<void> | null = null;

/** The runtime's assets, from this site's `/py`. */
const assets: Assets = {
  read: async path => {
    const response = await fetch(`/py/${path}`);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  },
};

/** Boot the runtime: with PyTorch for a PyTorch step's program (`forTorch`), else with FastAPI and protobuf. */
const boot = async (forTorch: boolean): Promise<PyodideInterface> => {
  post({type: 'phase', phase: 'pyodide'});
  // The site's files download while Pyodide does.
  const files = prefetchBoot(assets, forTorch);
  // Runtime imports on purpose: the npm copies bundled by webpack would look for their wasm/data
  // files inside the bundle; the CDN copies resolve them relative to their own URL.
  const {loadPyodide} = (await import(/* webpackIgnore: true */ PYODIDE_MODULE_URL)) as typeof import('pyodide');
  const pyodide = await loadPyodide({indexURL: PYODIDE_INDEX_URL});
  await bootPython(
    pyodide,
    files,
    {luaEval, db: createDbBridge(openPgliteFromCdn)},
    phase => post({type: 'phase', phase}),
    forTorch,
  );
  if (forTorch) torch = Promise.resolve();
  else services = Promise.resolve();
  post({type: 'ready'});
  return pyodide;
};

/**
 * Load what the boot left out, once (a failure is retried by the next run that needs it), reporting
 * `phase` while it loads and ready after.
 */
const extend = (phase: 'packages' | 'torch', load: () => Promise<void>, reset: () => void): Promise<void> => {
  post({type: 'phase', phase});
  return load().then(
    () => post({type: 'ready'}),
    error => {
      reset();
      throw error;
    },
  );
};

/** PyTorch, for a program that imports it in a runtime booted without it (~36 MB the first time, then cached). */
const withTorch = (pyodide: PyodideInterface): Promise<void> =>
  (torch ??= extend(
    'torch',
    () => loadTorch(pyodide, assets),
    () => (torch = null),
  ));

/** FastAPI and protobuf, for a harness run in a runtime booted for a PyTorch step. */
const withServices = (pyodide: PyodideInterface): Promise<void> =>
  (services ??= extend(
    'packages',
    () => loadServices(pyodide),
    () => (services = null),
  ));

/** The booted runtime; a boot this starts loads PyTorch when `forTorch`. */
const ready = (forTorch: boolean): Promise<PyodideInterface> => {
  if (booting === null) {
    booting = boot(forTorch).catch(error => {
      booting = null;
      throw error;
    });
  }
  return booting;
};

scope.onmessage = async event => {
  const message = event.data;
  if (message.type === 'boot') {
    // For a PyTorch step, PyTorch loads now: with the boot, or into the runtime another step booted.
    const forTorch = message.torch === true;
    try {
      const pyodide = await ready(forTorch);
      if (forTorch) await withTorch(pyodide);
    } catch (error) {
      post({type: 'boot-failed', message: error instanceof Error ? error.message : String(error)});
    }
    return;
  }
  const {job} = message;
  const forTorch = job.program === true && needsTorch(job);
  let pyodide: PyodideInterface;
  try {
    pyodide = await ready(forTorch);
    if (forTorch) await withTorch(pyodide);
    else if (job.program !== true) await withServices(pyodide);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    post({
      type: 'result',
      id: message.id,
      result: {checks: [], stdout: '', stderr: '', error: `the runtime could not start: ${text}`, ms: 0},
    });
    return;
  }
  const {id} = message;
  post({type: 'started', id});
  post({
    type: 'result',
    id,
    result: await runPython(pyodide, job, line => post({type: 'output', id, ...line})),
  });
};
