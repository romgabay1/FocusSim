// Saving a simulation to a file on this computer, and opening it again.
// The file holds the setup (the scenario) and the results that were run with it
// (coverage map, sweep, mic contribution, comparison), so whoever opens it sees
// the same thing without running anything. It is plain JSON: send it by mail or
// WhatsApp, keep it in a shared folder. Older setup-only files and presets open too.
import { store } from "./state.js";
import { getResults, setResults } from "./tabs.js";
import { download } from "./sheet.js";

const FORMAT = "focussim-simulation";
const VERSION = 1;
const CLEAN_KEY = "focussim.clean.v1";   // fingerprint of the state at the last Save / Open
const RESULT_NAMES = { coverage: "coverage map", sweep: "sweep", contribution: "mic contribution", compare: "comparison" };

export function fileName(name) {
  const safe = String(name || "").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "simulation";
  return `${safe} (${new Date().toISOString().slice(0, 10)}).focussim.json`;
}

export const describe = (results) => Object.keys(results || {}).filter((k) => RESULT_NAMES[k]).map((k) => RESULT_NAMES[k]);

// Download the current simulation. Returns what went into it.
export function saveToFile() {
  const results = getResults();
  const file = { format: FORMAT, version: VERSION, saved_at: new Date().toISOString(), name: store.state.name, scenario: store.state, results };
  const name = fileName(store.state.name);
  download(name, JSON.stringify(file), "application/json");
  markClean();
  return { name, results: describe(results) };
}

// Read a file's text: a saved simulation, or a bare scenario (old export / preset).
export function parseFile(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error("This is not a FocusSim file (it is not JSON)."); }
  if (d && d.format === FORMAT) {
    if (!d.scenario || !d.scenario.room) throw new Error("This FocusSim file has no setup in it.");
    return { scenario: d.scenario, results: d.results || {}, savedAt: d.saved_at || null, newer: (d.version || 1) > VERSION };
  }
  if (d && d.room) return { scenario: d, results: {}, savedAt: null, newer: false };
  throw new Error("This is not a FocusSim file.");
}

// Open a File from a file picker or a drop. Returns a sentence for the toast.
export async function openFile(f) {
  if (f.size > 50e6) throw new Error("That file is too big to be a FocusSim file.");
  const p = parseFile(await f.text());
  store.load(p.scenario, "load");
  setResults(p.results);
  markClean();
  const what = describe(p.results);
  const when = p.savedAt ? ` (saved ${new Date(p.savedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })})` : "";
  return `Opened “${store.state.name}”${when}${what.length ? ` with its ${what.join(", ")}` : ""}.` +
    (p.newer ? " It was saved by a newer FocusSim: some parts may be missing." : "");
}

// "Not saved" = the setup differs from the last Save / Open (or preset load).
// Keys are sorted first: reopening the page rebuilds the same setup in another key order.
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
