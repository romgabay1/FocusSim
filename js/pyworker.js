// One copy of the FocusSim Python engine, running in Pyodide inside a web worker.
// Used by the online version (pyengine.js); the page stays responsive while it works.
// Messages in:  { id, fn, args }   fn = info | analyze | voxels | check | part | finish
// Messages out: { id, ok, result } | { id, ok: false, error } | { id, progress }
// It is a module worker: this Pyodide version no longer runs in classic workers.
import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

let webapi = null;

const ready = (async () => {
  const t0 = performance.now();
  const py = await loadPyodide({ indexURL: PYODIDE, stdout: () => {}, stderr: () => {} });
  await py.loadPackage(["numpy", "scipy", "pydantic"], { messageCallback: () => {} });
  const man = await (await fetch("../py/manifest.json", { cache: "no-cache" })).json();
  const dir = "/home/pyodide/focussim";
  py.FS.mkdirTree(dir);
  await Promise.all(man.files.map(async (f) => {
    const r = await fetch(`../py/focussim/${f}?v=${man.version}`);
    if (!r.ok) throw new Error(`Could not load the engine file ${f} (${r.status}).`);
    py.FS.writeFile(`${dir}/${f}`, await r.text());
  }));
  py.runPython("import sys; sys.path.insert(0, '/home/pyodide')");
  webapi = py.pyimport("focussim.webapi");
  return { ms: Math.round(performance.now() - t0), version: man.version };
})();

// A Python error arrives with its whole traceback; the page wants its last line, and
// for a ValueError only the message (as the server sends it).
function tidy(err) {
  const text = String((err && err.message) || err);
  const lines = text.trim().split("\n").filter(Boolean);
  const last = lines[lines.length - 1] || text;
  return last.replace(/^(ValueError|RuntimeError): /, "").replace(/^pydantic_core\._pydantic_core\./, "");
}

self.onmessage = async (e) => {
  const { id, fn, args = [] } = e.data;
  try {
    const boot = await ready;
    let result;
    if (fn === "info") result = JSON.stringify({ ...JSON.parse(webapi.info()), ...boot });
    else if (fn === "part") result = webapi.part(...args, (f) => self.postMessage({ id, progress: f }));
    else if (["analyze", "voxels", "check", "finish"].includes(fn)) result = webapi[fn](...args);
    else throw new Error(`Unknown call ${fn}`);
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: tidy(err) });
  }
};
