// The 3-D room: walls, profiles, mics, Pi units, cables, camera, talker,
// interferers and heat slices through the talker.
import { store } from "./state.js";
import { micPos, unitPos, cableLen, CABLE_LIMIT, reflectionPoint, WALL_NAME, isWall } from "./geometry.js";
import { HEAT_SCALE, unitColor, indexColor, OFF, TALKER, INTERF } from "./colors.js";

const EL = "view3d";
let inited = false;
const CAMS = {
  reset: { eye: { x: -1.25, y: -1.55, z: 1.0 }, up: { x: 0, y: 0, z: 1 }, center: { x: 0, y: 0, z: -0.15 } },
  top: { eye: { x: 0, y: 0, z: 2.3 }, up: { x: 0, y: 1, z: 0 }, center: { x: 0, y: 0, z: 0 } },
  xz: { eye: { x: 0, y: -2.4, z: 0.15 }, up: { x: 0, y: 0, z: 1 }, center: { x: 0, y: 0, z: 0 } },
  yz: { eye: { x: 2.4, y: 0, z: 0.15 }, up: { x: 0, y: 0, z: 1 }, center: { x: 0, y: 0, z: 0 } },
};

export function setCamera(kind) {
  if (!inited) return;
  Plotly.relayout(EL, { "scene.camera": CAMS[kind] || CAMS.reset });
}

function lines(segs) {   // [[p, q], ...] -> x, y, z arrays with gaps
  const x = [], y = [], z = [];
  for (const s of segs) { for (const p of s) { x.push(p[0]); y.push(p[1]); z.push(p[2]); } x.push(null); y.push(null); z.push(null); }
  return { x, y, z };
}

function rot(yawDeg, pitchDeg, u, v) {   // camera ray for image-plane offsets (u, v) in radians
  const yaw = (yawDeg * Math.PI) / 180, pitch = (pitchDeg * Math.PI) / 180;
  const f = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)];
  const r = [Math.sin(yaw), -Math.cos(yaw), 0];
  const up = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const d = [0, 1, 2].map((k) => f[k] + Math.tan(u) * r[k] + Math.tan(v) * up[k]);
  const n = Math.hypot(...d);
  return d.map((k) => k / n);
}

export function draw3d() {
  const s = store.state, v = store.view, room = s.room, res = store._result;
  const W = room.W, L = room.L, H = room.H;
  const traces = [];
  // room
  if (v.showRoom) {
    const c = [[0, 0, 0], [W, 0, 0], [W, L, 0], [0, L, 0], [0, 0, H], [W, 0, H], [W, L, H], [0, L, H]];
    const e = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    traces.push({ type: "scatter3d", mode: "lines", ...lines(e.map(([a, b]) => [c[a], c[b]])), line: { color: "#4a6080", width: 3 }, hoverinfo: "skip" });
    traces.push({ type: "mesh3d", x: [0, W, W, 0], y: [0, 0, L, L], z: [0, 0, 0, 0], i: [0, 0], j: [1, 2], k: [2, 3], color: "#1a2433", opacity: 0.55, hoverinfo: "skip", flatshading: true });
    const lbl = [[W / 2, -0.25, 0, "A"], [W + 0.25, L / 2, 0, "B"], [W / 2, L + 0.25, 0, "C"], [-0.25, L / 2, 0, "D"]];
    traces.push({ type: "scatter3d", mode: "text", x: lbl.map((q) => q[0]), y: lbl.map((q) => q[1]), z: lbl.map((q) => q[2]), text: lbl.map((q) => q[3]), textfont: { color: "#8ea3c0", size: 13 }, hoverinfo: "skip" });
  }
  // heat slices
  const key = `${W},${L},${H}`;
  if (res && res.slices && res._room === key && v.slices3d !== "none") {
    const rng = v.dbRange || 20;
    const S = res.slices, at = S.at;
    const surf = (x, y, z, c) => ({ type: "surface", x, y, z, surfacecolor: c, colorscale: HEAT_SCALE, cmin: -rng, cmax: 0, showscale: false, opacity: 0.88, hoverinfo: "skip", lighting: { ambient: 1, diffuse: 0, specular: 0 } });
    const xy = S.xy;
    traces.push(surf(xy.u, xy.v, xy.v.map(() => xy.u.map(() => at[2])), xy.db));
    if (v.slices3d === "all") {
      const xz = S.xz;
      traces.push(surf(xz.v.map(() => xz.u), xz.v.map(() => xz.u.map(() => at[1])), xz.v.map((z) => xz.u.map(() => z)), xz.db));
      const yz = S.yz;
      traces.push(surf(yz.v.map(() => yz.u.map(() => at[0])), yz.v.map(() => yz.u), yz.v.map((z) => yz.u.map(() => z)), yz.db));
    }
  }
  const pos = s.mics.map((m) => micPos(m, room));
  // profiles
  const prof = (s.profiles || []).map((p) => {
    const hs = s.mics.filter((m) => m.wall === p.wall).map((m) => m.h);
    const h = (hs.length ? Math.max(...hs) : 2.4) + 0.06;
    return [micPos({ wall: p.wall, along: p.a, h, off: 0.01 }, room), micPos({ wall: p.wall, along: p.b, h, off: 0.01 }, room)];
  });
  if (prof.length) traces.push({ type: "scatter3d", mode: "lines", ...lines(prof), line: { color: "#9fb3cf", width: 7 }, hoverinfo: "skip" });
  // cables
  if (v.showCables) {
    const ok = [], bad = [];
    s.mics.forEach((m, i) => {
      if (!m.on) return;
      const u = s.units.find((q) => q.name === m.unit); if (!u) return;
      const a = unitPos(u, room), b = pos[i];
      const path = [[a, [b[0], a[1], a[2]]], [[b[0], a[1], a[2]], [b[0], b[1], a[2]]], [[b[0], b[1], a[2]], b]];
      (cableLen(m, s.units, room) > CABLE_LIMIT ? bad : ok).push(...path);
    });
    if (ok.length) traces.push({ type: "scatter3d", mode: "lines", ...lines(ok), line: { color: "#7aa2c8", width: 2 }, hoverinfo: "skip", opacity: 0.6 });
    if (bad.length) traces.push({ type: "scatter3d", mode: "lines", ...lines(bad), line: { color: "#f87171", width: 3 }, hoverinfo: "skip" });
  }
  // paths
  if (v.paths !== "off") {
    const t = s.talker;
    traces.push({ type: "scatter3d", mode: "lines", ...lines(s.mics.map((m, i) => (m.on ? [t, pos[i]] : null)).filter(Boolean)), line: { color: "#22ff9a", width: 1.5 }, opacity: 0.45, hoverinfo: "skip" });
    if (v.paths === "first") {
      const segs = [];
      s.mics.forEach((m, i) => {
        if (!m.on) return;
        for (const w of ["x0", "x1", "y0", "y1", "floor", "ceil"]) { const q = reflectionPoint(t, pos[i], room, w); if (q) segs.push([t, q], [q, pos[i]]); }
      });
      traces.push({ type: "scatter3d", mode: "lines", ...lines(segs), line: { color: "#facc15", width: 1 }, opacity: 0.25, hoverinfo: "skip" });
    }
  }
  // camera
  if (v.showCamera && s.camera.on) {
    const c = s.camera, hf = ((c.hfov || 65) * Math.PI) / 360, vf = ((c.vfov || 40) * Math.PI) / 360, R = (c.range || [0.5, 4])[1];
    const corners = [[-hf, -vf], [hf, -vf], [hf, vf], [-hf, vf]].map(([u, w]) => rot(c.yaw, c.pitch, u, w).map((d, k) => c.pos[k] + d * R));
    const segs = corners.map((p) => [c.pos, p]).concat(corners.map((p, i) => [p, corners[(i + 1) % 4]]));
    traces.push({ type: "scatter3d", mode: "lines", ...lines(segs), line: { color: "#4fd1ff", width: 2, dash: "dash" }, opacity: 0.5, hoverinfo: "skip" });
    traces.push({ type: "scatter3d", mode: "markers+text", x: [c.pos[0]], y: [c.pos[1]], z: [c.pos[2]], text: ["D415"], textposition: "top center", textfont: { color: "#4fd1ff", size: 10 }, marker: { size: 5, color: "#4fd1ff", symbol: "square" }, hovertemplate: "Camera D415<extra></extra>" });
  }
  // units
  if (s.units.length) {
    const up = s.units.map((u) => unitPos(u, room));
    traces.push({ type: "scatter3d", mode: "markers+text", x: up.map((p) => p[0]), y: up.map((p) => p[1]), z: up.map((p) => p[2]), text: s.units.map((u) => "Pi " + u.name), textposition: "bottom center", textfont: { size: 10, color: "#cbd5e1" },
      marker: { size: 6, symbol: "square", color: s.units.map((u) => unitColor(u.name, s.units)), line: { color: "#000", width: 1 } }, hovertemplate: "%{text}<extra></extra>" });
  }
  // mics
  const sel = new Set(v.selected);
  traces.push({
    type: "scatter3d", mode: v.labels === "off" ? "markers" : "markers+text",
    x: pos.map((p) => p[0]), y: pos.map((p) => p[1]), z: pos.map((p) => p[2]),
    text: s.mics.map((m) => (v.labels === "full" ? `${m.name} ${(m.h * 100).toFixed(0)}` : m.name)),
    textposition: "top center", textfont: { size: 10, color: s.mics.map((m) => (m.on ? "#dfe8f3" : "#5b6270")) },
    customdata: s.mics.map((m, i) => [i, isWall(m.wall) ? WALL_NAME[m.wall] : m.wall, m.unit, m.input]),
    marker: { size: s.mics.map((m, i) => (sel.has(i) ? 8 : 5.5)), color: s.mics.map((m, i) => (!m.on ? OFF : v.colorBy === "index" ? indexColor(i, s.mics.length) : unitColor(m.unit, s.units))),
      line: { color: s.mics.map((m, i) => (sel.has(i) ? "#ffffff" : "#000000")), width: 1 } },
    hovertemplate: "%{text}<br>wall %{customdata[1]} · unit %{customdata[2]} in %{customdata[3]}<br>(%{x:.2f}, %{y:.2f}, %{z:.2f})<extra></extra>",
    name: "mics",
  });
  // talker, interferers, ghost
  const t = s.talker;
  traces.push({ type: "scatter3d", mode: "lines", x: [t[0], t[0]], y: [t[1], t[1]], z: [0, t[2]], line: { color: TALKER, width: 2, dash: "dot" }, hoverinfo: "skip" });
  traces.push({ type: "scatter3d", mode: "markers", x: [t[0]], y: [t[1]], z: [t[2]], marker: { size: 9, symbol: "diamond", color: TALKER, line: { color: "#000", width: 1 } }, hovertemplate: "Talker (%{x:.2f}, %{y:.2f}, %{z:.2f})<br>drag to move · Shift-drag for height<extra></extra>" });
  const iq = s.interferers.filter((q) => q.on);
  if (iq.length) traces.push({ type: "scatter3d", mode: "markers", x: iq.map((q) => q.pos[0]), y: iq.map((q) => q.pos[1]), z: iq.map((q) => q.pos[2]), marker: { size: 6, symbol: "x", color: INTERF }, hovertemplate: "Interferer (%{x:.2f}, %{y:.2f}, %{z:.2f})<extra></extra>" });
  if (res && res.focus && res.focus.ghost_at && res._room === key) {
    const g = res.focus.ghost_at;
    traces.push({ type: "scatter3d", mode: "markers+text", x: [g[0]], y: [g[1]], z: [g[2]], text: [`ghost ${res.focus.ghost_db.toFixed(1)} dB`], textposition: "top center", textfont: { color: "#ff7ad9", size: 10 }, marker: { size: 6, symbol: "circle-open", color: "#ff7ad9" }, hoverinfo: "skip" });
  }
  const ax = (title, r) => ({ title: { text: title, font: { size: 11 } }, range: r, backgroundcolor: "#0b1017", gridcolor: "#1e2a3a", zerolinecolor: "#2a3a50", showbackground: true, color: "#8ea3c0", tickfont: { size: 9 } });
  const layout = {
    paper_bgcolor: "rgba(0,0,0,0)", margin: { l: 0, r: 0, t: 0, b: 0 }, showlegend: false,
    uirevision: key,
    scene: {
      xaxis: ax("x (m)", [-0.35, W + 0.35]), yaxis: ax("y (m)", [-0.35, L + 0.35]), zaxis: ax("z (m)", [0, H + 0.1]),
      aspectmode: "data", uirevision: key,
      camera: inited ? undefined : CAMS.reset,
    },
    font: { color: "#c9d3e0", family: "Inter, system-ui, sans-serif" },
  };
  if (inited) delete layout.scene.camera;
  Plotly.react(EL, traces, layout, { displaylogo: false, responsive: true, modeBarButtonsToRemove: ["toImage", "resetCameraLastSave3d"] });
  if (!inited) {
    inited = true;
    document.getElementById(EL).on("plotly_click", (ev) => {
      const p = ev.points && ev.points[0];
      if (!p || p.data.name !== "mics") return;
      const i = p.customdata[0];
      const shift = ev.event && (ev.event.shiftKey || ev.event.metaKey);
      const sel = new Set(shift ? store.view.selected : []);
      sel.has(i) ? sel.delete(i) : sel.add(i);
      store.setView({ selected: [...sel] }, "select");
    });
  }
}

export function resize3d() { if (inited) Plotly.Plots.resize(EL); }

// ------------------------------------------------------ drag the talker in 3-D
// Plotly has no point dragging in 3-D, so this projects with the scene's own
// camera (the same maths Plotly uses for hover labels): data * dataScale, then
// projection * view * model. A plain drag slides the talker over the floor at
// its height; Shift-drag raises or lowers it. The camera does not turn meanwhile.
const GRAB_PX = 14;
let tdrag = null;

function sceneGL() {
  const gd = document.getElementById(EL);
  const sc = gd && gd._fullLayout && gd._fullLayout.scene && gd._fullLayout.scene._scene;
  return sc && sc.glplot && sc.glplot.cameraParams && sc.dataScale ? sc : null;
}

function mat(sc) {   // column-major 4x4: projection * view * model
  const { projection: P, view: V, model: M } = sc.glplot.cameraParams;
  const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
  return mul(P, mul(V, M));
}

function frame(sc) { const r = sc.container.getBoundingClientRect(); return { r, M: mat(sc), d: sc.dataScale }; }

function toScreen(f, p) {
  const s = [p[0] * f.d[0], p[1] * f.d[1], p[2] * f.d[2], 1];
  const v = [0, 1, 2, 3].map((i) => f.M[i] * s[0] + f.M[4 + i] * s[1] + f.M[8 + i] * s[2] + f.M[12 + i]);
  if (v[3] <= 0) return null;   // behind the eye
  return [(0.5 + (0.5 * v[0]) / v[3]) * f.r.width, (0.5 - (0.5 * v[1]) / v[3]) * f.r.height];
}

// the screen point (px, py) relative to the scene, as clip-space rows a (for x) and b (for y)
function rows(f, px, py) {
  const u = (2 * px) / f.r.width - 1, w = 1 - (2 * py) / f.r.height, M = f.M;
  const a = [0, 1, 2, 3].map((j) => M[j * 4] - u * M[j * 4 + 3]);
  const b = [0, 1, 2, 3].map((j) => M[j * 4 + 1] - w * M[j * 4 + 3]);
  return { a, b };
}

function onFloor(f, px, py, z) {   // where the mouse ray meets the plane at height z
  const { a, b } = rows(f, px, py), d = f.d;
  const a0 = a[0] * d[0], a1 = a[1] * d[1], ar = -(a[2] * d[2] * z + a[3]);
  const b0 = b[0] * d[0], b1 = b[1] * d[1], br = -(b[2] * d[2] * z + b[3]);
  const det = a0 * b1 - a1 * b0;
  if (Math.abs(det) < 1e-9) return null;   // looking along the floor
  return [(ar * b1 - a1 * br) / det, (a0 * br - ar * b0) / det];
}

function onPole(f, px, py, x, y) {   // the height on the vertical line through (x, y) under the mouse
  const { a, b } = rows(f, px, py), d = f.d;
  const pick = Math.abs(b[2]) >= Math.abs(a[2]) ? b : a;   // the better-conditioned screen axis
  if (Math.abs(pick[2] * d[2]) < 1e-9) return null;   // looking straight down
  return -(pick[0] * d[0] * x + pick[1] * d[1] * y + pick[3]) / (pick[2] * d[2]);
}

function local3(f, e) { return [e.clientX - f.r.left, e.clientY - f.r.top]; }

function nearTalker(e) {
  const sc = sceneGL(); if (!sc) return null;
  const f = frame(sc), q = toScreen(f, store.state.talker); if (!q) return null;
  const [px, py] = local3(f, e);
  return Math.hypot(q[0] - px, q[1] - py) <= GRAB_PX ? f : null;
}

export function initTalkerDrag3d() {
  const gd = document.getElementById(EL);
  const stop = (e) => { e.stopPropagation(); e.preventDefault(); };
  gd.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || !inited) return;
    const f = nearTalker(e); if (!f) return;
    stop(e);
    const [px, py] = local3(f, e);
    tdrag = { x0: px, y0: py, moved: false, height: e.shiftKey };
    gd.style.cursor = "grabbing";
    Plotly.Fx.unhover(gd);
  }, true);
  window.addEventListener("mousemove", (e) => {
    if (!tdrag) {
      // hover feedback; leave the cursor alone while Plotly is turning the camera
      if (inited && !e.buttons && gd.contains(e.target)) gd.style.cursor = nearTalker(e) ? "grab" : "";
      return;
    }
    stop(e);
    const sc = sceneGL(); if (!sc) return;
    const f = frame(sc), [px, py] = local3(f, e);
    if (!tdrag.moved && Math.hypot(px - tdrag.x0, py - tdrag.y0) < 3) return;
    if (!tdrag.moved) { tdrag.moved = true; store.beginDrag(); }
    const room = store.state.room, t = store.state.talker;
    if (tdrag.height || e.shiftKey) {
      const z = onPole(f, px, py, t[0], t[1]); if (z == null || !isFinite(z)) return;
      store.mutate((s) => { s.talker[2] = round2(clampN(z, 0.1, room.H - 0.05)); }, "drag:talker", { live: true });
    } else {
      const p = onFloor(f, px, py, t[2]); if (!p || !isFinite(p[0]) || !isFinite(p[1])) return;
      store.mutate((s) => { s.talker[0] = round2(clampN(p[0], 0, room.W)); s.talker[1] = round2(clampN(p[1], 0, room.L)); }, "drag:talker", { live: true });
    }
  }, true);
  window.addEventListener("mouseup", (e) => {
    if (!tdrag) return;
    stop(e);
    const d = tdrag; tdrag = null;
    gd.style.cursor = "";
    if (d.moved) store.endDrag("drag:talker");
  }, true);
}

const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round2 = (v) => Math.round(v * 100) / 100;

// for tests: where the talker is drawn, in page pixels
export function talkerScreen() {
  const sc = sceneGL(); if (!sc) return null;
  const f = frame(sc), q = toScreen(f, store.state.talker);
  return q && { x: f.r.left + q[0], y: f.r.top + q[1] };
}
