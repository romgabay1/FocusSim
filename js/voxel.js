// The floating 3D Voxel window: the focus as a 3-D volume around the talker.
import { store } from "./state.js";
import { sceneRequest, micPos } from "./geometry.js";
import { api } from "./api.js";
import { HEAT_SCALE, TALKER } from "./colors.js";

const $ = (s) => document.getElementById(s);
let open = false, ctrl = null, timer = null;

export function initVoxel() {
  const win = $("voxelWin");
  $("btnVoxel").onclick = () => { open = !open; win.classList.toggle("hidden", !open); $("btnVoxel").classList.toggle("on", open); if (open) run(); };
  $("voxClose").onclick = () => { open = false; win.classList.add("hidden"); $("btnVoxel").classList.remove("on"); };
  $("voxRun").onclick = run;
  for (const id of ["voxThr", "voxSpan", "voxRes"]) $(id).onchange = run;
  // drag by the header
  const head = win.querySelector(".float-head");
  head.addEventListener("mousedown", (e) => {
    if (e.target.tagName === "BUTTON") return;
    const r = win.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const mv = (ev) => { win.style.left = ev.clientX - dx + "px"; win.style.top = Math.max(0, ev.clientY - dy) + "px"; win.style.right = "auto"; };
    const up = () => { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", mv); window.addEventListener("mouseup", up);
  });
}

// Called after every committed change (debounced)
export function voxelChanged() {
  if (!open) return;
  clearTimeout(timer);
  timer = setTimeout(run, 400);
}

async function run() {
  if (!open) return;
  const s = store.state;
  const req = sceneRequest(s, { span: +$("voxSpan").value || 3, res: +$("voxRes").value || 25, threshold_db: +$("voxThr").value || 3 });
  if (ctrl) ctrl.abort();
  ctrl = new AbortController();
  $("voxStat").textContent = "computing…";
  try {
    const v = await api.voxels(req, ctrl.signal);
    show(v);
  } catch (e) {
    if (e.name === "AbortError") return;
    $("voxStat").textContent = "error";
    $("voxInfo").textContent = e.message;
  }
}

function show(v) {
  const s = store.state;
  const nx = v.x.length, ny = v.y.length, nz = v.z.length;
  const X = [], Y = [], Z = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) { X.push(v.x[i]); Y.push(v.y[j]); Z.push(v.z[k]); }
  const thr = v.threshold_db;
  const traces = [{
    type: "isosurface", x: X, y: Y, z: Z, value: v.db, isomin: thr, isomax: 1, surface: { count: 3 },
    colorscale: HEAT_SCALE, cmin: Math.min(thr * 2, -6), cmax: 0, opacity: 0.55, showscale: false, caps: { x: { show: false }, y: { show: false }, z: { show: false } },
    hoverinfo: "skip",
  }];
  if (v.box) {
    const [a, b] = [v.box.lo, v.box.hi];
    const c = [[a[0], a[1], a[2]], [b[0], a[1], a[2]], [b[0], b[1], a[2]], [a[0], b[1], a[2]], [a[0], a[1], b[2]], [b[0], a[1], b[2]], [b[0], b[1], b[2]], [a[0], b[1], b[2]]];
    const e = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    const x = [], y = [], z = [];
    e.forEach(([i, j]) => { x.push(c[i][0], c[j][0], null); y.push(c[i][1], c[j][1], null); z.push(c[i][2], c[j][2], null); });
    traces.push({ type: "scatter3d", mode: "lines", x, y, z, line: { color: "#ffffffaa", width: 2 }, hoverinfo: "skip" });
  }
  const t = s.talker;
  traces.push({ type: "scatter3d", mode: "markers", x: [t[0]], y: [t[1]], z: [t[2]], marker: { size: 5, symbol: "diamond", color: TALKER }, hoverinfo: "skip" });
  const inside = s.mics.filter((m) => m.on).map((m) => micPos(m, s.room)).filter((p) => p.every((q, k) => q >= v[["x", "y", "z"][k]][0] && q <= v[["x", "y", "z"][k]].slice(-1)[0]));
  if (inside.length) traces.push({ type: "scatter3d", mode: "markers", x: inside.map((p) => p[0]), y: inside.map((p) => p[1]), z: inside.map((p) => p[2]), marker: { size: 4, color: "#38bdf8" }, hoverinfo: "skip" });
  const ax = (r) => ({ range: r, backgroundcolor: "#0b1017", gridcolor: "#1e2a3a", showbackground: true, color: "#8ea3c0", tickfont: { size: 9 } });
  Plotly.react("voxPlot", traces, {
    paper_bgcolor: "rgba(0,0,0,0)", margin: { l: 0, r: 0, t: 0, b: 0 }, showlegend: false, uirevision: "vox",
    scene: { xaxis: ax([v.x[0], v.x[nx - 1]]), yaxis: ax([v.y[0], v.y[ny - 1]]), zaxis: ax([v.z[0], v.z[nz - 1]]), aspectmode: "data" },
    font: { color: "#c9d3e0" },
  }, { displaylogo: false, responsive: true });
  $("voxStat").textContent = `${v.n_vox} voxels · ${v.ms} ms`;
  const b = v.box;
  $("voxInfo").innerHTML = b
    ? `Above ${thr} dB, connected to the talker: box Δ = <b>${(b.size[0] * 100).toFixed(0)} × ${(b.size[1] * 100).toFixed(0)} × ${(b.size[2] * 100).toFixed(0)} cm</b> (voxel size ${v.step.map((q) => (q * 100).toFixed(0)).join(" × ")} cm), volume ${(v.volume_m3 * 1000).toFixed(0)} L. The cuts in the right panel give interpolated widths.`
    : "Nothing above the threshold around the talker.";
}
