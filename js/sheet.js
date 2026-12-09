// Installation sheet (printable) and exports: CSV, Pi config JSON, MIC_POSITIONS.
import { store } from "./state.js";
import { WALLS, WALL_NAME, micPos, unitPos, wallLen, isWall, splitter, cableLen, checkRules, freqList, betas, BOLT_ABOVE_CAPSULE, CABLE_LIMIT, round } from "./geometry.js";
import { unitColor } from "./colors.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const cm = (m) => (m * 100).toFixed(1).replace(/\.0$/, "");

// Seen from inside the room, facing the wall: where does the tape start?
// A (y=0) and B (x=W): the measuring corner is on your right; C and D: on your left.
const VIEW = {
  y0: { from: "A–D", other: "A–B", flip: true },
  x1: { from: "A–B", other: "B–C", flip: true },
  y1: { from: "C–D", other: "B–C", flip: false },
  x0: { from: "A–D", other: "C–D", flip: false },
};
export const cornerOf = (wall) => VIEW[wall]?.from;

function wallSvg(s, wall) {
  const room = s.room, len = wallLen(room, wall), H = room.H, v = VIEW[wall];
  const sc = Math.min(940 / len, 230 / H), pad = 40;
  const Wpx = len * sc, Hpx = H * sc;
  const X = (along) => pad + (v.flip ? len - along : along) * sc;
  const Y = (z) => 20 + (H - z) * sc;
  const mics = s.mics.map((m, i) => ({ m, i })).filter(({ m }) => m.wall === wall);
  let g = `<rect x="${pad}" y="20" width="${Wpx}" height="${Hpx}" fill="#f6f7f9" stroke="#333" stroke-width="1.2"/>`;
  g += `<text x="${pad}" y="${Hpx + 36}" font-size="10" text-anchor="start">corner ${v.flip ? v.other : v.from}</text>`;
  g += `<text x="${pad + Wpx}" y="${Hpx + 36}" font-size="10" text-anchor="end">corner ${v.flip ? v.from : v.other}</text>`;
  g += `<text x="${pad - 6}" y="${Y(H) + 4}" font-size="9" text-anchor="end">${cm(H)}</text><text x="${pad - 6}" y="${Y(0)}" font-size="9" text-anchor="end">0</text>`;
  for (const p of (s.profiles || []).filter((q) => q.wall === wall)) {
    const hs = mics.map(({ m }) => m.h); const zb = (hs.length ? Math.max(...hs) : 2.4) + BOLT_ABOVE_CAPSULE;
    g += `<rect x="${Math.min(X(p.a), X(p.b))}" y="${Y(zb) - 3}" width="${Math.abs(X(p.b) - X(p.a))}" height="6" fill="#9aa5b4" stroke="#555" stroke-width=".5"/>`;
  }
  // tape line from the measuring corner
  const tapeY = Hpx + 22, x0 = X(0);
  g += `<line x1="${pad}" y1="${tapeY}" x2="${pad + Wpx}" y2="${tapeY}" stroke="#aaa" stroke-width=".6"/>`;
  mics.sort((a, b) => a.m.along - b.m.along).forEach(({ m }, k) => {
    const x = X(m.along), yc = Y(m.h), yb = Y(m.h + BOLT_ABOVE_CAPSULE);
    const bw = Math.max(6, 0.077 * sc), bh = Math.max(5, 0.057 * sc);
    const col = m.on ? unitColor(m.unit, s.units) : "#bbb";
    g += `<rect x="${x - bw / 2}" y="${yb}" width="${bw}" height="${bh}" fill="${col}" stroke="#222" stroke-width=".6" opacity="${m.on ? 1 : 0.5}"/>`;
    g += `<circle cx="${x}" cy="${yc}" r="1.6" fill="#000"/>`;
    g += `<text x="${x}" y="${yb - 4 - (k % 2) * 10}" font-size="9" text-anchor="middle" font-weight="600">${esc(m.name)}${m.on ? "" : " (off)"}</text>`;
    g += `<line x1="${x}" y1="${yc + 2}" x2="${x}" y2="${tapeY}" stroke="#bbb" stroke-dasharray="2,2" stroke-width=".6"/>`;
    g += `<text x="${x}" y="${tapeY - 3 - (k % 2) * 9}" font-size="8.5" text-anchor="middle">${cm(m.along)}</text>`;
  });
  g += `<text x="${x0 + (v.flip ? -4 : 4)}" y="${tapeY + 11}" font-size="8.5" text-anchor="${v.flip ? "end" : "start"}" fill="#555">tape from corner ${v.from} (cm) →</text>`;
  return `<svg width="${Wpx + 2 * pad}" height="${Hpx + 46}" viewBox="0 0 ${Wpx + 2 * pad} ${Hpx + 46}">${g}</svg>`;
}

export function sheetHtml() {
  const s = store.state, room = s.room;
  const rules = checkRules(s);
  const date = new Date().toISOString().slice(0, 10);
  const on = s.mics.filter((m) => m.on);
  const walls = WALLS.filter((w) => s.mics.some((m) => m.wall === w));
  const other = s.mics.filter((m) => !isWall(m.wall));
  const row = (m) => {
    const p = micPos(m, room), c = cableLen(m, s.units, room);
    return `<tr${m.on ? "" : ' style="color:#999"'}><td><b>${esc(m.name)}</b></td><td>${isWall(m.wall) ? `${WALL_NAME[m.wall]}` : WALL_NAME[m.wall]}</td>
      <td>${isWall(m.wall) ? `${cm(m.along)} from ${cornerOf(m.wall)}` : `x ${cm(p[0])}, y ${cm(p[1])}`}</td>
      <td>${cm(m.h + BOLT_ABOVE_CAPSULE)}</td><td>${cm(room.H - m.h - BOLT_ABOVE_CAPSULE)}</td><td>${cm(m.h)}</td>
      <td>${esc(m.unit)}</td><td>${m.input || ""}</td><td>${splitter(m.input)}</td>
      <td${c > CABLE_LIMIT ? ' style="color:#b91c1c;font-weight:600"' : ""}>${c != null ? c.toFixed(2) : ""}</td><td>${m.on ? "✔" : "off"}</td><td style="width:40px"></td></tr>`;
  };
  const head = `<tr><th>Mic</th><th>Wall</th><th>Tape (cm)</th><th>Bolt height (cm)</th><th>Bolt below ceiling</th><th>Capsule height</th><th>Pi unit</th><th>Input</th><th>Splitter</th><th>Cable (m)</th><th>On</th><th>✓ done</th></tr>`;
  const units = s.units.map((u) => {
    const p = unitPos(u, room); const n = on.filter((m) => m.unit === u.name).length;
    return `<tr><td><b>${esc(u.name)}</b></td><td>${WALL_NAME[u.wall] || u.wall}</td><td>${cm(u.along)} from ${cornerOf(u.wall) || "—"}</td><td>${cm(u.h)}</td><td>${n} / 8</td><td>(${p.map((q) => q.toFixed(2)).join(", ")})</td></tr>`;
  }).join("");
  const c = s.camera;
  return `<div class="sheet">
    <h1>AUDIO FOCUS — installation sheet</h1>
    <div class="meta">${esc(s.name)} · ${date} · room ${room.W} × ${room.L} × ${room.H} m (W × L × H) · ${on.length} of ${s.mics.length} mics on · generated by FocusSim</div>
    <div class="meta">Walls: A = y 0 (with the door/camera side as you set it), B = x ${room.W}, C = y ${room.L}, D = x 0. Corner A–D is the origin (0, 0). Heights from the floor. The bolt is 5.7 cm above the capsule.</div>
    ${rules.list.length ? `<div class="warnbox" style="margin-top:8px"><b>Check before mounting:</b><ul>${rules.list.slice(0, 12).map((r) => `<li>${r.level === "err" ? "✘" : "⚠"} ${esc(r.text)}</li>`).join("")}</ul></div>` : ""}
    ${walls.map((w) => `<div class="wall"><h2>Wall ${WALL_NAME[w]} — ${wallLen(room, w).toFixed(2)} m, seen from inside the room${(s.profiles || []).filter((q) => q.wall === w).map((q) => ` · profile ${cm(q.a)}–${cm(q.b)} cm from corner ${cornerOf(w)}`).join("")}</h2>${wallSvg(s, w)}
      <table>${head}${s.mics.filter((m) => m.wall === w).sort((a, b) => a.along - b.along).map(row).join("")}</table></div>`).join("")}
    ${other.length ? `<div class="wall"><h2>Ceiling / free-standing</h2><table>${head}${other.map(row).join("")}</table></div>` : ""}
    <h2>Pi units</h2><table><tr><th>Unit</th><th>Wall</th><th>Position</th><th>Height (cm)</th><th>Inputs used</th><th>x, y, z (m)</th></tr>${units}</table>
    <h2>Camera (RealSense D415)</h2>
    <div class="meta">${c.on ? `At (${c.pos.map((q) => q.toFixed(2)).join(", ")}) m, yaw ${c.yaw}° (90° = looking along +y from wall A), pitch ${c.pitch}°. FOV 65° × 40°, depth 0.5–4 m. Record the as-built pose: the camera → array transform (R, T) depends on it.` : "Not placed."}</div>
    <h2>Checklist</h2>
    <ul>
      <li>☐ Each box: 3×AA fresh, switch on, label with name + unit/input (e.g. "${esc(on[0]?.name || "Rx1")} · ${esc(on[0]?.unit || "A")}${on[0]?.input || 1}").</li>
      <li>☐ Profiles level; tape every box from the named corner and its bolt height; write the as-built numbers in this sheet and back into FocusSim (XYZ mode).</li>
      <li>☐ Cables ≤ 3 m, splitter L = odd input, R = even input; no cable strained around corners.</li>
      <li>☐ Gain trimmer: same setting on all boxes; no clipping on a loud clap.</li>
      <li>☐ Tap test: tap each box and confirm the right channel moves on the Waveform Lab (channel order shifts after restarts — check every time).</li>
      <li>☐ 1 kHz calibration: speaker about 1 m below the array centre; save per-channel phase and SNR.</li>
      <li>☐ Measure RT60 (clap / phone app) and enter it under Room &amp; acoustics.</li>
      <li>☐ Sync check (Goal 2): 1 kHz tone split to all inputs; phase spread &lt; 10° rms within a unit and across units.</li>
    </ul></div>`;
}

export function initSheet(toast) {
  $("#tab-sheet").innerHTML = `
    <div class="tabbar"><button id="shPrint" class="accent">Print / PDF</button><button id="shCsv">CSV</button><button id="shPi">Pi config JSON</button><button id="shSnippet">MIC_POSITIONS</button>
      <span class="small">The Pi config is the format the Pi dashboards read (config/*.json). Load it into a <b>copy</b> of the dashboard first.</span></div>
    <div id="sheetBody"></div>`;
  $("#shPrint").onclick = () => { $("#printArea").innerHTML = sheetHtml(); window.print(); };
  $("#shCsv").onclick = () => download(`${fname()}_mics.csv`, csv(), "text/csv");
  $("#shPi").onclick = () => download(`${fname()}_pi_config.json`, JSON.stringify(piConfig(), null, 2), "application/json");
  $("#shSnippet").onclick = async () => {
    const t = snippet();
    try { await navigator.clipboard.writeText(t); toast("MIC_POSITIONS copied to the clipboard.", true); } catch { download(`${fname()}_mic_positions.py`, t, "text/x-python"); }
  };
}

export function renderSheet() {
  if (store.view.tool !== "sheet") return;
  $("#sheetBody").innerHTML = sheetHtml();
}

const fname = () => (store.state.name || "focussim").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60);

export function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function csv() {
  const s = store.state, room = s.room;
  const lines = [["name", "on", "wall", "corner", "along_cm", "capsule_h_cm", "bolt_h_cm", "x_m", "y_m", "z_m", "unit", "input", "splitter", "cable_m"].join(",")];
  for (const m of s.mics) {
    const p = micPos(m, room), c = cableLen(m, s.units, room);
    lines.push([m.name, m.on ? 1 : 0, WALL_NAME[m.wall], cornerOf(m.wall) || "", isWall(m.wall) ? cm(m.along) : "", cm(m.h), cm(m.h + BOLT_ABOVE_CAPSULE), ...p.map((q) => q.toFixed(4)), m.unit, m.input || "", splitter(m.input), c != null ? c.toFixed(2) : ""].map((x) => `"${String(x).replace(/"/g, '""')}"`).join(","));
  }
  return lines.join("\n") + "\n";
}

export function piConfig() {
  const s = store.state, room = s.room, on = s.mics.filter((m) => m.on);
  const f = freqList(s.freqs);
  const uniform = f.length > 2 && f.every((x, i) => i === 0 || Math.abs(x - f[i - 1] - (f[1] - f[0])) < 1e-6);
  return {
    name: `FocusSim: ${s.name}`,
    notes: [
      `Exported from FocusSim on ${new Date().toISOString().slice(0, 16).replace("T", " ")}.`,
      "Origin = corner A-D of the room, x along wall A, y along wall D, z up. Meters.",
      "Positions are as designed; replace them with tape-measured values after mounting.",
      `${on.length} mics on. mic_units / mic_inputs give the Pi unit and HAT input of each mic (extra keys; the loader ignores them).`,
    ],
    speed_of_sound: round(331.3 + 0.606 * s.acoustics.temp, 2),
    room_size: [room.W, room.L, room.H],
    mics: on.map((m) => micPos(m, room).map((q) => round(q, 4))),
    mic_names: on.map((m) => m.name),
    mic_units: on.map((m) => m.unit),
    mic_inputs: on.map((m) => m.input),
    reference_mic: 0,
    frequencies_hz: uniform ? { start: f[0], stop: f[f.length - 1], count: f.length } : f,
    grid_resolution: 60,
    simulation: { source: s.talker.slice(), wall_reflection_coeff: round(betas(s)[0], 3) },
  };
}

function snippet() {
  const s = store.state, on = s.mics.filter((m) => m.on);
  return `# FocusSim: ${s.name} (${on.length} mics, meters, origin = corner A-D)\nMIC_POSITIONS = [\n${on.map((m) => `    [${micPos(m, s.room).map((q) => q.toFixed(4)).join(", ")}],  # ${m.name} unit ${m.unit} in ${m.input}`).join("\n")}\n]\n`;
}
