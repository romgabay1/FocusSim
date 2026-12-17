// FocusSim front end: wiring, analysis scheduling and the toolbar.
import { store, normalize, defaults } from "./state.js";
import { api, chooseEngine, engineLoading } from "./api.js";
import { sceneRequest, freqList, generate, assignUnits } from "./geometry.js";
import { renderLeft, initLeft } from "./panels.js";
import { initRight, renderRight, keepCurrent, hist } from "./analytics.js";
import { initPlan, drawPlan } from "./planview.js";
import { draw3d, setCamera, resize3d, initTalkerDrag3d } from "./scene3d.js";
import { initVoxel, voxelChanged } from "./voxel.js";
import { initTabs, renderFocusTab, renderCoverage } from "./tabs.js";
import { initSheet, renderSheet } from "./sheet.js";
import { saveToFile, openFile, markClean, isDirty } from "./simfile.js";

const $ = (s) => document.querySelector(s);
const DEFAULT_PRESET = "classroom_7x10_U24";

// ------------------------------------------------------------- errors / toast
let toastTimer = null;
function showToast(msg, info = false, ms = null) {
  const t = $("#toast");
  t.textContent = msg; t.className = info ? "info" : ""; t.style.display = "block";
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.style.display = "none"; }, ms ?? (info ? 2500 : 6000));
}
function reportError(msg) {
  const el = $("#errors"); el.hidden = false; el.textContent += msg + "\n";
  showToast(msg);
}
window.addEventListener("error", (e) => reportError(`${e.message} (${(e.filename || "").split("/").pop()}:${e.lineno})`));
window.addEventListener("unhandledrejection", (e) => { if (e.reason && e.reason.name !== "AbortError") reportError(String(e.reason && e.reason.message || e.reason)); });

function setStatus(kind, text) {
  const el = $("#status");
  el.className = "status " + kind;
  el.textContent = "● " + text;
}

// ------------------------------------------------------------- analysis
let timer = null, inflight = false, queued = null, ctrl = null, seq = 0;

function schedule(tier, delay = 0) {
  clearTimeout(timer);
  timer = setTimeout(() => analyze(tier), delay);
}

async function analyze(tier) {
  if (inflight && tier === "fast") { queued = "fast"; return; }
  const s = store.state, v = store.view;
  if (!s.mics.some((m) => m.on)) { setStatus("error", "No mic switched on"); return; }
  const f = freqList(s.freqs);
  const extra = { slices: tier === "fast" ? 61 : 141, cut_n: tier === "fast" ? 121 : 241, cut_span: 5, iso_dirs: tier === "fast" ? 8 : 16, metrics: true };
  if (v.freqMode === "single") extra.freqs = [f[Math.min(v.freqIdx, f.length - 1)]];
  const req = sceneRequest(s, extra);
  const key = JSON.stringify({ ...req, slices: 0, cut_n: 0, iso_dirs: 0 });
  if (ctrl && tier === "full") ctrl.abort();
  ctrl = new AbortController();
  const my = ++seq;
  inflight = true;
  setStatus("busy", engineLoading() ? "Loading the engine in this browser…" : tier === "fast" ? "Live…" : "Computing…");
  try {
    const r = await api.analyze(req, ctrl.signal);
    if (my !== seq) return;
    r._room = `${s.room.W},${s.room.L},${s.room.H}`;
    r._talker = s.talker.slice();
    r._tier = tier;
    const prev = store._result;
    if (tier === "full") {
      if (prev && prev._tier === "full" && store._resultKey && store._resultKey !== key) {
        hist.back.unshift({ cuts: prev.cuts });
        hist.back = hist.back.slice(0, 2);
      }
      store._resultKey = key;
    }
    store._result = r;
    renderResult();
    setStatus("ready", `Ready · ${r.ms} ms`);
  } catch (e) {
    if (e.name === "AbortError") return;
    setStatus("error", "Error");
    showToast(e.message);
  } finally {
    if (my === seq) inflight = false;
    if (queued && !inflight) { const q = queued; queued = null; analyze(q); }
  }
}

function renderResult() {
  const r = store._result;
  renderRight(r);
  if (store.view.tool === "focus") renderFocusTab(r);
  drawPlan();
  throttle3d();
}

let t3 = 0, t3timer = null;
function throttle3d() {
  const now = performance.now();
  clearTimeout(t3timer);
  if (now - t3 > 140) { t3 = now; draw3d(); } else t3timer = setTimeout(() => { t3 = performance.now(); draw3d(); }, 140);
}

// ------------------------------------------------------------- reactions
function onChange(reason) {
  if (reason.startsWith("live:")) {
    drawPlan(); throttle3d();
    schedule("fast", 0);
    return;
  }
  if (reason === "select") { renderLeft(); drawPlan(); throttle3d(); return; }
  if (reason === "micMode") { renderLeft(); return; }
  if (reason.startsWith("view:")) {
    if (reason === "view:freq") { schedule("full", 0); return; }
    if (reason === "view:range") { drawPlan(); throttle3d(); if (store.view.tool === "focus") renderFocusTab(store._result); return; }
    if (reason === "view:3d") { throttle3d(); return; }
    if (reason === "view:tool") { showTool(); return; }
    if (reason === "view:setup") { syncSetup(); return; }
    drawPlan(); throttle3d(); syncToolbar();
    return;
  }
  // a committed edit
  renderLeft();
  renderRight(store._result);
  drawPlan(); throttle3d();
  schedule("full", 90);
  voxelChanged();
  renderSheet();
  if (store.view.tool === "coverage") renderCoverage();
  syncName();
  $("#btnUndo").disabled = !store.undoStack.length;
  $("#btnRedo").disabled = !store.redoStack.length;
}

// ------------------------------------------------------------- toolbar
function syncToolbar() {
  const v = store.view;
  $("#views").className = v.center === "3d" ? "only3d" : v.center === "plan" ? "onlyplan" : "split";
  document.querySelectorAll("#centerMode button").forEach((b) => b.classList.toggle("on", b.dataset.center === v.center));
  $("#optLabels").value = v.labels; $("#optPaths").value = v.paths; $("#optColor").value = v.colorBy;
  $("#optRoom").checked = v.showRoom; $("#optCamera").checked = v.showCamera; $("#optCables").checked = v.showCables;
  $("#optRange").value = String(v.dbRange); $("#optSlices").value = v.slices3d;
}

const TOOL_TITLES = {
  coverage: "Coverage — every talker position in the room", sweep: "Sweep — vary one setting", contrib: "Mic contribution — switch each mic off in turn",
  compare: "Compare layouts", focus: "Slices — XY / XZ / YZ through the talker", sheet: "Installation sheet & Pi export",
};
function showTool() {
  const t = store.view.tool;
  $("#toolPanel").classList.toggle("hidden", !t);
  document.querySelectorAll("#toolBtns button").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
  document.querySelectorAll(".tab").forEach((d) => d.classList.toggle("on", d.id === "tab-" + t));
  if (!t) return;
  $("#toolTitle").textContent = TOOL_TITLES[t] || "";
  if (t === "focus") renderFocusTab(store._result);
  if (t === "sheet") renderSheet();
  if (t === "coverage") renderCoverage();
  requestAnimationFrame(() => document.querySelectorAll(`#tab-${t} .js-plotly-plot`).forEach((p) => Plotly.Plots.resize(p)));
}
function syncSetup() {
  $("#setup").classList.toggle("open", store.view.setupOpen);
  $("#btnSetup").classList.toggle("on", store.view.setupOpen);
}
function closeMenus(except) {
  document.querySelectorAll(".menu-pop").forEach((m) => { if (m !== except) m.classList.add("hidden"); });
}

async function refreshScenarios(selected) {
  const sel = $("#scenarioSel");
  try {
    const list = await api.scenarios();
    sel.innerHTML = `<option value="">— Load a scenario —</option>` +
      `<optgroup label="Presets">${list.filter((x) => x.kind === "preset").map((x) => `<option value="preset/${x.file}">${x.name}</option>`).join("")}</optgroup>` +
      (list.some((x) => x.kind === "user") ? `<optgroup label="Saved earlier">${list.filter((x) => x.kind === "user").map((x) => `<option value="user/${x.file}">${x.name}</option>`).join("")}</optgroup>` : "");
    sel.value = selected || "";
  } catch (e) { showToast("Could not list scenarios: " + e.message); }
}

async function loadScenario(kind, file) {
  const d = await api.scenario(kind, file);
  store.load(d, "load");
  hist.back = [];
  markClean(); syncName();
  showToast(`Loaded “${d.name}”.`, true);
}

// ------------------------------------------------------------- save / open files
function syncName() {
  $("#scenarioName").textContent = store.state.name;
  $("#unsaved").hidden = !isDirty();
}

function saveSim() {
  const name = prompt("Name for this simulation (it is saved as a file on this computer):", store.state.name);
  if (name == null) return;
  const clean = name.trim() || store.state.name;
  if (clean !== store.state.name) store.mutate((s) => { s.name = clean; }, "rename");
  try {
    const r = saveToFile();
    syncName();
    showToast(`Downloaded “${r.name}” (setup${r.results.length ? " + " + r.results.join(", ") : ""}). To use it again, here or on a partner's computer: Open… and pick that file.`, true, 9000);
  } catch (e) { showToast("Could not save: " + e.message); }
}

async function openSim(f) {
  try {
    const msg = await openFile(f);
    hist.back = [];
    syncName();
    showToast(msg, true, 7000);
  } catch (e) { showToast(`Could not open “${f.name}”: ${e.message}`); }
}

function initFiles() {
  $("#btnSave").onclick = saveSim;
  $("#unsaved").onclick = saveSim;
  $("#btnOpen").onclick = () => $("#fileOpen").click();
  $("#fileOpen").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) openSim(f); };
  // drop a file anywhere on the page to open it
  const hasFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes("Files");
  window.addEventListener("dragover", (e) => { if (!hasFiles(e)) return; e.preventDefault(); document.body.classList.add("dropping"); });
  window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.remove("dropping");
    const f = e.dataTransfer.files[0];
    if (f) openSim(f);
  });
}

function initToolbar() {
  document.querySelectorAll("[data-cam]").forEach((b) => { b.onclick = () => setCamera(b.dataset.cam); });
  document.querySelectorAll("#centerMode button").forEach((b) => { b.onclick = () => { store.setView({ center: b.dataset.center }, "view:center"); setTimeout(() => { resize3d(); drawPlan(); }, 30); }; });
  $("#optLabels").onchange = (e) => store.setView({ labels: e.target.value });
  $("#optPaths").onchange = (e) => store.setView({ paths: e.target.value });
  $("#optColor").onchange = (e) => store.setView({ colorBy: e.target.value });
  $("#optRoom").onchange = (e) => store.setView({ showRoom: e.target.checked });
  $("#optCamera").onchange = (e) => store.setView({ showCamera: e.target.checked });
  $("#optCables").onchange = (e) => store.setView({ showCables: e.target.checked });
  $("#optRange").onchange = (e) => store.setView({ dbRange: +e.target.value }, "view:range");
  $("#optSlices").onchange = (e) => store.setView({ slices3d: e.target.value }, "view:3d");
  for (const [btn, pop] of [["#btnView", "#viewPop"]]) {
    $(btn).onclick = (e) => { e.stopPropagation(); const p = $(pop); closeMenus(p); p.classList.toggle("hidden"); };
    $(pop).addEventListener("click", (e) => e.stopPropagation());
  }
  document.addEventListener("click", () => closeMenus());
  $("#btnSetup").onclick = () => store.setView({ setupOpen: !store.view.setupOpen }, "view:setup");
  $("#setupClose").onclick = () => store.setView({ setupOpen: false }, "view:setup");
  document.querySelectorAll("#toolBtns button").forEach((b) => {
    b.onclick = () => store.setView({ tool: store.view.tool === b.dataset.tool ? null : b.dataset.tool }, "view:tool");
  });
  $("#toolClose").onclick = () => store.setView({ tool: null }, "view:tool");
  $("#btnUndo").onclick = () => store.undo();
  $("#btnRedo").onclick = () => store.redo();
  $("#scenarioSel").onchange = async (e) => {
    const v = e.target.value; if (!v) return;
    const [kind, file] = v.split("/");
    try { await loadScenario(kind, file); } catch (err) { showToast(err.message); }
    e.target.value = "";
  };
  $("#rulesSummary").onclick = () => document.getElementById("cardRules").scrollIntoView({ behavior: "smooth" });
  window.addEventListener("keydown", (e) => {
    const typing = ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName);
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); e.shiftKey ? store.redo() : store.undo(); }
    if (e.key === "Escape") {
      if (document.querySelector(".menu-pop:not(.hidden)")) closeMenus();
      else if (store.view.tool) store.setView({ tool: null }, "view:tool");
      else if (store.view.setupOpen && !typing) store.setView({ setupOpen: false }, "view:setup");
      else if (store.view.selected.length) store.setView({ selected: [] }, "select");
    }
  });
}

// ------------------------------------------------------------- start
async function start() {
  if (await chooseEngine() === "browser") {
    const tag = $("#engineTag");
    tag.hidden = false;
    tag.textContent = "online · runs in your browser";
    tag.title = "The simulation runs on this computer, inside the page (Python via Pyodide). The first visit downloads about 30 MB; later visits use the browser's cache. Heavy tools (Coverage, Sweep) are slower than the desktop version: run FocusSim.command on a Mac for full speed.";
    setStatus("busy", "Loading the engine in this browser…");
  }
  initToolbar();
  initFiles();
  initLeft();
  initRight(keepCurrent);
  initPlan(); initTalkerDrag3d();
  initVoxel();
  initTabs(showToast);
  initSheet(showToast);
  store.subscribe(onChange);
  const had = store.init();
  syncToolbar();
  if (!had) {
    try { store.state = normalize(await api.scenario("preset", DEFAULT_PRESET)); }
    catch {
      const s = defaults(); const g = generate(s.gen, s.room); s.mics = g.mics; s.profiles = g.profiles; assignUnits(s.mics, s.units);
      store.state = normalize(s);
    }
    store.save();
    markClean();                     // a fresh preset: nothing unsaved yet
  }
  syncName();
  refreshScenarios();
  showTool();
  syncSetup();
  onChange("init");
}

start();
