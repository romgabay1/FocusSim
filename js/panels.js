// The left "System config" panel: room, frequencies, shape generator, mic table,
// sources, beamformer, impairments, Pi units and goals.
import { store } from "./state.js";
import {
  WALLS, WALL_NAME, SHAPES, CORNERS, micPos, wallLen, isWall, generate, assignUnits, assignNearest, splitter, cableLen,
  sabine, betas, betaFromRT60, freqList, round, clamp, nearestWall, checkRules, CABLE_LIMIT,
} from "./geometry.js";
import { unitColor, OFF } from "./colors.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export function getPath(o, p) { return p.split(".").reduce((a, k) => (a == null ? a : a[k]), o); }
export function setPath(o, p, v) { const k = p.split("."); const last = k.pop(); k.reduce((a, x) => a[x], o)[last] = v; }

// ----------------------------------------------------------------- widgets
const num = (bind, o = {}) =>
  `<input type="number" data-bind="${bind}" step="${o.step ?? 0.01}"${o.min != null ? ` min="${o.min}"` : ""}${o.max != null ? ` max="${o.max}"` : ""} data-scale="${o.scale ?? 1}"${o.w ? ` style="width:${o.w}px"` : ""}${o.title ? ` title="${esc(o.title)}"` : ""}>`;
const sel = (bind, opts, o = {}) =>
  `<select data-bind="${bind}"${o.title ? ` title="${esc(o.title)}"` : ""}>${Object.entries(opts).map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join("")}</select>`;
const chk = (bind, label) => `<label><input type="checkbox" data-bind="${bind}"> ${label}</label>`;
const L = (text, inner, cls = "w") => `<label class="${cls}">${text}</label>${inner}`;
const wallOpts = { y0: "A (y = 0)", x1: "B (x = W)", y1: "C (y = L)", x0: "D (x = 0)" };
const wallOptsAll = { ...{ y0: "A", x1: "B", y1: "C", x0: "D" }, ceil: "Ceil", free: "Free" };

function section(id, title, meta, body) {
  const open = store.view.leftOpen[id] ? " open" : "";
  return `<div class="sec${open}" data-sec="${id}"><h3>${title}<span class="meta">${meta || ""}</span></h3><div class="body">${body}</div></div>`;
}

// ----------------------------------------------------------------- sections
function roomSec(s) {
  const b = betas(s);
  const sb = sabine(s.room, b);
  const c = 331.3 + 0.606 * s.acoustics.temp;
  const per = s.acoustics.mode === "beta"
    ? `<div class="row">${L("Reflection β", `<input type="range" min="0" max="0.98" step="0.01" data-act="betaAll" value="${b[0]}" style="width:110px"> <input type="number" step="0.01" min="0" max="0.99" data-act="betaAll" value="${b[0]}">`)}</div>
       <div class="grid6">${["D x=0", "B x=W", "A y=0", "C y=L", "Floor", "Ceiling"].map((t, i) => `<label>${t} ${num(`acoustics.beta.${i}`, { step: 0.01, min: 0, max: 0.99 })}</label>`).join("")}</div>`
    : `<div class="row">${L("RT60", num("acoustics.rt60", { step: 0.05, min: 0.05, max: 3 }) + " s")} <span class="small">→ β = ${betaFromRT60(s.room, s.acoustics.rt60).toFixed(3)} on every surface</span></div>`;
  return section("room", "Room & acoustics", `${s.room.W}×${s.room.L}×${s.room.H} m · RT60 ${sb.rt60.toFixed(2)} s`, `
    <div class="row">${L("W × L × H", `${num("room.W", { step: 0.1, min: 1, w: 54 })} × ${num("room.L", { step: 0.1, min: 1, w: 54 })} × ${num("room.H", { step: 0.05, min: 1.5, w: 54 })} m`)}</div>
    <div class="row"><span class="small">Presets</span> <button class="small" data-act="room" data-v="3,6,2.5">Test room 3×6×2.5</button><button class="small" data-act="room" data-v="7,10,2.5">Classroom 7×10×2.5</button><button class="small" data-act="room" data-v="10,14,3">Hall 10×14×3</button></div>
    <div class="row">${L("Walls", sel("acoustics.mode", { beta: "Reflection per surface", rt60: "From a measured RT60" }))}</div>
    ${per}
    <div class="row">${L("Image order", sel("acoustics.order", { 0: "0 (free field)", 1: "1 (6 images)", 2: "2 (24 images)", 3: "3 (62 images)" }))} ${chk("acoustics.late", "Late reverb")}</div>
    <div class="row">${L("Air", num("acoustics.temp", { step: 1, w: 48 }) + " °C")}<span class="small">c = ${c.toFixed(1)} m/s</span></div>
    <div class="info">Sabine: V = <b>${sb.V.toFixed(0)} m³</b>, RT60 = <b>${sb.rt60.toFixed(2)} s</b>, critical distance r<sub>c</sub> = <b>${sb.rc.toFixed(2)} m</b>.
      Typical classrooms measure 0.5–0.8 s; measure yours (clap + phone app) and use “From a measured RT60”.</div>`);
}

function freqSec(s) {
  const f = freqList(s.freqs);
  const fp = s.freqs.preset;
  const lam = 343 / Math.max(...f) / 2;
  return section("freqs", "Frequencies", `${f.length} · ${Math.min(...f)}–${Math.max(...f)} Hz`, `
    <div class="row">${L("Band", sel("freqs.preset", { speech: "Speech 300–3400 Hz", live: "Live stream 300–2400 Hz", tone1k: "Tone 1 kHz (Pi tests)", tone: "Single tone", range: "Custom range", list: "List" }))}</div>
    ${["speech", "live", "range"].includes(fp) ? `<div class="row">${L("Count", num("freqs.count", { step: 1, min: 1, max: 64, w: 48 }))}</div>` : ""}
    ${fp === "range" ? `<div class="row">${L("From – to", `${num("freqs.min", { step: 50, w: 60 })} – ${num("freqs.max", { step: 50, w: 60 })} Hz`)}</div>` : ""}
    ${fp === "tone" ? `<div class="row">${L("Tone", num("freqs.tone", { step: 50, w: 64 }) + " Hz")}</div>` : ""}
    ${fp === "list" ? `<div class="row">${L("Hz", `<input type="text" data-bind="freqs.list" placeholder="500, 1000, 2000" style="width:180px">`)}</div>` : ""}
    <div class="row">${L("Weighting", sel("freqs.weighting", { flat: "Flat", speech: "Speech spectrum (approx.)" }))}</div>
    <div class="info">No aliasing needs spacing ≤ λ/2 = <b>${(lam * 100).toFixed(1)} cm</b> at ${Math.max(...f)} Hz. Wall arrays are far coarser, so ghosts and side lobes depend on the layout — watch them in the Focus tab with a single frequency.</div>`);
}

function shapeSec(s) {
  const g = s.gen;
  const sh = g.shape;
  let opts = "";
  if (sh === "I") opts += `<div class="row">${L("Wall", sel("gen.wall", wallOpts))}</div>`;
  if (sh === "L") opts += `<div class="row">${L("Corner", sel("gen.corner", { AD: "A–D (x=0, y=0)", AB: "A–B (x=W, y=0)", BC: "B–C (x=W, y=L)", CD: "C–D (x=0, y=L)" }))}</div>`;
  if (sh === "U") opts += `<div class="row">${L("Open wall", sel("gen.open", wallOpts))}</div>`;
  const wallShape = ["I", "L", "U", "O"].includes(sh);
  const ceil = sh === "ceilL" || sh === "ceilCross";
  let body = `
    <div class="row">${L("Shape", sel("gen.shape", { ...SHAPES, free: "Free (hand-placed)" }))}</div>
    ${sh === "free" ? `<div class="info">Free: the generator is off. Edit the table, drag mics in the plan view, or pick a shape to generate.</div>` : `
    ${opts}
    <div class="row">${L("Mics", num("gen.n", { step: 1, min: 1, max: 64, w: 48 }))}
      ${wallShape || ceil ? `<label title="Mics per wall/arm, e.g. 8,8,8. Empty = in proportion to length">per ${ceil ? "arm" : "wall"} <input type="text" data-bind="gen.perWall" placeholder="auto" style="width:70px"></label>` : ""}</div>
    <div class="row">${L("Spacing", sel("gen.spacing", { uniform: "Uniform", ends: "Bunched to the ends", middle: "Bunched to the middle", log: "Bunched to the start", random: "Random" }))}
      ${g.spacing === "random" ? `<label>seed ${num("gen.seed", { step: 1, w: 44 })}</label>` : ""}</div>
    ${wallShape ? `<div class="row">${L("Profile / wall", num("gen.profile", { step: 0.1, min: 0, w: 50 }) + " m")}<span class="small">0 = whole wall · report: 1.5 m</span></div>
    <div class="row">${L(+g.profile > 0 ? "From profile ends" : "From corners", num("gen.clear", { step: 1, min: 0, scale: 100, w: 50 }) + " cm")}</div>` : ""}
    ${sh === "corner3d" || ceil ? `<div class="row">${L(ceil ? "Arm length" : "Ceiling arms", num("gen.ceilArm", { step: 0.1, min: 0.2, w: 50 }) + " m")}</div>` : ""}
    ${ceil ? `<div class="row">${L("Centre at", `x ${num("gen.ceilAt.0", { step: 0.1, w: 50 })} y ${num("gen.ceilAt.1", { step: 0.1, w: 50 })} m`)}</div>` : ""}
    ${sh === "corner3d" ? `<div class="row">${L("Down the corner", `${num("gen.vertN", { step: 1, min: 0, max: 8, w: 40 })} mics every ${num("gen.vertStep", { step: 5, scale: 100, w: 48 })} cm`)}</div>` : ""}
    <div class="row">${L("Wall offset", num("gen.off", { step: 1, min: 0, scale: 100, w: 50 }) + " cm")}<span class="small">capsule to wall/ceiling</span></div>
    ${!ceil ? `<div class="row">${L("Height", sel("gen.heightMode", { single: "One height", alternate: "Alternate high / low", perWall: "Per wall" }))}</div>
    <div class="row">${L(g.heightMode === "alternate" ? "High / low" : "Capsule height", num("gen.h1", { step: 5, scale: 100, w: 54 }) + (g.heightMode === "alternate" ? ` / ${num("gen.h2", { step: 5, scale: 100, w: 54 })}` : "") + " cm")}</div>
    ${g.heightMode === "perWall" ? `<div class="grid6">${WALLS.map((w) => `<label>${WALL_NAME[w]} ${num(`gen.perWallH.${w}`, { step: 5, scale: 100, w: 54 })}</label>`).join("")}</div>` : ""}` : ""}
    <div class="row"><button data-act="regen" class="accent">Regenerate</button><span class="small">Every change here regenerates the mics (⌘Z undoes).</span></div>`}
    <div class="info">${spacingInfo(s)}</div>`;
  return section("shape", "Array shape", SHAPES[sh] ? SHAPES[sh].split(" —")[0] : "Free", body);
}

function spacingInfo(s) {
  const on = s.mics.filter((m) => m.on);
  if (on.length < 2) return "";
  const p = on.map((m) => micPos(m, s.room));
  let nn = [];
  for (let i = 0; i < p.length; i++) {
    let best = Infinity;
    for (let j = 0; j < p.length; j++) if (i !== j) best = Math.min(best, Math.hypot(p[i][0] - p[j][0], p[i][1] - p[j][1], p[i][2] - p[j][2]));
    nn.push(best);
  }
  const z = p.map((q) => q[2]);
  const span = [0, 1, 2].map((a) => Math.max(...p.map((q) => q[a])) - Math.min(...p.map((q) => q[a])));
  return `Nearest-neighbour spacing <b>${(Math.min(...nn) * 100).toFixed(0)}–${(Math.max(...nn) * 100).toFixed(0)} cm</b>; aperture ${span[0].toFixed(1)} × ${span[1].toFixed(1)} m; heights ${(Math.min(...z) * 100).toFixed(0)}–${(Math.max(...z) * 100).toFixed(0)} cm.
    ${span[2] < 0.05 ? "<br>All mics at one height: expect a tall vertical focus (ΔZ). Try “Alternate high / low”." : ""}`;
}

function micsSec(s, rules) {
  const v = store.view;
  const sel = new Set(v.selected);
  const xyz = v.micMode === "xyz";
  const units = s.units.map((u) => u.name);
  const rows = s.mics.map((m, i) => {
    const p = micPos(m, s.room);
    const flags = rules.perMic.get(i) || [];
    const lvl = flags.some((f) => f.level === "err") ? "err" : flags.length ? "warn" : "";
    const col = m.on ? unitColor(m.unit, s.units) : OFF;
    const wallCell = `<select data-mic="${i}" data-f="wall">${Object.entries(wallOptsAll).map(([k, t]) => `<option value="${k}"${k === m.wall ? " selected" : ""}>${t}</option>`).join("")}</select>`;
    const cm = (x) => (x * 100).toFixed(1).replace(/\.0$/, "");
    const coords = xyz
      ? `<td><input type="number" step="1" data-mic="${i}" data-f="px" value="${cm(p[0])}"></td><td><input type="number" step="1" data-mic="${i}" data-f="py" value="${cm(p[1])}"></td><td><input type="number" step="1" data-mic="${i}" data-f="pz" value="${cm(p[2])}"></td>`
      : isWall(m.wall)
        ? `<td><input type="number" step="1" data-mic="${i}" data-f="along" value="${cm(m.along)}" title="cm from the corner"></td><td><input type="number" step="1" data-mic="${i}" data-f="h" value="${cm(m.h)}" title="capsule height, cm"></td>`
        : `<td><input type="number" step="1" data-mic="${i}" data-f="px" value="${cm(p[0])}" title="x cm"></td><td><input type="number" step="1" data-mic="${i}" data-f="py" value="${cm(p[1])}" title="y cm"></td>`;
    const zcell = !xyz && !isWall(m.wall) ? "" : "";
    const unitCell = `<select data-mic="${i}" data-f="unit">${units.map((u) => `<option${u === m.unit ? " selected" : ""}>${u}</option>`).join("")}${units.includes(m.unit) ? "" : `<option selected>${esc(m.unit)}</option>`}</select>`;
    return `<tr class="${sel.has(i) ? "sel " : ""}${m.on ? "" : "off "}${lvl}" data-row="${i}" title="${esc(flags.map((f) => f.text).join("\n"))}">
      <td><input type="checkbox" data-sel="${i}"${sel.has(i) ? " checked" : ""}></td>
      <td><input type="checkbox" data-mic="${i}" data-f="on"${m.on ? " checked" : ""} title="On/off"></td>
      <td><span class="dot" style="background:${col}"></span> <input type="text" class="nm" data-mic="${i}" data-f="name" value="${esc(m.name)}"></td>
      <td>${wallCell}</td>${coords}${zcell}
      <td>${unitCell}</td><td><input type="number" min="1" max="8" step="1" data-mic="${i}" data-f="input" value="${m.input || ""}" style="width:34px"></td>
      <td>${!isWall(m.wall) && !xyz ? `<input type="number" step="1" data-mic="${i}" data-f="h" value="${cm(m.h)}" title="z cm">` : ""}</td></tr>`;
  }).join("");
  const head = xyz ? "<th>x</th><th>y</th><th>z</th>" : "<th>along</th><th>height</th>";
  const nOn = s.mics.filter((m) => m.on).length;
  return section("mics", "Mics", `${nOn} on / ${s.mics.length}`, `
    <div class="mics-actions">
      <span class="seg"><button data-act="micMode" data-v="wall" class="${xyz ? "" : "on"}">Wall · cm</button><button data-act="micMode" data-v="xyz" class="${xyz ? "on" : ""}">XYZ · cm</button></span>
      <button class="small" data-act="allOn">All on</button><button class="small" data-act="allOff">All off</button>
      <button class="small" data-act="everyOther">Every other</button>
      <span><button class="small" data-act="firstN">First</button><input type="number" id="firstN" value="${Math.min(16, s.mics.length)}" min="1" style="width:40px"> on</span>
      <span><button class="small" data-act="onlyWall">Only wall</button><select id="onlyWall">${WALLS.map((w) => `<option value="${w}">${WALL_NAME[w]}</option>`).join("")}</select></span>
      <button class="small" data-act="addMic">+ Mic</button>
      <button class="small" data-act="assign" title="Groups of 8 in table order go to units A, B, C; inputs 1–8">Assign units</button>
    </div>
    <div class="mics-actions" ${sel.size ? "" : 'style="opacity:.5"'}>
      <span class="small">Selected ${sel.size}:</span>
      <input type="number" id="selH" placeholder="h cm" style="width:58px"><button class="small" data-act="selH">Set height</button>
      <button class="small" data-act="selOn">On</button><button class="small" data-act="selOff">Off</button>
      <select id="selUnit">${units.map((u) => `<option>${u}</option>`).join("")}</select><button class="small" data-act="selUnit">Unit</button>
      <button class="small danger" data-act="selDel">Delete</button><button class="small" data-act="selAll">All</button><button class="small" data-act="selNone">None</button>
    </div>
    <div class="micwrap"><table class="mics"><thead><tr><th></th><th>on</th><th>name</th><th>wall</th>${head}<th>unit</th><th>in</th><th>${xyz ? "" : "z"}</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="info">Wall · cm: <b>along</b> = tape distance from a corner: A and D from corner A–D (the origin), B from corner A–B, C from corner C–D; <b>height</b> = capsule height (the bolt is 5.7 cm higher). Off = grey, left out of every number.</div>`);
}

function sourcesSec(s) {
  const iq = s.interferers.map((q, i) => `<div class="list-item">
      <input type="checkbox" data-bind="interferers.${i}.on" title="On/off"> <span style="color:var(--interf)">✕${i + 1}</span>
      x ${num(`interferers.${i}.pos.0`, { step: 0.1, w: 50 })} y ${num(`interferers.${i}.pos.1`, { step: 0.1, w: 50 })} z ${num(`interferers.${i}.pos.2`, { step: 0.1, w: 46 })}
      ${num(`interferers.${i}.level_db`, { step: 1, w: 42, title: "Level re the talker, dB" })} dB <button class="small" data-act="delInt" data-v="${i}">✕</button></div>`).join("");
  return section("sources", "Sources", `talker z ${s.talker[2]} m · ${s.interferers.filter((q) => q.on).length} interferers`, `
    <div class="row"><span style="color:var(--talker)">◆ Talker</span> x ${num("talker.0", { step: 0.1, w: 52 })} y ${num("talker.1", { step: 0.1, w: 52 })} z ${num("talker.2", { step: 0.05, w: 48 })} m</div>
    <div class="row"><span class="small">Mouth height</span><button class="small" data-act="tz" data-v="1.2">Seated 1.2</button><button class="small" data-act="tz" data-v="1.6">Standing 1.6</button><button class="small" data-act="tc">Room centre</button></div>
    <div style="margin-top:6px"><b class="small">Interferers</b> <span class="small">(competing talkers, known to the camera; level re the talker)</span></div>
    ${iq || '<div class="small">None.</div>'}
    <div class="row"><button class="small" data-act="addInt">+ Interferer 1 m away</button></div>`);
}

function bfSec(s) {
  const k = s.bf.kind;
  const adaptive = k === "mvdr" || k === "lcmv";
  const text = {
    das: "Delay-and-sum with 1/d near-field weights: nearer mics weigh more. Best against uncorrelated noise; the reference.",
    das_phase: "Every mic weighs the same; only the delays line up. This is what the 8-mic Pi localizer does today.",
    mvdr: "Minimises everything except the talker, using a model of the noise field (interferers, reverb, sensor noise). Distortionless toward the talker.",
    lcmv: "MVDR plus a hard null at every interferer the camera reports. Strong in theory; sensitive to camera, position and sync errors — test it with Impairments on.",
  }[k];
  return section("bf", "Beamformer", { das: "DAS", das_phase: "DAS phase-only", mvdr: "MVDR", lcmv: "LCMV" }[k], `
    <div class="row">${L("Type", sel("bf.kind", { das: "DAS (1/d weights)", das_phase: "DAS phase-only (Pi today)", mvdr: "MVDR", lcmv: "LCMV (nulls at interferers)" }))}</div>
    ${adaptive ? `<div class="row">${L("Noise model", sel("bf.r_model", { data: "Interferers + reverb + noise", noise: "Reverb + noise only" }))}</div>
    <div class="row">${L("Diagonal load", num("bf.load_db", { step: 1, w: 48 }) + " dB")}<span class="small">more = robust, less = sharper</span></div>` : ""}
    <div class="row">${L("Sensor noise", num("bf.noise_db", { step: 1, w: 48 }) + " dB")}${L("Room noise", num("bf.ambient_db", { step: 1, w: 48 }) + " dB", "")}</div>
    <div class="info">${text}<br>Noise levels are relative to the talker heard at 1 m.</div>`);
}

function impairSec(s) {
  const im = s.impair;
  const unitRows = s.units.map((u) => `<div class="list-item"><b style="color:${unitColor(u.name, s.units)}">${esc(u.name)}</b>
      offset <input type="number" step="1" data-act="uoff" data-v="${esc(u.name)}" value="${im.unit_offset_us[u.name] ?? 0}" style="width:52px"> µs
      drift <input type="number" step="1" data-act="udrift" data-v="${esc(u.name)}" value="${im.unit_drift_ppm[u.name] ?? 0}" style="width:48px"> ppm</div>`).join("");
  return section("impair", "Impairments", im.enabled ? "ON" : "off", `
    <div class="row">${chk("impair.enabled", "<b>Apply errors</b>")} <label>seed ${num("impair.seed", { step: 1, w: 44 })}</label><button class="small" data-act="redraw">Redraw</button></div>
    <div class="row">${L("Mic position σ", num("impair.pos_sigma_cm", { step: 0.5, min: 0, w: 48 }) + " cm")}</div>
    <div class="row">${L("Gain σ", num("impair.gain_sigma_db", { step: 0.1, min: 0, w: 48 }) + " dB")}${L("Phase σ", num("impair.phase_sigma_deg", { step: 1, min: 0, w: 44 }) + " °", "")}</div>
    <div class="row">${L("Camera σ", num("impair.steer_sigma_cm", { step: 0.5, min: 0, w: 48 }) + " cm/axis")}<button class="small" data-act="goal3" title="Goal 3: 10 cm RMS in 3-D = 5.8 cm per axis">Goal 3 limit</button></div>
    <div class="row">${L("Temperature error", num("impair.temp_offset_c", { step: 1, w: 48 }) + " °C")}</div>
    <div style="margin-top:4px" class="small">Clock per Pi unit (Goal 2: &lt; 10° rms)</div>${unitRows}
    <div class="row">${L("Since last sync", num("impair.time_s", { step: 0.1, min: 0, w: 52 }) + " s")}</div>
    <div class="info">10° of phase = <b>27.8 µs</b> at 1 kHz, <b>8.2 µs</b> at 3.4 kHz. A 1 cm position error ≈ 29 µs. 20 ppm drift uses the 3.4 kHz budget in 0.4 s. One error draw per seed; the beamformer still assumes the nominal geometry.</div>`);
}

function unitsSec(s) {
  const cnt = {}; const longest = {};
  s.mics.forEach((m) => { if (!m.on) return; cnt[m.unit] = (cnt[m.unit] || 0) + 1; const c = cableLen(m, s.units, s.room); if (c != null) longest[m.unit] = Math.max(longest[m.unit] || 0, c); });
  const rows = s.units.map((u, i) => `<div class="list-item"><span class="dot" style="background:${unitColor(u.name, s.units)}"></span>
      <input type="text" data-bind="units.${i}.name" style="width:32px"> ${sel(`units.${i}.wall`, wallOpts)}
      along ${num(`units.${i}.along`, { step: 5, scale: 100, w: 52 })} h ${num(`units.${i}.h`, { step: 5, scale: 100, w: 48 })} cm
      <span class="small ${cnt[u.name] > 8 ? "bad" : ""}">${cnt[u.name] || 0}/8</span>
      <span class="small ${longest[u.name] > CABLE_LIMIT ? "bad" : ""}">${longest[u.name] ? longest[u.name].toFixed(2) + " m" : ""}</span>
      <button class="small" data-act="delUnit" data-v="${i}">✕</button></div>`).join("");
  return section("units", "Pi units, cables & camera", `${s.units.length} units`, `
    ${rows}
    <div class="row"><button class="small" data-act="addUnit">+ Unit</button><button class="small" data-act="assign">Assign inputs in table order</button><button class="small" data-act="nearest" title="Give every mic to the nearest unit (max 8 each)">Nearest unit</button></div>
    <div class="info">Cable run = path along walls/ceiling (|Δx|+|Δy|+|Δz|) from the Pi box to the mic box; limit ${CABLE_LIMIT} m (3 m cable + 15 cm splitter). Splitter n carries inputs 2n−1 (L) and 2n (R).</div>
    <div style="margin-top:8px" class="row">${chk("camera.on", "<b>Camera (D415)</b>")}</div>
    <div class="row">x ${num("camera.pos.0", { step: 0.1, w: 48 })} y ${num("camera.pos.1", { step: 0.1, w: 48 })} z ${num("camera.pos.2", { step: 0.1, w: 48 })} m</div>
    <div class="row">${L("Yaw / pitch", `${num("camera.yaw", { step: 5, w: 48 })} / ${num("camera.pitch", { step: 5, w: 48 })} °`)}</div>
    <div class="info">FOV 65° × 40°, depth 0.5–4 m (ideal ≤ 3 m). Yaw 90° looks along +y (into the room from wall A).</div>`);
}

function goalsSec(s) {
  return section("goals", "Goals (from the report)", "", `
    <div class="row">${L("Goal 1", num("goals.iso_db", { step: 1, w: 44 }) + " dB")}<span class="small">isolation vs one mic, interferer at 0.25 / 0.5 / 1 m, with reflections</span></div>
    <div class="row">${L("Goal 4", "± " + num("goals.w4_cm", { step: 5, w: 44 }) + " cm")}<span class="small">measured −3 dB width vs this simulation</span></div>
    <div class="info">Goal 2 (phase sync &lt; 10° rms) and Goal 3 (camera ≤ 10 cm RMS) are set in Impairments.</div>`);
}

// ----------------------------------------------------------------- render
export function renderLeft() {
  const el = $("#left");
  const s = store.state;
  const rules = checkRules(s);
  const scroll = el.scrollTop;
  const micScroll = $(".micwrap", el)?.scrollTop || 0;
  const active = document.activeElement;
  const focusKey = active && el.contains(active) ? (active.dataset.bind || (active.dataset.mic != null ? `m${active.dataset.mic}.${active.dataset.f}` : active.id)) : null;
  el.innerHTML = roomSec(s) + freqSec(s) + shapeSec(s) + micsSec(s, rules) + sourcesSec(s) + bfSec(s) + impairSec(s) + unitsSec(s) + goalsSec(s);
  fillBound(el, s);
  el.scrollTop = scroll;
  const mw = $(".micwrap", el); if (mw) mw.scrollTop = micScroll;
  if (focusKey) {
    const f = el.querySelector(`[data-bind="${focusKey}"]`) || (focusKey.startsWith("m") ? el.querySelector(`[data-mic="${focusKey.slice(1).split(".")[0]}"][data-f="${focusKey.split(".")[1]}"]`) : null) || (focusKey ? document.getElementById(focusKey) : null);
    if (f && f.focus) f.focus({ preventScroll: true });
  }
}

function fillBound(el, s) {
  el.querySelectorAll("[data-bind]").forEach((inp) => {
    const v = getPath(s, inp.dataset.bind);
    if (inp.type === "checkbox") inp.checked = !!v;
    else if (inp.type === "number") { const sc = +inp.dataset.scale || 1; inp.value = v == null ? "" : round(v * sc, 4); }
    else inp.value = v ?? "";
  });
}

function regen(s) {
  if (s.gen.shape === "free") return;
  const g = generate(s.gen, s.room);
  s.mics = g.mics; s.profiles = g.profiles;
  assignNearest(s.mics, s.units, s.room);
  store.view.selected = [];
}

// Move a mic to another wall, keeping it where it is as far as possible
export function setMicWall(m, wall, room) {
  const p = micPos(m, room);
  m.wall = wall;
  if (wall === "y0" || wall === "y1") { m.along = round(clamp(p[0], 0, room.W)); }
  else if (wall === "x0" || wall === "x1") { m.along = round(clamp(p[1], 0, room.L)); }
  else { m.x = round(p[0]); m.y = round(p[1]); if (wall === "ceil") m.h = round(room.H - (m.off ?? 0.05)); }
}

// Set one coordinate in room XYZ, keeping a wall mic on its wall
export function setMicXYZ(m, axis, v, room) {
  const p = micPos(m, room); p[axis] = v;
  switch (m.wall) {
    case "y0": m.along = p[0]; m.off = p[1]; break;
    case "y1": m.along = p[0]; m.off = room.L - p[1]; break;
    case "x0": m.along = p[1]; m.off = p[0]; break;
    case "x1": m.along = p[1]; m.off = room.W - p[0]; break;
    default: m.x = p[0]; m.y = p[1];
  }
  m.h = p[2];
  for (const k of ["along", "off", "x", "y", "h"]) m[k] = round(m[k], 4);
}

// ----------------------------------------------------------------- events
export function initLeft() {
  const el = $("#left");
  el.addEventListener("click", (e) => {
    const h = e.target.closest(".sec > h3");
    if (h) {
      const id = h.parentElement.dataset.sec;
      store.view.leftOpen[id] = !store.view.leftOpen[id];
      h.parentElement.classList.toggle("open");
      store.saveView();
      return;
    }
    const b = e.target.closest("button[data-act]");
    if (b) act(b.dataset.act, b.dataset.v);
  });
  el.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.sel != null) {
      const i = +t.dataset.sel; const sel = new Set(store.view.selected);
      t.checked ? sel.add(i) : sel.delete(i);
      store.setView({ selected: [...sel] }, "select");
      return;
    }
    if (t.dataset.bind) return onBind(t);
    if (t.dataset.mic != null) return onMic(t);
    if (t.dataset.act === "betaAll") { const v = clamp(+t.value, 0, 0.99); return store.mutate((s) => { s.acoustics.beta = [v, v, v, v, v, v]; }, "beta"); }
    if (t.dataset.act === "uoff") return store.mutate((s) => { s.impair.unit_offset_us[t.dataset.v] = +t.value || 0; }, "sync");
    if (t.dataset.act === "udrift") return store.mutate((s) => { s.impair.unit_drift_ppm[t.dataset.v] = +t.value || 0; }, "sync");
  });
  el.addEventListener("input", (e) => {
    const t = e.target;
    if (t.type === "range" && t.dataset.act === "betaAll") {
      const v = +t.value;
      const n = t.parentElement.querySelector('input[type=number][data-act="betaAll"]'); if (n) n.value = v;
      store.mutate((s) => { s.acoustics.beta = [v, v, v, v, v, v]; }, "beta", { live: true });
    }
  });
  el.addEventListener("mouseup", (e) => { if (e.target.type === "range" && store._dragging) store.endDrag("beta"); });
  el.addEventListener("mousedown", (e) => { if (e.target.type === "range") store.beginDrag(); });
  el.addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-row]");
    if (tr && (e.target.tagName === "TD" || e.target.classList.contains("dot"))) {
      const i = +tr.dataset.row;
      const sel = new Set(e.shiftKey || e.metaKey ? store.view.selected : []);
      sel.has(i) ? sel.delete(i) : sel.add(i);
      store.setView({ selected: [...sel] }, "select");
    }
  });
}

function onBind(t) {
  const path = t.dataset.bind;
  let v;
  const cur = getPath(store.state, path);
  if (t.type === "checkbox") v = t.checked;
  else if (t.type === "number") { if (t.value === "") return; v = +t.value / (+t.dataset.scale || 1); }
  else if (typeof cur === "number") v = +t.value;
  else v = t.value;
  store.mutate((s) => {
    setPath(s, path, v);
    if (path.startsWith("room.")) { s.room[path.split(".")[1]] = Math.max(0.5, v); }
    if (path.startsWith("gen.") && path !== "gen.shape" || (path === "gen.shape" && v !== "free")) regen(s);
    if (path === "acoustics.mode" && v === "rt60") s.acoustics.rt60 = round(sabine(s.room, s.acoustics.beta).rt60, 2);
  }, "bind:" + path);
}

function onMic(t) {
  const i = +t.dataset.mic, f = t.dataset.f;
  store.mutate((s) => {
    const m = s.mics[i];
    if (!m) return;
    if (f === "on") m.on = t.checked;
    else if (f === "name") m.name = t.value;
    else if (f === "unit") m.unit = t.value;
    else if (f === "input") m.input = parseInt(t.value, 10) || 0;
    else if (f === "wall") setMicWall(m, t.value, s.room);
    else if (f === "along") m.along = round(+t.value / 100, 4);
    else if (f === "h") m.h = round(+t.value / 100, 4);
    else if (f === "px" || f === "py" || f === "pz") setMicXYZ(m, { px: 0, py: 1, pz: 2 }[f], +t.value / 100, s.room);
    if (f !== "on" && f !== "name" && f !== "unit" && f !== "input") s.gen.shape = "free";
  }, "mic:" + f);
}

function act(a, v) {
  const sel = store.view.selected;
  const room = store.state.room;
  switch (a) {
    case "room": { const [W, L, H] = v.split(",").map(Number); return store.mutate((s) => { s.room = { W, L, H }; }, "room"); }
    case "regen": return store.mutate((s) => { regen(s); }, "regen");
    case "micMode": return store.setView({ micMode: v }, "micMode");
    case "allOn": return store.mutate((s) => s.mics.forEach((m) => { m.on = true; }), "onoff");
    case "allOff": return store.mutate((s) => s.mics.forEach((m) => { m.on = false; }), "onoff");
    case "everyOther": return store.mutate((s) => s.mics.forEach((m, i) => { m.on = i % 2 === 0; }), "onoff");
    case "firstN": { const n = +$("#firstN").value || 0; return store.mutate((s) => s.mics.forEach((m, i) => { m.on = i < n; }), "onoff"); }
    case "onlyWall": { const w = $("#onlyWall").value; return store.mutate((s) => s.mics.forEach((m) => { m.on = m.wall === w; }), "onoff"); }
    case "addMic": return store.mutate((s) => {
      const w = "y0";
      s.mics.push({ name: `Rx${s.mics.length + 1}`, on: true, wall: w, along: round(wallLen(s.room, w) / 2), h: s.gen.h1 || 2.4, off: s.gen.off ?? 0.05, x: 0, y: 0, unit: s.units[0]?.name || "A", input: 0 });
      s.gen.shape = "free";
    }, "addMic");
    case "assign": return store.mutate((s) => assignUnits(s.mics, s.units), "assign");
    case "nearest": return store.mutate((s) => assignNearest(s.mics, s.units, s.room), "assign");
    case "selH": { const h = +$("#selH").value; if (!h) return; return store.mutate((s) => { sel.forEach((i) => { if (s.mics[i]) s.mics[i].h = h / 100; }); s.gen.shape = "free"; }, "selH"); }
    case "selOn": return store.mutate((s) => sel.forEach((i) => { if (s.mics[i]) s.mics[i].on = true; }), "onoff");
    case "selOff": return store.mutate((s) => sel.forEach((i) => { if (s.mics[i]) s.mics[i].on = false; }), "onoff");
    case "selUnit": { const u = $("#selUnit").value; return store.mutate((s) => sel.forEach((i) => { if (s.mics[i]) s.mics[i].unit = u; }), "unit"); }
    case "selDel": if (!sel.length) return; store.mutate((s) => { const k = new Set(sel); s.mics = s.mics.filter((_, i) => !k.has(i)); s.gen.shape = "free"; store.view.selected = []; }, "delete"); return;
    case "selAll": return store.setView({ selected: store.state.mics.map((_, i) => i) }, "select");
    case "selNone": return store.setView({ selected: [] }, "select");
    case "tz": return store.mutate((s) => { s.talker[2] = +v; }, "talker");
    case "tc": return store.mutate((s) => { s.talker[0] = round(room.W / 2, 2); s.talker[1] = round(room.L / 2, 2); }, "talker");
    case "addInt": return store.mutate((s) => {
      const t = s.talker; const ang = (s.interferers.length * 2.4) % (2 * Math.PI);
      s.interferers.push({ pos: [round(clamp(t[0] + Math.cos(ang), 0.2, room.W - 0.2), 2), round(clamp(t[1] + Math.sin(ang), 0.2, room.L - 0.2), 2), t[2]], level_db: 0, on: true });
    }, "interf");
    case "delInt": return store.mutate((s) => { s.interferers.splice(+v, 1); }, "interf");
    case "redraw": return store.mutate((s) => { s.impair.seed = (s.impair.seed || 0) + 1; }, "seed");
    case "goal3": return store.mutate((s) => { s.impair.steer_sigma_cm = 5.8; s.impair.enabled = true; }, "goal3");
    case "addUnit": return store.mutate((s) => {
      const used = new Set(s.units.map((u) => u.name)); let n = "A";
      for (const c of "ABCDEFGH") if (!used.has(c)) { n = c; break; }
      s.units.push({ name: n, wall: "y0", along: round(room.W / 2), h: 2.3 });
    }, "units");
    case "delUnit": return store.mutate((s) => { s.units.splice(+v, 1); }, "units");
    default: return null;
  }
}

export { splitter, nearestWall };
