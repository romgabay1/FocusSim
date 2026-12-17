// Bottom tabs: Focus slices, Coverage, Sweep, Mic contribution, Compare.
import { store, normalize } from "./state.js";
import { sceneRequest, micPos, freqList, generate, assignNearest, onIndex, round, WALL_NAME } from "./geometry.js";
import { runJob, engineKind } from "./api.js";
import { HEAT_SCALE, plotBase, axisStyle, TALKER, INTERF, ACCENT, unitColor, OFF } from "./colors.js";

const $ = (s) => document.querySelector(s);
const fmt = (v, d = 1) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));
const cfg = { displaylogo: false, responsive: true, modeBarButtonsToRemove: ["select2d", "lasso2d", "autoScale2d", "toggleSpikelines"] };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const jobs = {};
let toast = () => {};

export function initTabs(showToast) {
  toast = showToast;
  initFocusTab(); initCoverage(); initSweep(); initContrib(); initCompare();
}

// ===================================================================== Focus
function initFocusTab() {
  $("#tab-focus").innerHTML = `
    <div class="tabbar">
      <label>Frequency <select id="fMode"><option value="all">All (weighted sum)</option><option value="single">One at a time</option></select></label>
      <input type="range" id="fIdx" min="0" max="0" value="0" style="width:180px"><b id="fLbl"></b>
      <span class="small">One frequency at a time shows where aliasing (ghost lobes) appears as the frequency rises. Heat range: View menu.</span>
    </div>
    <div class="slices"><div id="slXY"></div><div id="slXZ"></div><div id="slYZ"></div></div>`;
  const v = store.view;
  $("#fMode").value = v.freqMode;
  $("#fMode").onchange = (e) => store.setView({ freqMode: e.target.value }, "view:freq");
  $("#fIdx").oninput = (e) => { store.view.freqIdx = +e.target.value; updFreqLabel(); };
  $("#fIdx").onchange = (e) => store.setView({ freqIdx: +e.target.value }, "view:freq");
}

function updFreqLabel() {
  const f = freqList(store.state.freqs);
  const i = Math.min(store.view.freqIdx, f.length - 1);
  $("#fIdx").max = f.length - 1; $("#fIdx").value = i;
  $("#fIdx").disabled = store.view.freqMode !== "single";
  $("#fLbl").textContent = store.view.freqMode === "single" ? `${f[i]} Hz` : "";
}

export function renderFocusTab(r) {
  updFreqLabel();
  if (!r || !r.slices) return;
  const s = store.state, room = s.room, rng = store.view.dbRange;
  const on = s.mics.filter((m) => m.on).map((m) => micPos(m, room));
  const off = s.mics.filter((m) => !m.on).map((m) => micPos(m, room));
  const t = s.talker, at = r.slices.at;
  const plane = (id, sl, ia, ib, fixedAx, title, xl, yl) => {
    const near = (p) => Math.abs(p[fixedAx] - at[fixedAx]) < 0.35;
    const tr = [
      { type: "heatmap", x: sl.u, y: sl.v, z: sl.db, zmin: -rng, zmax: 0, colorscale: HEAT_SCALE, showscale: id === "slYZ", colorbar: { thickness: 8, len: 0.9, tickfont: { size: 9 }, ticksuffix: " dB" }, hovertemplate: `${xl} %{x:.2f} · ${yl} %{y:.2f}<br>%{z:.1f} dB<extra></extra>`, zsmooth: "best" },
      { type: "contour", x: sl.u, y: sl.v, z: sl.db, contours: { start: -3, end: -3, size: 1, coloring: "none" }, line: { color: "#fff", width: 1.2 }, showscale: false, hoverinfo: "skip" },
      { type: "scatter", mode: "markers", x: on.map((p) => p[ia]), y: on.map((p) => p[ib]), marker: { size: on.map((p) => (near(p) ? 7 : 4)), color: "#38bdf8", line: { color: "#000", width: 1 } }, hoverinfo: "skip" },
      { type: "scatter", mode: "markers", x: off.map((p) => p[ia]), y: off.map((p) => p[ib]), marker: { size: 4, color: OFF }, hoverinfo: "skip" },
      { type: "scatter", mode: "markers", x: [t[ia]], y: [t[ib]], marker: { size: 9, symbol: "diamond", color: TALKER, line: { color: "#000", width: 1 } }, hoverinfo: "skip" },
    ];
    const iq = s.interferers.filter((q) => q.on);
    if (iq.length) tr.push({ type: "scatter", mode: "markers", x: iq.map((q) => q.pos[ia]), y: iq.map((q) => q.pos[ib]), marker: { size: 8, symbol: "x", color: INTERF }, hoverinfo: "skip" });
    const g = r.focus && r.focus.ghost_at;
    if (g && Math.abs(g[fixedAx] - at[fixedAx]) < 0.05) tr.push({ type: "scatter", mode: "markers", x: [g[ia]], y: [g[ib]], marker: { size: 14, symbol: "circle-open", color: "#ff7ad9", line: { width: 2 } }, hoverinfo: "skip" });
    Plotly.react(id, tr, {
      ...plotBase(), margin: { l: 34, r: 8, t: 20, b: 26 }, showlegend: false,
      title: { text: title, font: { size: 11, color: "#a9bad0" }, x: 0.02, y: 0.98 },
      xaxis: { ...axisStyle(), range: [sl.u[0], sl.u[sl.u.length - 1]], constrain: "domain" },
      yaxis: { ...axisStyle(), range: [sl.v[0], sl.v[sl.v.length - 1]], scaleanchor: "x", constrain: "domain" },
    }, cfg);
  };
  plane("slXY", r.slices.xy, 0, 1, 2, `Top · XY at z = ${at[2].toFixed(2)} m`, "x", "y");
  plane("slXZ", r.slices.xz, 0, 2, 1, `Side · XZ at y = ${at[1].toFixed(2)} m`, "x", "z");
  plane("slYZ", r.slices.yz, 1, 2, 0, `Side · YZ at x = ${at[0].toFixed(2)} m`, "y", "z");
}

// ================================================================== jobs UI
function jobBar(prefix, runLabel) {
  return `<button id="${prefix}Run" class="accent">${runLabel}</button><button id="${prefix}Cancel" disabled>Cancel</button>
    <span class="progress"><i id="${prefix}Bar"></i></span><span id="${prefix}Msg" class="small"></span>`;
}
function startJob(prefix, kind, req, done) {
  if (jobs[prefix]) jobs[prefix].cancel();
  const bar = $(`#${prefix}Bar`), msg = $(`#${prefix}Msg`);
  $(`#${prefix}Run`).disabled = true; $(`#${prefix}Cancel`).disabled = false;
  bar.style.width = "2%"; msg.textContent = "starting…";
  const t0 = performance.now();
  const j = runJob(kind, req, (st) => { bar.style.width = `${Math.round(100 * st.progress)}%`; msg.textContent = `${st.message || ""} · ${st.seconds.toFixed(1)} s`; });
  jobs[prefix] = j;
  $(`#${prefix}Cancel`).onclick = () => j.cancel();
  j.promise.then((res) => {
    bar.style.width = "100%"; msg.textContent = `done in ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    done(res);
  }).catch((e) => { msg.textContent = e.message; if (e.message !== "Cancelled.") toast(e.message); })
    .finally(() => { $(`#${prefix}Run`).disabled = false; $(`#${prefix}Cancel`).disabled = true; jobs[prefix] = null; });
}

const sig = (o) => JSON.stringify(o);

// ================================================================== Coverage
const COV_METRICS = {
  iso100: ["Isolation at 1 m (median)", "dB"], iso50: ["Isolation at 0.5 m", "dB"], iso25: ["Isolation at 0.25 m", "dB"],
  iso100w: ["Isolation at 1 m, worst direction", "dB"], iso100_early: ["Isolation at 1 m, no late reverb", "dB"],
  dx: ["Focus ΔX (−3 dB)", "cm"], dy: ["Focus ΔY (−3 dB)", "cm"], dz: ["Focus ΔZ (−3 dB)", "cm"],
  ghost: ["Strongest other spot", "dB"], wng: ["White-noise gain", "dB"], di: ["Directivity (diffuse)", "dB"],
};
let cov = null;
// The online version computes in the browser, so its coverage starts on the coarser grid (about 4x faster).
const COV_STEP = () => (engineKind() === "browser" ? "0.5" : "0.25");

function initCoverage() {
  $("#tab-coverage").innerHTML = `
    <div class="tabbar">${jobBar("cov", "Run coverage")}
      <label>Talker height <select id="covZ"><option value="1.2">Seated 1.2 m</option><option value="1.6">Standing 1.6 m</option><option value="talker">Talker's z</option></select></label>
      <label>Grid <select id="covStep">${[["0.5", "50 cm"], ["0.25", "25 cm"], ["0.15", "15 cm"]].map(([v, t]) => `<option value="${v}"${v === COV_STEP() ? " selected" : ""}>${t}</option>`).join("")}</select></label>
      <label>Map <select id="covMetric">${Object.entries(COV_METRICS).map(([k, [t]]) => `<option value="${k}">${t}</option>`).join("")}</select></label>
      <label><input type="checkbox" id="covFov" checked> Camera view</label>
      <span id="covStale" class="small meh"></span>
    </div>
    <div class="two"><div id="covPlot"></div><div id="covSum"></div></div>`;
  $("#covRun").onclick = () => {
    const s = store.state;
    const zsel = $("#covZ").value;
    const req = sceneRequest(s, { z: zsel === "talker" ? s.talker[2] : +zsel, step: +$("#covStep").value, margin: 0.3, ghost_step: 0.3, goal_db: s.goals.iso_db });
    const key = sig({ ...req });
    startJob("cov", "coverage", req, (res) => { cov = { res, key, scene: sig(sceneRequest(store.state)) }; renderCoverage(); });
  };
  $("#covMetric").onchange = renderCoverage;
  $("#covFov").onchange = renderCoverage;
}

function divergingScale() {
  return [[0, "#7f1d1d"], [0.35, "#ef4444"], [0.5, "#fde047"], [0.65, "#4ade80"], [1, "#065f46"]];
}

export function renderCoverage() {
  if (!cov) { $("#covSum").innerHTML = '<div class="small">Runs the focus and isolation for every talker position on a grid (0.3 m from the walls). About 2–10 s for 24 mics at 25 cm.</div>'; return; }
  const r = cov.res, s = store.state, room = s.room;
  $("#covStale").textContent = cov.scene !== sig(sceneRequest(s)) ? "The scene changed since this run — run it again." : "";
  const k = $("#covMetric").value, [title, unit] = COV_METRICS[k];
  const isWidth = unit === "cm";
  const goal = s.goals.iso_db;
  const z = r.maps[k].map((row) => row.map((v) => (v == null ? null : isWidth ? v * 100 : v)));
  const flat = z.flat().filter((v) => v != null);
  let zmin, zmax, scale;
  if (k.startsWith("iso")) { zmin = goal - 8; zmax = goal + 8; scale = divergingScale(); }
  else if (isWidth) { zmin = 0; zmax = Math.max(10, ...flat.map((v) => Math.min(v, k === "dz" ? 300 : 120))); scale = "Viridis"; }
  else if (k === "ghost") { zmin = -15; zmax = 0; scale = [[0, "#065f46"], [0.6, "#fde047"], [0.8, "#ef4444"], [1, "#7f1d1d"]]; }
  else { zmin = Math.min(...flat); zmax = Math.max(...flat); scale = "Viridis"; }
  const pos = s.mics.map((m) => micPos(m, room));
  const tr = [
    { type: "heatmap", x: r.x, y: r.y, z, zmin, zmax, colorscale: scale, reversescale: isWidth, colorbar: { thickness: 9, tickfont: { size: 9 }, ticksuffix: " " + unit }, hovertemplate: `x %{x:.2f} y %{y:.2f}<br>%{z:.1f} ${unit}<extra></extra>` },
    { type: "scatter", mode: "markers", x: pos.map((p) => p[0]), y: pos.map((p) => p[1]), marker: { size: 6, color: s.mics.map((m) => (m.on ? unitColor(m.unit, s.units) : OFF)), line: { color: "#000", width: 1 } }, hovertemplate: "%{text}<extra></extra>", text: s.mics.map((m) => m.name) },
  ];
  if (k.startsWith("iso")) tr.push({ type: "contour", x: r.x, y: r.y, z, contours: { start: goal, end: goal, size: 1, coloring: "none", showlabels: true, labelfont: { size: 9, color: "#fff" } }, line: { color: "#fff", width: 1.5 }, showscale: false, hoverinfo: "skip" });
  const shapes = [{ type: "rect", x0: 0, y0: 0, x1: room.W, y1: room.L, line: { color: "#3d5170", width: 2 } }];
  if ($("#covFov").checked && s.camera.on) shapes.push({ type: "path", path: fovPath(s.camera), line: { color: "#4fd1ff", width: 1, dash: "dash" }, fillcolor: "rgba(79,209,255,0.06)" });
  Plotly.react("covPlot", tr, {
    ...plotBase(), margin: { l: 36, r: 8, t: 22, b: 28 }, showlegend: false, shapes,
    title: { text: `${title} · talker at z = ${r.z.toFixed(2)} m`, font: { size: 11, color: "#a9bad0" }, x: 0.02 },
    xaxis: { ...axisStyle(), range: [-0.2, room.W + 0.2], constrain: "domain" }, yaxis: { ...axisStyle(), range: [-0.2, room.L + 0.2], scaleanchor: "x", constrain: "domain" },
  }, cfg);
  const S = r.summary;
  const row = (key, label, mul = 1, d = 1) => S[key] && S[key].median != null ? `<tr><td>${label}</td><td>${fmt(S[key].median * mul, d)}</td><td>${fmt((key.startsWith("iso") || key === "wng" || key === "di" ? S[key].p10 : S[key].p90) * mul, d)}</td><td>${fmt((key.startsWith("iso") || key === "wng" || key === "di" ? S[key].p90 : S[key].p10) * mul, d)}</td></tr>` : "";
  $("#covSum").innerHTML = `
    <div class="card"><h4><span>Goal 1 over the room</span><span class="badge ${S.goal1_pct >= 90 ? "ok" : "bad"}">${fmt(S.goal1_pct, 0)}% of positions</span></h4>
      <div class="small">Share of ${S.n} talker positions where isolation &gt; ${goal} dB at 0.25, 0.5 and 1 m (median over directions). At 1 m only: <b>${fmt(S.goal1_at1m_pct, 0)}%</b>.</div></div>
    <table class="data"><tr><th>Metric</th><th>median</th><th>worst 10%</th><th>best 10%</th></tr>
      ${row("iso25", "Isolation 0.25 m (dB)")}${row("iso50", "Isolation 0.5 m (dB)")}${row("iso100", "Isolation 1 m (dB)")}${row("iso100w", "  worst direction (dB)")}${row("iso100_early", "  no late reverb (dB)")}
      ${row("dx", "ΔX (cm)", 100, 0)}${row("dy", "ΔY (cm)", 100, 0)}${row("dz", "ΔZ (cm)", 100, 0)}${row("ghost", "Ghost (dB)")}${row("wng", "WNG (dB)")}</table>
    <div class="small" style="margin-top:6px">${r.n_mics} mics on · RT60 ${fmt(r.env.rt60_s, 2)} s. Blank cells: interferer circle leaves the room. Ghost = strongest spot ≥ 0.5 m from walls, outside the main lobe, at the talker height.</div>`;
}

function fovPath(c) {
  const yaw = (c.yaw * Math.PI) / 180, half = ((c.hfov || 65) * Math.PI) / 360, [r0, r1] = c.range || [0.5, 4];
  const pts = [];
  for (let i = 0; i <= 16; i++) { const a = yaw - half + (2 * half * i) / 16; pts.push([c.pos[0] + r1 * Math.cos(a), c.pos[1] + r1 * Math.sin(a)]); }
  for (let i = 16; i >= 0; i--) { const a = yaw - half + (2 * half * i) / 16; pts.push([c.pos[0] + r0 * Math.cos(a), c.pos[1] + r0 * Math.sin(a)]); }
  return "M " + pts.map((p) => p.map((v) => v.toFixed(3)).join(",")).join(" L ") + " Z";
}

// ===================================================================== Sweep
const SWEEPS = {
  height: { label: "Mic height (all mics)", unit: "cm", from: 1.8, to: 2.5, n: 8, scale: 100, apply: (s, v) => s.mics.forEach((m) => { m.h = v; }) },
  h2: { label: "Low height (alternate high/low)", unit: "cm", from: 1.4, to: 2.4, n: 6, scale: 100, apply: (s, v) => { s.gen.heightMode = "alternate"; s.gen.h2 = v; }, regen: true },
  nmics: { label: "Number of mics (regenerate shape)", unit: "", from: 8, to: 24, n: 5, int: true, apply: (s, v) => { s.gen.n = v; }, regen: true },
  firstN: { label: "First N mics on (same positions)", unit: "", from: 8, to: 24, n: 5, int: true, apply: (s, v) => s.mics.forEach((m, i) => { m.on = i < v; }) },
  clear: { label: "Distance from corners / profile ends", unit: "cm", from: 0.05, to: 1.0, n: 6, scale: 100, apply: (s, v) => { s.gen.clear = v; }, regen: true },
  profile: { label: "Profile length per wall", unit: "m", from: 1.5, to: 6, n: 6, apply: (s, v) => { s.gen.profile = v; }, regen: true },
  spacing: { label: "Spacing rule", cat: ["uniform", "ends", "middle", "log", "random"], apply: (s, v) => { s.gen.spacing = v; }, regen: true },
  shape: { label: "Shape (same mic count)", cat: ["I", "L", "U", "O"], apply: (s, v) => { s.gen.shape = v; }, regen: true },
  talkerZ: { label: "Talker height", unit: "cm", from: 1.0, to: 1.8, n: 5, scale: 100, apply: (s, v) => { s.talker[2] = v; } },
  rt60: { label: "Room RT60", unit: "s", from: 0.2, to: 1.0, n: 5, apply: (s, v) => { s.acoustics.mode = "rt60"; s.acoustics.rt60 = v; } },
  order: { label: "Image-source order", cat: [0, 1, 2, 3], apply: (s, v) => { s.acoustics.order = v; } },
  bf: { label: "Beamformer", cat: ["das", "das_phase", "mvdr", "lcmv"], apply: (s, v) => { s.bf.kind = v; } },
  posSigma: { label: "Mic position error σ (5 draws)", unit: "cm", from: 0, to: 3, n: 7, mc: true, apply: (s, v) => { imp(s); s.impair.pos_sigma_cm = v; s.impair.gain_sigma_db = 0; s.impair.phase_sigma_deg = 0; } },
  phaseSigma: { label: "Channel phase error σ (5 draws)", unit: "°", from: 0, to: 20, n: 6, mc: true, apply: (s, v) => { imp(s); s.impair.phase_sigma_deg = v; s.impair.pos_sigma_cm = 0; s.impair.gain_sigma_db = 0; } },
  clock: { label: "Clock offset of units B and C (5 draws)", unit: "µs", from: 0, to: 60, n: 7, mc: true, apply: (s, v) => { imp(s); s.impair.pos_sigma_cm = 0; s.impair.gain_sigma_db = 0; s.impair.phase_sigma_deg = 0; s.impair.unit_offset_us = { B: v, C: -v }; } },
  camSigma: { label: "Camera error σ per axis (5 draws)", unit: "cm", from: 0, to: 12, n: 7, mc: true, apply: (s, v) => { imp(s); s.impair.steer_sigma_cm = v; s.impair.pos_sigma_cm = 0; s.impair.gain_sigma_db = 0; s.impair.phase_sigma_deg = 0; } },
};
function imp(s) { s.impair.enabled = true; }
let sweep = null;

function initSweep() {
  $("#tab-sweep").innerHTML = `
    <div class="tabbar">
      <label>Vary <select id="swPar">${Object.entries(SWEEPS).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join("")}</select></label>
      <span id="swRange"></span>
      <label><input type="checkbox" id="swRegion"> over the room (1 m grid)</label>
      ${jobBar("sw", "Run sweep")}
    </div>
    <div class="two"><div id="swPlot"></div><div id="swTable"></div></div>`;
  const upd = () => {
    const p = SWEEPS[$("#swPar").value];
    $("#swRange").innerHTML = p.cat ? `<span class="small">${p.cat.join(" · ")}</span>`
      : `<label>from <input type="number" id="swFrom" step="any" value="${round(p.from * (p.scale || 1), 3)}"></label><label>to <input type="number" id="swTo" step="any" value="${round(p.to * (p.scale || 1), 3)}"></label><label>steps <input type="number" id="swN" min="2" max="25" value="${p.n}" style="width:44px"></label> <span class="small">${p.unit}</span>`;
  };
  $("#swPar").onchange = upd; upd();
  $("#swRun").onclick = runSweep;
}

function runSweep() {
  const key = $("#swPar").value, p = SWEEPS[key], base = store.state;
  if (p.regen && base.gen.shape === "free" && key !== "shape") { toast("This sweep regenerates the shape: pick a shape in Array shape first."); return; }
  let values;
  if (p.cat) values = p.cat;
  else {
    const sc = p.scale || 1, a = +$("#swFrom").value / sc, b = +$("#swTo").value / sc, n = Math.max(2, Math.min(25, +$("#swN").value || 5));
    values = Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1)).map((v) => (p.int ? Math.round(v) : round(v, 4)));
    values = [...new Set(values)];
  }
  const seeds = p.mc ? [1, 2, 3, 4, 5] : [base.impair.seed || 1];
  const items = [], labels = [];
  for (const v of values) for (const seed of seeds) {
    const s = normalize(JSON.parse(JSON.stringify(base)));
    p.apply(s, v);
    if (p.mc) s.impair.seed = seed;
    if (p.regen) { const g = generate(s.gen, s.room); s.mics = g.mics; s.profiles = g.profiles; assignNearest(s.mics, s.units, s.room); }
    if (!s.mics.some((m) => m.on)) continue;
    items.push(sceneRequest(s)); labels.push(String(v));
  }
  const region = $("#swRegion").checked;
  startJob("sw", "batch", { items, labels, region, region_step: 1.0, margin: 0.3, goal_db: base.goals.iso_db, ghost_step: 0.4 }, (res) => {
    sweep = { key, values, res, region }; renderSweep();
  });
}

function rowVals(row, region) {
  if (row.error) return null;
  if (!region) return row.values;
  const o = {}; for (const [k, v] of Object.entries(row.summary)) o[k] = v && typeof v === "object" ? v.median : v;
  return o;
}

function renderSweep() {
  if (!sweep) return;
  const { key, values, res, region } = sweep, p = SWEEPS[key];
  const groups = values.map((v) => {
    const rows = res.rows.filter((r) => r.label === String(v)).map((r) => rowVals(r, region)).filter(Boolean);
    const med = (k) => { const a = rows.map((r) => r[k]).filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
    return { v, n: rows.length, dx: med("dx"), dy: med("dy"), dz: med("dz"), iso25: med("iso25"), iso50: med("iso50"), iso100: med("iso100"), ghost: med("ghost"), goal: med("goal1_pct"), wng: med("wng") };
  });
  const xs = groups.map((g) => (p.cat ? String(g.v) : g.v * (p.scale || 1)));
  const line = (y, name, color, axis, dash) => ({ x: xs, y, name, type: "scatter", mode: "lines+markers", line: { color, dash, width: 1.8 }, marker: { size: 5 }, xaxis: "x", yaxis: axis });
  const goal = store.state.goals.iso_db;
  const tr = [
    line(groups.map((g) => g.dx && g.dx * 100), "ΔX", "#38bdf8", "y"), line(groups.map((g) => g.dy && g.dy * 100), "ΔY", "#a78bfa", "y"), line(groups.map((g) => g.dz && g.dz * 100), "ΔZ", "#f472b6", "y"),
    line(groups.map((g) => g.iso25), "iso 0.25 m", "#fbbf24", "y2", "dot"), line(groups.map((g) => g.iso50), "iso 0.5 m", "#fb923c", "y2", "dash"), line(groups.map((g) => g.iso100), "iso 1 m", "#4ade80", "y2"),
    line(groups.map((g) => g.ghost), "ghost", "#ff7ad9", "y3"),
  ];
  if (region) tr.push(line(groups.map((g) => g.goal), "Goal 1 %", "#e2e8f0", "y3", "dot"));
  Plotly.react("swPlot", tr, {
    ...plotBase(), margin: { l: 44, r: 10, t: 10, b: 34 }, legend: { orientation: "h", y: -0.12, font: { size: 10 } },
    grid: { rows: 3, columns: 1, subplots: [["xy"], ["xy2"], ["xy3"]], roworder: "top to bottom" },
    xaxis: { ...axisStyle(), title: { text: `${p.label}${p.unit ? " (" + p.unit + ")" : ""}`, font: { size: 10 } }, type: p.cat ? "category" : "linear" },
    yaxis: { ...axisStyle(), title: { text: "focus cm", font: { size: 10 } } }, yaxis2: { ...axisStyle(), title: { text: "isolation dB", font: { size: 10 } } },
    yaxis3: { ...axisStyle(), title: { text: region ? "ghost dB / Goal %" : "ghost dB", font: { size: 10 } } },
    shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, yref: "y2", y0: goal, y1: goal, line: { color: "#34d39988", dash: "dash", width: 1 } }],
  }, cfg);
  const errs = res.rows.filter((r) => r.error);
  $("#swTable").innerHTML = `<table class="data"><tr><th>${esc(p.label)}</th><th>ΔX cm</th><th>ΔY cm</th><th>ΔZ cm</th><th>iso .25</th><th>iso .5</th><th>iso 1</th><th>ghost</th>${region ? "<th>Goal 1</th>" : ""}</tr>
    ${groups.map((g) => `<tr><td>${p.cat ? esc(g.v) : fmt(g.v * (p.scale || 1), p.int ? 0 : 2)}</td><td>${fmt(g.dx * 100, 0)}</td><td>${fmt(g.dy * 100, 0)}</td><td>${fmt(g.dz * 100, 0)}</td><td>${fmt(g.iso25)}</td><td>${fmt(g.iso50)}</td><td>${fmt(g.iso100)}</td><td>${fmt(g.ghost)}</td>${region ? `<td>${fmt(g.goal, 0)}%</td>` : ""}</tr>`).join("")}</table>
    <div class="small" style="margin-top:6px">${region ? "Medians over talker positions on a 1 m grid at the talker's height." : "At the current talker position."} ${p.mc ? "Median of 5 error draws per value (errors not under test are set to zero)." : ""} ${errs.length ? `<br><span class="bad">${errs.length} skipped: ${esc(errs[0].error)}</span>` : ""}</div>`;
}

// ============================================================ Contribution
let contrib = null;
function initContrib() {
  $("#tab-contrib").innerHTML = `
    <div class="tabbar">${jobBar("ct", "Run mic contribution")}
      <label><input type="checkbox" id="ctRegion"> over the room (1 m grid)</label>
      <button id="ctSelect" disabled>Select the 4 least useful</button>
      <span class="small">Switches each mic off in turn: how much is lost without it?</span></div>
    <div class="two"><div id="ctPlot"></div><div id="ctTable"></div></div>`;
  $("#ctRun").onclick = () => {
    const s = store.state, idx = onIndex(s);
    const req = sceneRequest(s, { names: idx.map((i) => s.mics[i].name), region: $("#ctRegion").checked, region_step: 1.0, margin: 0.3, goal_db: s.goals.iso_db });
    startJob("ct", "contribution", req, (res) => { contrib = { res, idx }; renderContrib(); });
  };
  $("#ctSelect").onclick = () => {
    if (!contrib) return;
    const rows = contrib.res.rows.slice().sort((a, b) => (a.delta.iso100 ?? 0) - (b.delta.iso100 ?? 0)).slice(0, 4);
    store.setView({ selected: rows.map((r) => contrib.idx[r.index]) }, "select");
    toast("Selected in the mic table: switch them off there to check.", true);
  };
}

function renderContrib() {
  if (!contrib) return;
  const r = contrib.res;
  const rows = r.rows;
  $("#ctSelect").disabled = false;
  Plotly.react("ctPlot", [
    { type: "bar", x: rows.map((q) => q.name), y: rows.map((q) => q.delta.iso100), name: "isolation lost at 1 m (dB)", marker: { color: ACCENT } },
    { type: "bar", x: rows.map((q) => q.name), y: rows.map((q) => q.delta.iso50), name: "at 0.5 m (dB)", marker: { color: "#fb923c" } },
    { type: "scatter", mode: "markers", x: rows.map((q) => q.name), y: rows.map((q) => (q.without.dz != null && r.all.dz != null ? (q.without.dz - r.all.dz) * 100 : null)), name: "ΔZ grows by (cm)", yaxis: "y2", marker: { color: "#f472b6", size: 7, symbol: "diamond" } },
  ], {
    ...plotBase(), margin: { l: 40, r: 40, t: 10, b: 40 }, barmode: "group", legend: { orientation: "h", y: 1.1, font: { size: 10 } },
    xaxis: { ...axisStyle(), type: "category" }, yaxis: { ...axisStyle(), title: { text: "dB", font: { size: 10 } } },
    yaxis2: { ...axisStyle(), overlaying: "y", side: "right", title: { text: "cm", font: { size: 10 } }, showgrid: false },
  }, cfg);
  const verdict = (d) => (d == null ? "" : d > 0.4 ? '<span class="good">important</span>' : d > 0.1 ? "useful" : '<span class="meh">little effect</span>');
  $("#ctTable").innerHTML = `<div class="small" style="margin-bottom:4px">All ${rows.length} on: iso 1 m ${fmt(r.all.iso100)} dB, ΔX/ΔY/ΔZ ${fmt(r.all.dx * 100, 0)}/${fmt(r.all.dy * 100, 0)}/${fmt(r.all.dz * 100, 0)} cm${r.region ? ` (median over ${r.n_talkers} talker positions)` : ""}.</div>
    <table class="data"><tr><th>Without</th><th>iso .25</th><th>iso .5</th><th>iso 1</th><th>ΔX +cm</th><th>ΔZ +cm</th><th></th></tr>
    ${rows.map((q) => `<tr><td>${esc(q.name)}</td><td>${fmt(-q.delta.iso25, 2)}</td><td>${fmt(-q.delta.iso50, 2)}</td><td>${fmt(-q.delta.iso100, 2)}</td><td>${fmt((q.without.dx - r.all.dx) * 100, 0)}</td><td>${fmt((q.without.dz - r.all.dz) * 100, 0)}</td><td>${verdict(q.delta.iso100)}</td></tr>`).join("")}</table>
    <div class="small" style="margin-top:6px">Isolation columns: change in dB when that mic is off (negative = worse). Sorted from most to least important.</div>`;
}

// ================================================================= Compare
const SLOTS_KEY = "focussim.compare.v1";
let slots = {};
try { slots = JSON.parse(localStorage.getItem(SLOTS_KEY) || "{}"); } catch { slots = {}; }
let cmp = null;

function initCompare() {
  $("#tab-compare").innerHTML = `
    <div class="tabbar"><div id="cmpSlots" style="display:flex;gap:8px;flex-wrap:wrap"></div></div>
    <div class="tabbar">${jobBar("cmp", "Compare")}<label><input type="checkbox" id="cmpRegion" checked> over the room (1 m grid)</label>
      <span class="small">Each layout is scored with its own room, sources and beamformer.</span></div>
    <div class="two"><div id="cmpPlot"></div><div id="cmpTable"></div></div>`;
  renderSlots();
  $("#cmpSlots").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-slot]"); if (!b) return;
    const k = b.dataset.slot, a = b.dataset.a;
    if (a === "save") slots[k] = JSON.parse(JSON.stringify(store.state));
    else if (a === "load" && slots[k]) store.load(slots[k], "load");
    else if (a === "del") delete slots[k];
    localStorage.setItem(SLOTS_KEY, JSON.stringify(slots));
    renderSlots();
  });
  $("#cmpRun").onclick = () => {
    const keys = Object.keys(slots).sort();
    if (keys.length < 1) { toast("Save the current layout into slot A, change it, save it into B, then compare."); return; }
    const items = keys.map((k) => sceneRequest(normalize(slots[k])));
    startJob("cmp", "batch", { items, labels: keys, region: $("#cmpRegion").checked, region_step: 1.0, margin: 0.3, goal_db: store.state.goals.iso_db, ghost_step: 0.4 }, (res) => { cmp = res; renderCompare(); });
  };
}

function renderSlots() {
  $("#cmpSlots").innerHTML = ["A", "B", "C", "D"].map((k) => {
    const s = slots[k];
    return `<div class="card" style="margin:0;min-width:170px"><h4><span>Layout ${k}</span><span>
      <button class="small" data-slot="${k}" data-a="save">Save current</button>${s ? `<button class="small" data-slot="${k}" data-a="load">Load</button><button class="small" data-slot="${k}" data-a="del">✕</button>` : ""}</span></h4>
      <div class="small">${s ? `${esc(s.name)}<br>${s.mics.filter((m) => m.on).length} mics · ${s.room.W}×${s.room.L} m · ${s.bf.kind.toUpperCase()}` : "empty"}</div></div>`;
  }).join("");
}

function renderCompare() {
  if (!cmp) return;
  const rows = cmp.rows.map((r) => ({ label: r.label, v: rowVals(r, cmp.region), n: r.n_mics, err: r.error }));
  const keys = [["iso25", "iso 0.25 m"], ["iso50", "iso 0.5 m"], ["iso100", "iso 1 m"]];
  const colors = ["#38bdf8", "#f472b6", "#facc15", "#4ade80"];
  Plotly.react("cmpPlot", rows.filter((r) => r.v).map((r, i) => ({
    type: "bar", name: `Layout ${r.label}`, x: [...keys.map((k) => k[1]), "ΔX/10 cm", "ΔZ/10 cm"],
    y: [...keys.map(([k]) => r.v[k]), r.v.dx * 10, r.v.dz * 10], marker: { color: colors[i % 4] },
  })), { ...plotBase(), barmode: "group", margin: { l: 36, r: 8, t: 10, b: 30 }, legend: { orientation: "h", y: 1.12 }, xaxis: { ...axisStyle(), type: "category" }, yaxis: { ...axisStyle() },
    shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: store.state.goals.iso_db, y1: store.state.goals.iso_db, line: { color: "#34d39988", dash: "dash" } }] }, cfg);
  const m = (r, k, mul = 1, d = 1) => (r.v ? fmt(r.v[k] * mul, d) : "—");
  $("#cmpTable").innerHTML = `<table class="data"><tr><th>Layout</th><th>mics</th><th>iso .25</th><th>iso .5</th><th>iso 1</th><th>ΔX</th><th>ΔY</th><th>ΔZ cm</th><th>ghost</th>${cmp.region ? "<th>Goal 1</th>" : ""}</tr>
    ${rows.map((r) => r.err ? `<tr><td>${r.label}</td><td colspan="9" class="bad">${esc(r.err)}</td></tr>` : `<tr><td>${r.label}</td><td>${r.n}</td><td>${m(r, "iso25")}</td><td>${m(r, "iso50")}</td><td>${m(r, "iso100")}</td><td>${m(r, "dx", 100, 0)}</td><td>${m(r, "dy", 100, 0)}</td><td>${m(r, "dz", 100, 0)}</td><td>${m(r, "ghost")}</td>${cmp.region ? `<td>${m(r, "goal1_pct", 1, 0)}%</td>` : ""}</tr>`).join("")}</table>
    <div class="small" style="margin-top:6px">${cmp.region ? "Medians over talker positions on a 1 m grid." : "At each layout's talker position."}</div>`;
}

// ======================================================= results in a saved file
// simfile.js writes these into a saved simulation and puts them back on Open.
export function getResults() {
  const out = {};
  if (cov) out.coverage = cov;
  if (sweep) out.sweep = sweep;
  if (contrib) out.contribution = contrib;
  if (cmp) out.compare = { res: cmp, slots };
  return out;
}

export function setResults(r = {}) {
  for (const p of Object.keys(jobs)) if (jobs[p]) jobs[p].cancel();   // a run still going belongs to the old simulation
  const ok = (o, ...keys) => (o && keys.every((k) => o[k] != null) ? o : null);
  cov = ok(r.coverage, "res", "scene");
  sweep = ok(r.sweep, "key", "values", "res");
  if (sweep && !SWEEPS[sweep.key]) sweep = null;                     // made by a version with other sweeps
  contrib = ok(r.contribution, "res", "idx");
  cmp = r.compare && r.compare.res ? r.compare.res : null;
  if (r.compare && r.compare.slots) {
    slots = r.compare.slots;
    try { localStorage.setItem(SLOTS_KEY, JSON.stringify(slots)); } catch { /* storage off */ }
    renderSlots();
  }
  const clear = (plot, ...boxes) => { Plotly.purge(plot); boxes.forEach((b) => { $(`#${b}`).innerHTML = ""; }); };
  if (cov) renderCoverage(); else { clear("covPlot"); $("#covStale").textContent = ""; renderCoverage(); }
  if (sweep) renderSweep(); else clear("swPlot", "swTable");
  if (contrib) renderContrib(); else { clear("ctPlot", "ctTable"); $("#ctSelect").disabled = true; }
  if (cmp) renderCompare(); else clear("cmpPlot", "cmpTable");
  for (const p of ["cov", "sw", "ct", "cmp"]) { $(`#${p}Msg`).textContent = ""; $(`#${p}Bar`).style.width = "0"; }
}

export function renderTabsAfterChange() {
  if (store.view.tool === "coverage") renderCoverage();
}

export { WALL_NAME };
