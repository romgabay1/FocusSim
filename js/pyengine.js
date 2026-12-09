// The online version's engine: the same Python package as the server, run in the
// browser by Pyodide in web workers.
// * One "live" worker answers the Focus analysis and the voxel window.
// * Heavy jobs (coverage, sweeps, comparisons, mic contribution) are cut into pieces
//   and spread over a few extra workers, started the first time a job runs and
//   stopped again after two idle minutes (each holds ~350 MB).
// Cancelling a job stops its workers (Python cannot be interrupted mid-piece);
// fresh ones start for the next job.

const WORKER_URL = new URL("./pyworker.js", import.meta.url);
const CORES = navigator.hardwareConcurrency || 4;
const RAM = navigator.deviceMemory;   // GB, rounded; only Chrome / Edge say
const BY_RAM = RAM ? (RAM >= 16 ? 4 : RAM >= 8 ? 3 : RAM >= 4 ? 2 : 1) : 3;
export const JOB_WORKERS = Math.max(1, Math.min(4, CORES - 2, BY_RAM));
const IDLE_MS = 120000;

const abortError = () => new DOMException("Aborted", "AbortError");
const cancelled = () => new Error("Cancelled.");

class PyWorker {
  constructor() {
    this.w = new Worker(WORKER_URL, { type: "module" });
    this.pending = new Map();
    this.seq = 0;
    this.dead = false;
    this.w.onmessage = (e) => {
      const m = e.data, c = this.pending.get(m.id);
      if (!c) return;
      if (m.progress !== undefined) { c.onProgress && c.onProgress(m.progress); return; }
      this.pending.delete(m.id);
      m.ok ? c.resolve(m.result) : c.reject(new Error(m.error));
    };
    this.w.onerror = (e) => {
      e.preventDefault();
      this.kill(new Error("The in-browser engine stopped" + (e.message ? `: ${e.message}` : ".") + " Reload the page to start it again."));
    };
    this.ready = this.call("info").then(JSON.parse);
  }
  get busy() { return this.pending.size > 0; }
  call(fn, args = [], onProgress) {
    if (this.dead) return Promise.reject(cancelled());
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject, onProgress });
      this.w.postMessage({ id, fn, args });
    });
  }
  kill(err = cancelled()) {
    if (this.dead) return;
    this.dead = true;
    this.w.terminate();
    for (const c of this.pending.values()) c.reject(err);
    this.pending.clear();
  }
}

// ------------------------------------------------------------------ live calls
let live = null, liveInfo = null, bootError = null;
const queue = [];   // live calls waiting for a free worker
let jobWorkers = [], jobsRunning = 0, idleTimer = null;

export function start() {
  if (live && live.dead && liveInfo) { live = null; liveInfo = null; }   // it stopped after starting: start a new one
  if (!live) {
    bootError = null;
    const w = (live = new PyWorker());
    w.ready.then((i) => { if (live === w) { liveInfo = i; pump(); } }, (err) => {
      if (live !== w) return;
      bootError = new Error(`Could not start the engine in this browser: ${err.message}`);
      while (queue.length) queue.shift().fail(bootError);
    });
  }
  return live.ready;
}
export const isReady = () => !!liveInfo;
export const info = async () => ({ ...(await start()), workers: 1 + JOB_WORKERS });

function pump() {
  if (live && live.dead && liveInfo) start();   // it stopped (out of memory?): start a fresh one
  while (queue.length && live && !live.dead && liveInfo && !live.busy) queue.shift().run(live);
}

function liveCall(fn, req, signal) {
  if (bootError) { live = null; bootError = null; }   // try again (say, after a network hiccup)
  start();
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const t = {
      run: (w) => w.call(fn, [JSON.stringify(req)]).then((s) => resolve(JSON.parse(s)), reject).finally(pump),
      fail: reject,
    };
    if (signal) signal.addEventListener("abort", () => {
      const k = queue.indexOf(t);
      if (k >= 0) { queue.splice(k, 1); reject(abortError()); }   // not started yet: drop it
    }, { once: true });
    queue.push(t);
    pump();
  });
}

export const analyze = (req, signal) => liveCall("analyze", req, signal);
export const voxels = (req, signal) => liveCall("voxels", req, signal);

// ------------------------------------------------------------------ jobs
async function ensureJobWorkers() {
  jobWorkers = jobWorkers.filter((w) => !w.dead);
  while (jobWorkers.length < JOB_WORKERS) jobWorkers.push(new PyWorker());
  await Promise.all(jobWorkers.map((w) => w.ready));
  return jobWorkers.slice();
}

function stopJobWorkers() {
  for (const w of jobWorkers) w.kill();
  jobWorkers = [];
}

// Same shape as the server version: { promise, cancel }; onProgress gets
// { progress, message, seconds } like a polled server job.
export function runJob(kind, req, onProgress) {
  const t0 = performance.now();
  let stopped = false, head = "";
  const report = (progress, message) => onProgress && onProgress({
    status: "running", progress, message: message ?? head, seconds: (performance.now() - t0) / 1000,
  });
  const promise = (async () => {
    jobsRunning++;
    clearTimeout(idleTimer);
    try {
      const warm = jobWorkers.filter((w) => !w.dead).length === JOB_WORKERS;
      report(0.01, warm ? "starting…" : `starting ${JOB_WORKERS} engine${JOB_WORKERS > 1 ? "s" : ""} in this browser…`);
      const ws = await ensureJobWorkers();
      if (stopped) throw cancelled();
      const text = JSON.stringify(req);
      const plan = JSON.parse(await ws[0].call("check", [kind, text]));
      // coverage: a few pieces per worker so they finish together; others: one per scene / mic
      const n = kind === "coverage" ? Math.max(1, Math.min(plan.units, 3 * ws.length)) : plan.units;
      const frac = new Array(n).fill(0), out = new Array(n);
      let next = 0, done = 0;
      const tell = () => {
        const p = frac.reduce((a, b) => a + b, 0) / n;
        head = `${plan.message} · ${ws.length} engine${ws.length > 1 ? "s" : ""}`;
        report(0.02 + 0.96 * p, `${head} · ${done}/${n}`);
      };
      tell();
      await Promise.all(ws.map(async (w) => {
        while (!stopped && next < n) {
          const i = next++;
          out[i] = await w.call("part", [kind, text, i, n], (f) => { frac[i] = f; tell(); });
          frac[i] = 1; done++; tell();
        }
      }));
      if (stopped) throw cancelled();
      report(0.99, `${head} · putting it together`);
      return JSON.parse(await ws[0].call("finish", [kind, text, out]));
    } finally {
      jobsRunning--;
      if (!jobsRunning) idleTimer = setTimeout(() => { if (!jobsRunning) stopJobWorkers(); }, IDLE_MS);
    }
  })();
  return { promise, cancel: () => { stopped = true; stopJobWorkers(); } };
}

// ------------------------------------------------------------------ scenarios
// Presets are files of the site; "Save as…" keeps scenarios in this browser.
const USER_KEY = "focussim.userScenarios";
const readUser = () => { try { return JSON.parse(localStorage.getItem(USER_KEY)) || {}; } catch { return {}; } };

async function getJSON(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} (${url})`);
  return r.json();
}

export async function scenarios() {
  const presets = await getJSON("scenarios/presets/index.json");
  const user = Object.entries(readUser()).map(([file, d]) => ({ kind: "user", file, name: d.name || file, notes: d.notes || "" }));
  return presets.concat(user.sort((a, b) => a.name.localeCompare(b.name)));
}

export async function scenario(kind, file) {
  if (kind === "preset") return getJSON(`scenarios/presets/${encodeURIComponent(file)}.json`);
  const d = readUser()[file];
  if (!d) throw new Error("No such scenario.");
  return d;
}

export async function saveScenario(name, body) {
  const file = String(name).replace(/[^A-Za-z0-9_.\- ]+/g, "_").trim().slice(0, 80);
  if (!file) throw new Error("Give the scenario a name.");
  const all = readUser();
  all[file] = body;
  localStorage.setItem(USER_KEY, JSON.stringify(all));
  return { saved: file, note: `Saved “${file}” in this browser. To share it, use ⋯ › Export JSON.` };
}
