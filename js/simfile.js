// Saving a simulation and opening it again, two ways:
// * in this website (My simulations, kept by this browser on this computer: library.js);
// * as a file on this computer, to send to a partner or keep as a backup.
// Both hold the same thing: the setup (the scenario) and the results that were run
// with it (coverage map, sweep, mic contribution, comparison), so whoever opens it
// sees the same thing without running anything. Older setup-only files and presets
// open too.
import { store } from "./state.js";
import { getResults, setResults } from "./tabs.js";
import { download } from "./sheet.js";
import * as library from "./library.js";

const FORMAT = "focussim-simulation";
const VERSION = 1;
const CLEAN_KEY = "focussim.clean.v1";   // fingerprint of the state at the last Save / Open
const RESULT_NAMES = { coverage: "coverage map", sweep: "sweep", contribution: "mic contribution", compare: "comparison" };

export function fileName(name) {
  const safe = String(name || "").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "simulation";
  return `${safe} (${new Date().toISOString().slice(0, 10)}).focussim.json`;
}

export const describe = (results) => Object.keys(results || {}).filter((k) => RESULT_NAMES[k]).map((k) => RESULT_NAMES[k]);
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");
export { when as savedWhen };

function buildSim() {
  return { format: FORMAT, version: VERSION, saved_at: new Date().toISOString(), name: store.state.name, scenario: store.state, results: getResults() };
}

// A saved simulation object, or a bare scenario (old export / preset) -> what to open.
function readSim(d) {
  if (d && d.format === FORMAT) {
    if (!d.scenario || !d.scenario.room) throw new Error("This FocusSim file has no setup in it.");
    return { scenario: d.scenario, results: d.results || {}, savedAt: d.saved_at || null, newer: (d.version || 1) > VERSION };
  }
  if (d && d.room) return { scenario: d, results: {}, savedAt: null, newer: false };
  throw new Error("This is not a FocusSim file.");
}

export function parseFile(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error("This is not a FocusSim file (it is not JSON)."); }
  return readSim(d);
}

function apply(p) {
  store.load(p.scenario, "load");
  setResults(p.results);
  markClean();
  const what = describe(p.results);
  return `Opened “${store.state.name}”${p.savedAt ? ` (saved ${when(p.savedAt)})` : ""}${what.length ? ` with its ${what.join(", ")}` : ""}.` +
    (p.newer ? " It was saved by a newer FocusSim: some parts may be missing." : "");
}

// ---------------------------------------------------------------- in the website
export async function saveToBrowser() {
  const sim = JSON.parse(JSON.stringify(buildSim()));   // a snapshot, not live objects
  const results = describe(sim.results);
  const replaced = await library.put(sim, { mics: sim.scenario.mics.filter((m) => m.on).length, results });
  markClean();
  return { name: sim.name, results, replaced };
}

export async function openFromBrowser(name) {
  const rec = await library.get(name);
  if (!rec) throw new Error("It is no longer saved in this browser.");
  return apply(readSim(rec.sim));
}

export async function downloadSaved(name) {
  const rec = await library.get(name);
  if (!rec) throw new Error("It is no longer saved in this browser.");
  const fname = fileName(name);
  download(fname, JSON.stringify(rec.sim), "application/json");
  return fname;
}

export const listSaved = () => library.list();
export const deleteSaved = (name) => library.remove(name);

// ---------------------------------------------------------------- as files
export function saveToFile() {
  const sim = buildSim();
  const name = fileName(sim.name);
  download(name, JSON.stringify(sim), "application/json");
  markClean();
  return { name, results: describe(sim.results) };
}

export async function openFile(f) {
  if (f.size > 50e6) throw new Error("That file is too big to be a FocusSim file.");
  return apply(parseFile(await f.text()));
}

// ---------------------------------------------------------------- "not saved"
// = the setup differs from the last Save / Open (or preset load). Keys are sorted
// first: reopening the page rebuilds the same setup in another key order.
const sortKeys = (o) => (Array.isArray(o) ? o.map(sortKeys)
  : o && typeof o === "object" ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])])) : o);
function fingerprint() {
  const t = JSON.stringify(sortKeys(store.state));
  let h = 5381;
  for (let i = 0; i < t.length; i++) h = (Math.imul(h, 33) ^ t.charCodeAt(i)) >>> 0;
  return `${t.length}:${h}`;
}
export function markClean() { try { localStorage.setItem(CLEAN_KEY, fingerprint()); } catch { /* storage off */ } }
export function isDirty() { try { return localStorage.getItem(CLEAN_KEY) !== fingerprint(); } catch { return false; } }
