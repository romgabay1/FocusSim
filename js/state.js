// The scenario state, undo/redo and autosave. Everything that is saved in a
// scenario file lives in `state`; view settings live in `view` (not undoable).
import { generate, assignNearest } from "./geometry.js";

const KEY = "focussim.state.v1";
const VIEW_KEY = "focussim.view.v1";

export function defaults() {
  return {
    version: 1,
    name: "New scenario",
    notes: "",
    room: { W: 7, L: 10, H: 2.5 },
    acoustics: { mode: "beta", beta: [0.7, 0.7, 0.7, 0.7, 0.7, 0.7], rt60: 0.5, order: 1, late: true, temp: 20 },
    freqs: { preset: "speech", min: 300, max: 3400, count: 16, list: "", tone: 1000, weighting: "flat" },
    bf: { kind: "das", r_model: "data", load_db: -20, noise_db: -50, ambient_db: -40 },
    talker: [3.5, 4.0, 1.2],
    interferers: [],
    impair: { enabled: false, pos_sigma_cm: 1.0, gain_sigma_db: 0.5, phase_sigma_deg: 5.0, steer_sigma_cm: 0.0,
      temp_offset_c: 0.0, unit_offset_us: {}, unit_drift_ppm: {}, time_s: 0.0, seed: 1 },
    camera: { on: true, pos: [2.6, 0.1, 2.2], yaw: 90, pitch: -20, hfov: 65, vfov: 40, range: [0.5, 4.0] },
    units: [{ name: "A", wall: "y0", along: 3.5, h: 2.3 }, { name: "B", wall: "x1", along: 5.0, h: 2.3 }, { name: "C", wall: "x0", along: 5.0, h: 2.3 }],
    gen: { shape: "U", wall: "y0", corner: "AD", open: "y1", n: 24, perWall: "8,8,8", spacing: "uniform", clear: 0.1, off: 0.05,
      profile: 6, heightMode: "single", h1: 2.4, h2: 1.9, perWallH: { x0: 2.4, x1: 2.4, y0: 2.4, y1: 2.4 }, seed: 1,
      ceilArm: 1.5, ceilAt: [3.5, 5.0], vertN: 3, vertStep: 0.4 },
    profiles: [],
    mics: [],
    goals: { iso_db: 10, w4_cm: 30 },
  };
}

export function viewDefaults() {
  return { center: "split", labels: "short", paths: "off", showRoom: true, showCamera: true, showCables: false,
    colorBy: "unit", dbRange: 20, slices3d: "xy", freqMode: "all", freqIdx: 0, isoBand: "broad", tool: null, setupOpen: false,
    leftOpen: { room: true, freqs: false, shape: true, mics: true, sources: true, bf: true, impair: false, units: false, goals: false },
    micMode: "wall", selected: [] };
}

// Fill anything missing from older files with defaults (shallow per section)
export function normalize(s) {
  const d = defaults();
  const out = { ...d, ...s };
  for (const k of ["room", "acoustics", "freqs", "bf", "impair", "camera", "goals"]) out[k] = { ...d[k], ...(s[k] || {}) };
  out.gen = s.gen ? { ...d.gen, ...s.gen } : { ...d.gen, shape: "free" };
  if (Array.isArray(s.room)) out.room = { W: s.room[0], L: s.room[1], H: s.room[2] };
  out.mics = (s.mics || []).map((m, i) => ({ name: `Rx${i + 1}`, on: true, wall: "free", along: 0, h: 2.4, off: 0.05, x: 0, y: 0, unit: "A", input: i + 1, ...m }));
  out.interferers = (s.interferers || []).map((q) => ({ level_db: 0, on: true, ...q }));
  if (!out.mics.length && s.gen) {
    const g = generate(out.gen, out.room);
    out.mics = g.mics; out.profiles = g.profiles;
    assignNearest(out.mics, out.units, out.room);
  }
  return out;
}

export const store = {
  state: null,
  view: viewDefaults(),
  undoStack: [],
  redoStack: [],
  listeners: [],
  lastSaved: "",
  subscribe(fn) { this.listeners.push(fn); },
  emit(reason) { for (const fn of this.listeners) fn(reason); },

  init() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { s = null; }
    try { this.view = { ...viewDefaults(), ...(JSON.parse(localStorage.getItem(VIEW_KEY) || "{}")) }; } catch { /* keep defaults */ }
    Object.assign(this.view, { selected: [], tool: null, setupOpen: false });   // panels start closed
    this.state = s ? normalize(s) : null;
    this.lastSaved = JSON.stringify(this.state);
    return !!s;
  },

  load(s, reason = "load") {
    if (this.state) this.pushUndo();
    this.state = normalize(s);
    this.view.selected = [];
    this.commit(reason, false);
  },

  // mutate(fn): change the state; `live` = during a drag (no undo step, fast tier)
  mutate(fn, reason = "edit", { live = false } = {}) {
    if (!live && !this._dragging) this.pushUndo();
    fn(this.state);
    if (live) { this._dragging = true; this.emit("live:" + reason); return; }
    this._dragging = false;
    this.commit(reason, true);
  },
  beginDrag() { this.pushUndo(); this._dragging = true; },
  endDrag(reason = "drag") { this._dragging = false; this.commit(reason, true); },

  commit(reason, save = true) {
    if (save) this.save();
    this.emit(reason);
  },
  pushUndo() {
    const snap = JSON.stringify(this.state);
    if (this.undoStack[this.undoStack.length - 1] !== snap) this.undoStack.push(snap);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  },
  undo() {
    if (!this.undoStack.length) return;
    this.redoStack.push(JSON.stringify(this.state));
    this.state = JSON.parse(this.undoStack.pop());
    this.commit("undo");
  },
  redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(JSON.stringify(this.state));
    this.state = JSON.parse(this.redoStack.pop());
    this.commit("redo");
  },
  save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.state)); } catch { /* storage full or off */ }
  },
  saveView() {
    const v = { ...this.view }; delete v.selected; delete v.tool; delete v.setupOpen; delete v.tab;
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(v)); } catch { /* ignore */ }
  },
  setView(patch, reason = "view:misc") {
    Object.assign(this.view, patch);
    this.saveView();
    this.emit(reason);
  },
};
