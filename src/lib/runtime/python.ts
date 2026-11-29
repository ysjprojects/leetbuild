/**
 * The Python runtime, shared by the browser worker and `yarn verify` (Node): boot a Pyodide
 * instance into a LeetBuild runtime (packages, vendored wheels, the `leetbuild` package and its
 * `confluent_kafka`/`grpc`/`uvicorn` shims, the host bridges for Lua and Postgres) and run a
 * step's harness against a filesystem of learner files.
 *
 * Environment-specific pieces are injected: how to read assets under `public/py`, and the
 * Lua/Postgres host bridges (fengari and PGlite, from npm in Node and from the CDN in the worker).
 */
import type {PyodideInterface} from 'pyodide';

import type {DbBridge} from './db';
import type {OutputLine, RunJob, RunResult, RuntimeCheckResult} from './types';

export const PYODIDE_VERSION = '314.0.7';
export const PYODIDE_INDEX_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
/**
 * Pyodide-built packages every boot loads from the CDN (their dependencies come along): the runtime's own
 * modules import httpx, starlette (with anyio) and fakeredis (with sortedcontainers), a program run included.
 */
export const PYODIDE_PACKAGES = ['httpx', 'starlette', 'anyio', 'sortedcontainers', 'micropip'];
/**
 * What a course's harness and code import besides: FastAPI (with pydantic) and protobuf. A PyTorch step's
 * program never does, so a boot for one leaves them until the first harness run (`loadServices`).
 */
export const SERVICE_PACKAGES = ['fastapi', 'protobuf'];
/** Pure-Python wheels vendored under `public/py/wheels` (not built into Pyodide). */
export const WHEELS = ['redis-8.1.0-py3-none-any.whl', 'fakeredis-2.39.0-py3-none-any.whl'];
/**
 * PyTorch for the deep-learning problems' programs: an unofficial CPU build for this Pyodide's ABI
 * (`pyemscripten_2026_0`, CPython 3.14.2; https://github.com/mmtftr/pyodide-pytorch), served from
 * `public/py/torch/` (scripts/fetch-torch.ts), with the Pyodide packages it imports.
 */
export const TORCH_WHEEL = 'torch-2.13.0+pyodide314.0.2.r7-cp314-cp314-pyemscripten_2026_0_wasm32.whl';
export const TORCH_PACKAGES = ['numpy', 'typing-extensions', 'sympy', 'jinja2', 'fsspec'];
/**
 * Torch's requirements loaded from their wheel's URL, which skips the dependencies Pyodide's lock gives
 * them: networkx's are matplotlib, pillow, fonttools, setuptools and more (~10 MB), which neither
 * `import torch` nor any course's program imports (torch reaches matplotlib only to draw debugging
 * plots, setuptools only to build C++ extensions).
 */
const TORCH_PACKAGES_WITHOUT_DEPS = ['networkx'];
/** The runtime's own modules under `public/py/runtime`, copied into Pyodide's filesystem at boot. */
export const RUNTIME_FILES = [
  'leetbuild/__init__.py',
  'leetbuild/clock.py',
  'leetbuild/loop.py',
  'leetbuild/metrics.py',
  'leetbuild/kafka.py',
  'leetbuild/grpcsim.py',
  'leetbuild/db.py',
  'leetbuild/lua.py',
  'leetbuild/harness.py',
  'leetbuild/program.py',
  'confluent_kafka/__init__.py',
  'grpc/__init__.py',
  'grpc/_utilities.py',
  'grpc/aio/__init__.py',
  'uvicorn/__init__.py',
];

const RUNTIME_DIR = '/leetbuild-runtime';
const WHEEL_DIR = '/wheels';
const WORK_DIR = '/work';
const SUPPORT_DIR = '/support';

export type BootPhase = 'pyodide' | 'packages' | 'torch' | 'runtime';

export interface Assets {
  /** Read a file under `public/py/` (e.g. `wheels/redis-….whl`, `runtime/leetbuild/kafka.py`). */
  read(path: string): Promise<Uint8Array>;
}

export interface HostBridges {
  luaEval(script: string, keysJson: string, argvJson: string, redisCall: (argsJson: string) => string): string;
  db: DbBridge;
}

const mkdirTree = (pyodide: PyodideInterface, path: string): void => {
  let current = '';
  for (const part of path.split('/').filter(Boolean)) {
    current += `/${part}`;
    if (!pyodide.FS.analyzePath(current).exists) pyodide.FS.mkdir(current);
  }
};

const rmTree = (pyodide: PyodideInterface, path: string): void => {
  const fs = pyodide.FS;
  if (!fs.analyzePath(path).exists) return;
  for (const name of fs.readdir(path)) {
    if (name === '.' || name === '..') continue;
    const child = `${path}/${name}`;
    if (fs.isDir(fs.stat(child).mode)) rmTree(pyodide, child);
    else fs.unlink(child);
  }
  fs.rmdir(path);
};

const writeTree = (pyodide: PyodideInterface, root: string, files: Record<string, string>): void => {
  rmTree(pyodide, root);
  mkdirTree(pyodide, root);
  const dirs = new Set<string>();
  for (const [name, text] of Object.entries(files)) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    mkdirTree(pyodide, `${root}/${parts.slice(0, -1).join('/')}`);
    pyodide.FS.writeFile(`${root}/${name}`, text);
  }
  // Every directory is a package: `from payments.db import db` works without an explicit __init__.py.
  for (const dir of dirs) {
    const init = `${root}/${dir}/__init__.py`;
    if (!pyodide.FS.analyzePath(init).exists) pyodide.FS.writeFile(init, '');
  }
};

/** Pyodide's package loading, without its "Loading numpy…" lines. */
const QUIET = {messageCallback: () => undefined};

/** The files a boot reads, by path under `public/py/`. */
const wheelPaths = WHEELS.map(wheel => `wheels/${wheel}`);
const runtimePaths = RUNTIME_FILES.map(file => `runtime/${file}`);
const TORCH_PATH = `torch/${TORCH_WHEEL}`;

/** PyTorch's Pyodide packages, as `loadPackage` takes them. */
const torchPackages = (pyodide: PyodideInterface): string[] => [
  ...TORCH_PACKAGES,
  ...TORCH_PACKAGES_WITHOUT_DEPS.map(name => `${PYODIDE_INDEX_URL}${pyodide.lockfile.packages[name].file_name}`),
];

const writeWheel = (pyodide: PyodideInterface, path: string, data: Uint8Array): void => {
  mkdirTree(pyodide, WHEEL_DIR);
  pyodide.FS.writeFile(`${WHEEL_DIR}/${path.split('/').pop()}`, data);
};

const installWheels = (paths: string[]): string => {
  const urls = paths.map(path => `"emfs:${WHEEL_DIR}/${path.split('/').pop()}"`);
  return `await micropip.install([${urls.join(', ')}], deps=False)`;
};

/**
 * `assets` with every file `bootPython(…, torch)` reads requested now, all at once, so the boot waits for
 * the slowest instead of one round trip after another: call it before Pyodide loads. Each file is handed
 * out once, so the PyTorch wheel (27 MB) is not held after the boot writes it.
 */
export function prefetchBoot(assets: Assets, torch: boolean): Assets {
  const reads = new Map<string, Promise<Uint8Array>>();
  for (const path of [...wheelPaths, ...runtimePaths, ...(torch ? [TORCH_PATH] : [])]) {
    const read = assets.read(path);
    // The boot awaits it once Pyodide is up and reports a failure then; until then it is not an unhandled rejection.
    void read.catch(() => undefined);
    reads.set(path, read);
  }
  return {
    read: path => {
      const read = reads.get(path) ?? assets.read(path);
      reads.delete(path);
      return read;
    },
  };
}

/**
 * Turn a fresh Pyodide instance into the LeetBuild runtime: for a PyTorch step's program with PyTorch
 * imported and FastAPI and protobuf left for `loadServices` (`torch`), else with those and without
 * PyTorch. The CDN's packages and the site's files download side by side. Idempotent per instance.
 */
export async function bootPython(
  pyodide: PyodideInterface,
  assets: Assets,
  host: HostBridges,
  onPhase?: (phase: BootPhase) => void,
  torch = false,
): Promise<void> {
  onPhase?.(torch ? 'torch' : 'packages');
  const [, wheelData, runtimeData] = await Promise.all([
    pyodide.loadPackage([...PYODIDE_PACKAGES, ...(torch ? torchPackages(pyodide) : SERVICE_PACKAGES)], QUIET),
    Promise.all(wheelPaths.map(path => assets.read(path))),
    Promise.all(runtimePaths.map(path => assets.read(path))),
  ]);
  onPhase?.('runtime');
  wheelPaths.forEach((path, i) => writeWheel(pyodide, path, wheelData[i]));
  RUNTIME_FILES.forEach((file, i) => {
    mkdirTree(pyodide, `${RUNTIME_DIR}/${file.split('/').slice(0, -1).join('/')}`);
    pyodide.FS.writeFile(`${RUNTIME_DIR}/${file}`, runtimeData[i]);
  });
  pyodide.registerJsModule('leetbuild_host', {
    lua_eval: host.luaEval,
    db_query: (sql: string, paramsJson: string) => host.db.query(sql, paramsJson),
    db_exec: (sql: string) => host.db.exec(sql),
  });
  await pyodide.runPythonAsync(`
import micropip, sys
${installWheels(wheelPaths)}
sys.path.insert(0, ${JSON.stringify(RUNTIME_DIR)})
import leetbuild
leetbuild.boot()
`);
  // The runtime boots while the PyTorch wheel, the largest download by far, is still arriving.
  if (torch) {
    onPhase?.('torch');
    await loadTorch(pyodide, assets);
  }
}

/** Load PyTorch into a runtime booted without it: once per instance, before the first program that imports it. */
export async function loadTorch(pyodide: PyodideInterface, assets: Assets): Promise<void> {
  // The wheel downloads alongside the packages it needs, not after them (a PyTorch boot has loaded those).
  const [, wheel] = await Promise.all([pyodide.loadPackage(torchPackages(pyodide), QUIET), assets.read(TORCH_PATH)]);
  writeWheel(pyodide, TORCH_PATH, wheel);
  await pyodide.runPythonAsync(`
import micropip
${installWheels([TORCH_PATH])}
import torch
`);
}

/**
 * Load FastAPI and protobuf into a runtime booted for a PyTorch step: once per instance, before its
 * first harness run. `leetbuild.boot()` has already made starlette run sync code inline, and FastAPI
 * takes starlette's helpers as it imports them, so its endpoints run inline as after a full boot.
 */
export async function loadServices(pyodide: PyodideInterface): Promise<void> {
  await pyodide.loadPackage(SERVICE_PACKAGES, QUIET);
}

/** Whether a job's files import PyTorch (a deep-learning step's program): `loadTorch` must run first. */
export const needsTorch = (job: RunJob): boolean =>
  Object.values(job.files).some(src => /^\s*(?:import|from)\s+torch\b/m.test(src));

/**
 * Run one step's harness against the learner's files, or the step's file as a program
 * (`job.program`). Lines go to `onOutput` as they are printed. The runtime must be booted (and
 * PyTorch loaded when the program needs it).
 */
export async function runPython(
  pyodide: PyodideInterface,
  job: RunJob,
  onOutput?: (line: OutputLine) => void,
): Promise<RunResult> {
  const started = Date.now();
  const stdout: string[] = [];
  const stderr: string[] = [];
  pyodide.setStdout({
    batched: text => {
      stdout.push(text);
      onOutput?.({stream: 'stdout', text});
    },
  });
  pyodide.setStderr({
    batched: text => {
      stderr.push(text);
      onOutput?.({stream: 'stderr', text});
    },
  });
  try {
    writeTree(pyodide, WORK_DIR, job.files);
    writeTree(pyodide, SUPPORT_DIR, job.support);
    if (job.program === true) {
      const runProgram = pyodide.runPython('from leetbuild.program import run_program\nrun_program') as (
        entry: string,
      ) => number;
      const exit = runProgram(job.entry ?? '');
      return {checks: [], stdout: stdout.join('\n'), stderr: stderr.join('\n'), exit, ms: Date.now() - started};
    }
    const runChecks = pyodide.runPython('from leetbuild.harness import run_checks\nrun_checks') as (
      harness: string,
      ids: unknown,
      files: unknown,
    ) => Promise<{toJs(options: {dict_converter: typeof Object.fromEntries}): RuntimeCheckResult[]; destroy(): void}>;
    const ids = pyodide.toPy(job.checks);
    const files = pyodide.toPy(job.files);
    try {
      const proxy = await runChecks(job.harness, ids, files);
      const checks = proxy.toJs({dict_converter: Object.fromEntries});
      proxy.destroy();
      return {checks, stdout: stdout.join('\n'), stderr: stderr.join('\n'), ms: Date.now() - started};
    } finally {
      ids.destroy();
      files.destroy();
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {checks: [], stdout: stdout.join('\n'), stderr: stderr.join('\n'), error: message, ms: Date.now() - started};
  } finally {
    pyodide.setStdout();
    pyodide.setStderr();
  }
}
