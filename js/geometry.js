// Geometry: walls, mic positions, the array-shape generator, rule checks, cables,
// and turning the scenario into an engine request.
//
// Coordinates: origin at a floor corner, x along the width W, y along the length L,
// z up to the height H, meters. Walls: y0 (A), x1 (B), y1 (C), x0 (D).
// A wall mic is stored as wall + along (distance from the wall's lower-coordinate
// corner) + h (capsule height) + off (distance out from the wall), so resizing the
// room keeps it on its wall.

export const WALLS = ["y0", "x1", "y1", "x0"];
export const WALL_NAME = { y0: "A", x1: "B", y1: "C", x0: "D", ceil: "Ceiling", free: "Free" };
export const BOLT_ABOVE_CAPSULE = 0.057;   // the bolt is 57 mm above the capsule
export const BOX_W = 0.077;                // mic box 77 x 57 x 41 mm
export const CABLE_LIMIT = 3.15;           // 3 m cable + 15 cm splitter
export const INPUTS_PER_UNIT = 8;

export const wallLen = (room, wall) => (wall === "y0" || wall === "y1" ? room.W : wall === "x0" || wall === "x1" ? room.L : 0);
export const isWall = (w) => WALLS.includes(w);

export function micPos(m, room) {
  const off = m.off ?? 0.05;
  switch (m.wall) {
    case "y0": return [m.along, off, m.h];
    case "y1": return [m.along, room.L - off, m.h];
    case "x0": return [off, m.along, m.h];
    case "x1": return [room.W - off, m.along, m.h];
    default: return [m.x, m.y, m.h];
  }
}

// Position on a wall -> wall coordinates (used when dragging in the plan view)
export function toWallCoords(wall, p, room) {
  if (wall === "y0" || wall === "y1") return { along: clamp(p[0], 0, room.W) };
  if (wall === "x0" || wall === "x1") return { along: clamp(p[1], 0, room.L) };
  return { x: clamp(p[0], 0, room.W), y: clamp(p[1], 0, room.L) };
}

// The nearest wall to a point (to snap a free mic onto a wall)
export function nearestWall(p, room) {
  const d = { x0: p[0], x1: room.W - p[0], y0: p[1], y1: room.L - p[1] };
  return Object.entries(d).sort((a, b) => a[1] - b[1])[0][0];
}

export const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
export const round = (v, n = 3) => Math.round(v * 10 ** n) / 10 ** n;
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// ------------------------------------------------------------------ random
export function rng(seed) {                 // mulberry32
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- spacing
// k positions in [0, 1]; index 0 is the "start" of the segment
export function spacing(rule, k, seed = 1) {
  if (k <= 0) return [];
  if (k === 1) return [0.5];
  const u = [...Array(k).keys()].map((i) => i / (k - 1));
  switch (rule) {
    case "ends": return u.map((t) => (1 - Math.cos(Math.PI * t)) / 2);          // bunched toward the corners
    case "middle": return u.map((t) => { const s = 2 * t - 1; return 0.5 + 0.5 * Math.sign(s) * s * s; });
    case "log": { const g = 2.2; return u.map((t) => (Math.exp(g * t) - 1) / (Math.exp(g) - 1)); } // bunched at the start
    case "random": {
      const r = rng(seed); const minGap = 0.6 / k;
      for (let tries = 0; tries < 200; tries++) {
        const v = [0, 1, ...Array.from({ length: k - 2 }, r)].sort((a, b) => a - b);
        if (v.every((x, i) => i === 0 || x - v[i - 1] >= minGap)) return v;
      }
      return u;
    }
    default: return u;
  }
}

// ---------------------------------------------------------------- generator
export const SHAPES = {
  I: "I — one wall", L: "L — two walls", U: "U (ח) — three walls", O: "O — four walls",
  ceilL: "Ceiling L", ceilCross: "Ceiling cross", corner3d: "3-D corner (Pi layout G)",
};
export const CORNERS = { AD: ["y0", "x0"], AB: ["y0", "x1"], BC: ["x1", "y1"], CD: ["y1", "x0"] };

function shapeWalls(g) {
  switch (g.shape) {
    case "I": return [g.wall || "y0"];
    case "L": return CORNERS[g.corner || "AD"];
    case "U": return WALLS.filter((w) => w !== (g.open || "y1"));
    case "O": return WALLS.slice();
    default: return [];
  }
}

// The stretch of a wall the mics go on. The profile [pa, pb] is the whole wall, or a
// bar of length `profile` (centred, or from the shared corner for an L); the mics
// keep `clear` from its ends. startAtHigh: the arm starts at the wall's far corner.
function segment(room, wall, g, startAtHigh) {
  const len = wallLen(room, wall);
  const c = g.clear ?? 0.3;
  const P = +g.profile || 0;
  let pa = 0, pb = len;
  if (P > 0 && P < len) {
    if (g.shape === "L") [pa, pb] = startAtHigh ? [len - P, len] : [0, P];
    else [pa, pb] = [(len - P) / 2, (len + P) / 2];
  }
  // at a real room corner keep the box clear of the mic on the next wall
  const cornerMin = (g.off ?? 0.05) + BOX_W;
  let a = pa + (pa <= 1e-9 ? Math.max(c, cornerMin) : c), b = pb - (pb >= len - 1e-9 ? Math.max(c, cornerMin) : c);
  if (b < a) a = b = (pa + pb) / 2;
  return { a, b, pa, pb, startAtHigh };
}

function splitCount(n, lens, typed) {
  if (typed) {
    const v = typed.split(/[ ,;]+/).filter(Boolean).map((x) => Math.max(0, parseInt(x, 10) || 0));
    if (v.length === lens.length) return v;
  }
  const tot = lens.reduce((s, x) => s + x, 0) || 1;
  const raw = lens.map((l) => (n * l) / tot);
  const k = raw.map(Math.floor);
  let left = n - k.reduce((s, x) => s + x, 0);
  raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { k[i]++; left--; } });
  return k;
}

function heightFor(g, wall, i) {
  if (g.heightMode === "alternate") return i % 2 === 0 ? g.h1 : g.h2;
  if (g.heightMode === "perWall") return (g.perWallH && g.perWallH[wall]) ?? g.h1;
  return g.h1;
}

// Returns { mics, profiles }. Mics are named Rx1..RxN in order around the array.
export function generate(g, room) {
  const mics = [], profiles = [];
  const off = g.off ?? 0.05;
  const push = (m) => mics.push({ on: true, off, x: 0, y: 0, unit: "", input: 0, ...m });
  if (["I", "L", "U", "O"].includes(g.shape)) {
    const walls = shapeWalls(g);
    // L: each arm starts at the shared corner. Corner AD = origin, so both arms start low.
    const startHigh = {};
    if (g.shape === "L") {
      const [w1, w2] = walls;
      const cornerAt = { AD: [0, 0], AB: [room.W, 0], BC: [room.W, room.L], CD: [0, room.L] }[g.corner || "AD"];
      for (const w of [w1, w2]) startHigh[w] = (w === "y0" || w === "y1") ? cornerAt[0] > 0 : cornerAt[1] > 0;
    }
    const segs = walls.map((w) => segment(room, w, g, !!startHigh[w]));
    const counts = splitCount(g.n, segs.map((s) => Math.max(s.b - s.a, 0.01)), g.perWall);
    let idx = 0;
    walls.forEach((w, wi) => {
      const s = segs[wi], k = counts[wi];
      if (+g.profile > 0) profiles.push({ wall: w, a: round(s.pa), b: round(s.pb) });
      const t = spacing(g.spacing, k, (g.seed || 1) + wi * 101);
      t.forEach((u, i) => {
        const along = s.startAtHigh ? s.b - u * (s.b - s.a) : s.a + u * (s.b - s.a);
        push({ wall: w, along: round(along), h: heightFor(g, w, idx) });
        idx++;
      });
    });
  } else if (g.shape === "ceilL" || g.shape === "ceilCross") {
    const [cx, cy] = g.ceilAt || [room.W / 2, room.L / 2];
    const arm = g.ceilArm || 1.5;
    const z = room.H - off;
    const arms = g.shape === "ceilL" ? [[1, 0], [0, 1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]];
    push({ wall: "ceil", x: round(cx), y: round(cy), h: z });
    const counts = splitCount(Math.max(0, g.n - 1), arms.map(() => 1), g.perWall);
    arms.forEach((d, ai) => {
      const t = spacing(g.spacing, counts[ai] + 1, (g.seed || 1) + ai).slice(1);
      t.forEach((u) => push({ wall: "ceil", x: round(clamp(cx + d[0] * u * arm, 0, room.W)), y: round(clamp(cy + d[1] * u * arm, 0, room.L)), h: z }));
    });
  } else if (g.shape === "corner3d") {
    // Two ceiling edges from corner AD plus mics down the vertical corner
    const arm = g.ceilArm || 1.5, nv = Math.max(0, g.vertN ?? 3), step = g.vertStep || 0.4;
    const nh = Math.max(0, g.n - nv - 1);
    const k = splitCount(nh, [1, 1]);
    push({ wall: "y0", along: off, h: g.h1 });
    spacing(g.spacing, k[0] + 1, g.seed).slice(1).forEach((u) => push({ wall: "y0", along: round(off + u * arm), h: g.h1 }));
    spacing(g.spacing, k[1] + 1, (g.seed || 1) + 7).slice(1).forEach((u) => push({ wall: "x0", along: round(off + u * arm), h: g.h1 }));
    for (let i = 1; i <= nv; i++) push({ wall: "y0", along: off, h: round(Math.max(0.2, g.h1 - i * step)) });
  }
  mics.forEach((m, i) => { m.name = `Rx${i + 1}`; });
  return { mics, profiles };
}

// Consecutive groups of 8 go to units A, B, C...; input n -> splitter ceil(n/2), L/R
export function assignUnits(mics, units) {
  const names = units.length ? units.map((u) => u.name) : ["A", "B", "C"];
  mics.forEach((m, i) => {
    const u = Math.floor(i / INPUTS_PER_UNIT);
    m.unit = names[Math.min(u, names.length - 1)] || "A";
    m.input = (i % INPUTS_PER_UNIT) + 1;
  });
}
// Each mic goes to the nearest Pi unit with a free input (max 8); the mics farthest
// from every unit choose first. Inputs are then numbered in table order per unit.
export function assignNearest(mics, units, room) {
  if (!units.length) return assignUnits(mics, units);
  const load = {};
  const ranked = (m) => units.map((u) => ({ u, d: cableLen({ ...m, unit: u.name }, units, room) })).sort((a, b) => a.d - b.d);
  const order = mics.map((_, i) => i).sort((a, b) => ranked(mics[b])[0].d - ranked(mics[a])[0].d);
  for (const i of order) {
    const r = ranked(mics[i]);
    const pick = r.find(({ u }) => (load[u.name] || 0) < INPUTS_PER_UNIT) || r[0];
    mics[i].unit = pick.u.name;
    load[pick.u.name] = (load[pick.u.name] || 0) + 1;
  }
  const n = {};
  mics.forEach((m) => { n[m.unit] = (n[m.unit] || 0) + 1; m.input = n[m.unit]; });
}
export const splitter = (input) => (input ? `S${Math.ceil(input / 2)}-${input % 2 ? "L" : "R"}` : "");

export function unitPos(u, room) {
  return micPos({ wall: u.wall, along: u.along, h: u.h, off: 0.05, x: u.x, y: u.y }, room);
}

// Cable run along the walls and ceiling: Manhattan distance between the boxes
export function cableLen(m, units, room) {
  const u = units.find((v) => v.name === m.unit);
  if (!u) return null;
  const a = micPos(m, room), b = unitPos(u, room);
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

// ---------------------------------------------------------------- rule checks
// Returns { perMic: Map(index -> [{level, text}]), list: [{level, text, mics:[i]}] }
export function checkRules(state) {
  const { room, mics, units, profiles } = state;
  const list = [];
  const perMic = new Map();
  const add = (level, text, idx = []) => {
    list.push({ level, text, mics: idx });
    idx.forEach((i) => { if (!perMic.has(i)) perMic.set(i, []); perMic.get(i).push({ level, text }); });
  };
  const pos = mics.map((m) => micPos(m, room));
  mics.forEach((m, i) => {
    const p = pos[i];
    if (p.some((v) => !Number.isFinite(v))) { add("err", `${m.name}: position is not a number`, [i]); return; }
    if (p[0] < -1e-6 || p[1] < -1e-6 || p[2] < -1e-6 || p[0] > room.W + 1e-6 || p[1] > room.L + 1e-6 || p[2] > room.H + 1e-6)
      add("err", `${m.name} is outside the room`, [i]);
    if (isWall(m.wall)) {
      const len = wallLen(room, m.wall);
      if (m.along > len + 1e-6) add("err", `${m.name} is past the end of wall ${WALL_NAME[m.wall]} (${len.toFixed(2)} m)`, [i]);
      else if (m.along < BOX_W / 2 - 1e-6 || m.along > len - BOX_W / 2 + 1e-6)
        if ((m.off ?? 0.05) > 0) add("warn", `${m.name}: the box (77 mm) does not fit this close to the corner`, [i]);
      const prof = (profiles || []).filter((q) => q.wall === m.wall);
      if (prof.length && !prof.some((q) => m.along >= q.a - 0.02 && m.along <= q.b + 0.02))
        add("warn", `${m.name} is not on the profile of wall ${WALL_NAME[m.wall]}`, [i]);
    }
    if (p[2] > room.H - 0.02 && (m.off ?? 0.05) > 0 && m.wall !== "ceil") add("warn", `${m.name}: less than 2 cm below the ceiling`, [i]);
  });
  // overlap (switched-on mics only)
  for (let i = 0; i < mics.length; i++) for (let j = i + 1; j < mics.length; j++) {
    if (!mics[i].on || !mics[j].on) continue;
    if (dist(pos[i], pos[j]) < 0.07) add("err", `${mics[i].name} and ${mics[j].name} overlap (closer than 7 cm)`, [i, j]);
  }
  // units, inputs, cables
  const byUnit = {};
  mics.forEach((m, i) => { if (m.on && m.unit) (byUnit[m.unit] ||= []).push(i); });
  for (const [u, idx] of Object.entries(byUnit)) {
    if (idx.length > INPUTS_PER_UNIT) add("err", `Unit ${u} has ${idx.length} mics; a HAT has ${INPUTS_PER_UNIT} inputs`, idx);
    const seen = {};
    idx.forEach((i) => { const n = mics[i].input; if (n) (seen[n] ||= []).push(i); });
    Object.entries(seen).forEach(([n, v]) => { if (v.length > 1) add("err", `Unit ${u} input ${n} is used twice`, v); });
    if (!units.find((x) => x.name === u)) add("warn", `Unit ${u} is not placed in the room (Pi units panel)`, idx);
  }
  mics.forEach((m, i) => {
    if (!m.on) return;
    const c = cableLen(m, units, room);
    if (c != null && c > CABLE_LIMIT) add("warn", `${m.name}: cable run ${c.toFixed(2)} m > ${CABLE_LIMIT} m`, [i]);
  });
  const t = state.talker;
  if (t[0] < 0 || t[1] < 0 || t[2] < 0 || t[0] > room.W || t[1] > room.L || t[2] > room.H) add("err", "The talker is outside the room");
  if (!mics.some((m) => m.on)) add("err", "No mic is switched on");
  return { list, perMic };
}

// ---------------------------------------------------------------- acoustics helpers
export function sabine(room, betas) {
  const S = [room.L * room.H, room.L * room.H, room.W * room.H, room.W * room.H, room.W * room.L, room.W * room.L];
  const A = S.reduce((s, a, i) => s + a * (1 - Math.min(betas[i], 0.999) ** 2), 0);
  const V = room.W * room.L * room.H;
  return { rt60: (0.161 * V) / A, rc: Math.sqrt(A / (16 * Math.PI)), A, V };
}
export function betaFromRT60(room, rt60) {
  const S = 2 * (room.W * room.L + room.W * room.H + room.L * room.H);
  const alpha = (0.161 * room.W * room.L * room.H) / (Math.max(rt60, 1e-3) * S);
  return Math.sqrt(Math.max(0, 1 - Math.min(alpha, 1)));
}
export function betas(state) {
  const a = state.acoustics;
  if (a.mode === "rt60") { const b = round(betaFromRT60(state.room, a.rt60), 4); return [b, b, b, b, b, b]; }
  return a.beta.slice();
}

export function freqList(f) {
  let v;
  if (f.preset === "tone1k") v = [1000];
  else if (f.preset === "tone") v = [+f.tone || 1000];
  else if (f.preset === "live") v = linspace(300, 2400, f.count || 15);
  else if (f.preset === "speech") v = linspace(300, 3400, f.count || 16);
  else if (f.list && f.list.trim()) v = f.list.split(/[ ,;]+/).map(Number).filter((x) => x > 0);
  else v = linspace(+f.min || 300, +f.max || 3400, +f.count || 16);
  return v.length ? v : [1000];
}
export function freqWeights(f, freqs) {
  if (f.weighting !== "speech") return null;
  return freqs.map((x) => 1 / (1 + (x / 500) ** 2));   // rough long-term speech spectrum
}
export function linspace(a, b, n) {
  n = Math.max(1, Math.round(n));
  if (n === 1) return [a];
  return Array.from({ length: n }, (_, i) => round(a + ((b - a) * i) / (n - 1), 3));
}

// ---------------------------------------------------------------- request
export function sceneRequest(state, extra = {}) {
  const on = state.mics.map((m, i) => [m, i]).filter(([m]) => m.on);
  const freqs = extra.freqs || freqList(state.freqs);
  const req = {
    room: [state.room.W, state.room.L, state.room.H],
    betas: betas(state),
    ism_order: state.acoustics.order,
    temperature_c: state.acoustics.temp,
    late_reverb: state.acoustics.late,
    mics: on.map(([m]) => micPos(m, state.room).map((v) => round(v, 4))),
    mic_units: on.map(([m]) => m.unit || "A"),
    talker: state.talker.slice(),
    interferers: state.interferers.filter((q) => q.on).map((q) => ({ pos: q.pos.slice(), level_db: q.level_db })),
    freqs,
    fweights: extra.freqs ? null : freqWeights(state.freqs, freqs),
    bf: state.bf.kind,
    r_model: state.bf.r_model,
    diag_load_db: state.bf.load_db,
    noise_db: state.bf.noise_db,
    ambient_db: state.bf.ambient_db,
    impair: { ...state.impair },
  };
  delete extra.freqs;
  return Object.assign(req, extra);
}
export const onIndex = (state) => state.mics.map((m, i) => (m.on ? i : -1)).filter((i) => i >= 0);

// ---------------------------------------------------------------- paths
// First-order reflection path from the talker to a mic off one surface
export function reflectionPoint(src, mic, room, surf) {
  const ax = { x0: 0, x1: 0, y0: 1, y1: 1, floor: 2, ceil: 2 }[surf];
  const plane = { x0: 0, x1: room.W, y0: 0, y1: room.L, floor: 0, ceil: room.H }[surf];
  const img = src.slice(); img[ax] = 2 * plane - src[ax];
  const t = (plane - img[ax]) / (mic[ax] - img[ax]);
  if (!(t > 0 && t < 1)) return null;
  return img.map((v, i) => v + t * (mic[i] - v));
}
