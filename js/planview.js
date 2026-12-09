// The top-view editor: a heat map of the XY slice through the talker, the walls,
// profiles, Pi units, cables, camera and every mic, all draggable.
import { store } from "./state.js";
import { micPos, unitPos, isWall, wallLen, WALL_NAME, clamp, round, checkRules, cableLen, CABLE_LIMIT, reflectionPoint, splitter } from "./geometry.js";
import { heatRGB, unitColor, indexColor, OFF, TALKER, INTERF } from "./colors.js";

let cv, ctx, tip, T = { s: 1, ox: 0, oy: 0 };
let drag = null, hover = null, box = null, pending = false;

const W = () => store.state.room.W, Lr = () => store.state.room.L;
const sx = (x) => T.ox + x * T.s;
const sy = (y) => T.oy + (Lr() - y) * T.s;
const wx = (px) => (px - T.ox) / T.s;
const wy = (py) => Lr() - (py - T.oy) / T.s;

export function initPlan() {
  cv = document.getElementById("planCanvas");
  ctx = cv.getContext("2d");
  tip = document.getElementById("planTip");
  new ResizeObserver(() => drawPlan()).observe(cv);
  cv.addEventListener("mousedown", onDown);
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  cv.addEventListener("mouseleave", () => { if (!drag) { hover = null; tip.classList.add("hidden"); drawPlan(); } });
  cv.addEventListener("contextmenu", onContext);
  cv.addEventListener("dblclick", onDbl);
}

export function drawPlan() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; draw(); });
}

function fit() {
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const m = 40;
  const s = Math.max(1, Math.min((r.width - 2 * m) / W(), (r.height - 2 * m - 14) / Lr()));
  T = { s, ox: (r.width - W() * s) / 2, oy: (r.height - Lr() * s) / 2 - 6, w: r.width, h: r.height };
}

function micColor(m, i) {
  if (!m.on) return OFF;
  return store.view.colorBy === "index" ? indexColor(i, store.state.mics.length) : unitColor(m.unit, store.state.units);
}

function draw() {
  if (!cv || !store.state) return;
  fit();
  const s = store.state, v = store.view, room = s.room, res = store._result;
  ctx.clearRect(0, 0, T.w, T.h);
  // floor + heat map
  ctx.fillStyle = "#0f1620";
  ctx.fillRect(sx(0), sy(room.L), room.W * T.s, room.L * T.s);
  const sl = res && res.slices && res.slices.xy;
  if (sl && Math.abs(res.slices.at[2] - s.talker[2]) < 1e-6 && res._room === `${room.W},${room.L},${room.H}`) {
    const nx = sl.u.length, ny = sl.v.length, img = ctx.createImageData(nx, ny);
    const rng = v.dbRange || 20;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const d = sl.db[j][i];
      const k = ((ny - 1 - j) * nx + i) * 4;
      if (d == null) { img.data[k + 3] = 0; continue; }
      const t = (d + rng) / rng;
      const c = heatRGB(t);
      img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2];
      img.data[k + 3] = t <= 0 ? 90 : 235;
    }
    const off = new OffscreenCanvas(nx, ny);
    off.getContext("2d").putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    const hx = room.W / (nx - 1) / 2, hy = room.L / (ny - 1) / 2;
    ctx.save(); ctx.beginPath(); ctx.rect(sx(0), sy(room.L), room.W * T.s, room.L * T.s); ctx.clip();
    ctx.drawImage(off, sx(-hx), sy(room.L + hy), (room.W + 2 * hx) * T.s, (room.L + 2 * hy) * T.s);
    ctx.restore();
    document.getElementById("planLegend").innerHTML = `XY slice at z = ${res.slices.at[2].toFixed(2)} m · 0 to −${rng} dB<br><span style="opacity:.8">${store.view.freqMode === "single" ? "single frequency" : "all frequencies"}</span>`;
  }
  // 1 m grid
  ctx.strokeStyle = "#ffffff0d"; ctx.lineWidth = 1; ctx.beginPath();
  for (let x = 1; x < room.W; x++) { ctx.moveTo(sx(x), sy(0)); ctx.lineTo(sx(x), sy(room.L)); }
  for (let y = 1; y < room.L; y++) { ctx.moveTo(sx(0), sy(y)); ctx.lineTo(sx(room.W), sy(y)); }
  ctx.stroke();
  // -3 dB footprint from the cuts
  if (res && res.cuts && res._room === `${room.W},${room.L},${room.H}`) {
    const cx = res.cuts.x.w3, cy = res.cuts.y.w3, t = res._talker || s.talker;
    if (cx.w > 0 && cy.w > 0) {
      ctx.strokeStyle = "#ffffffcc"; ctx.setLineDash([4, 3]); ctx.lineWidth = 1.2; ctx.beginPath();
      ctx.ellipse(sx(t[0] + (cx.lo + cx.hi) / 2), sy(t[1] + (cy.lo + cy.hi) / 2), Math.max(2, (cx.w / 2) * T.s), Math.max(2, (cy.w / 2) * T.s), 0, 0, 2 * Math.PI);
      ctx.stroke(); ctx.setLineDash([]);
    }
  }
  // walls
  const walls = { y0: [[0, 0], [room.W, 0]], x1: [[room.W, 0], [room.W, room.L]], y1: [[0, room.L], [room.W, room.L]], x0: [[0, 0], [0, room.L]] };
  ctx.lineWidth = 3; ctx.strokeStyle = "#3d5170";
  for (const [w, [a, b]] of Object.entries(walls)) {
    ctx.beginPath(); ctx.moveTo(sx(a[0]), sy(a[1])); ctx.lineTo(sx(b[0]), sy(b[1])); ctx.stroke();
  }
  ctx.fillStyle = "#8ea3c0"; ctx.font = "600 11px Inter, system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(`A · ${room.W.toFixed(2)} m`, sx(room.W / 2), sy(0) + 22);
  ctx.fillText(`C · ${room.W.toFixed(2)} m`, sx(room.W / 2), sy(room.L) - 20);
  ctx.save(); ctx.translate(sx(0) - 22, sy(room.L / 2)); ctx.rotate(-Math.PI / 2); ctx.fillText(`D · ${room.L.toFixed(2)} m`, 0, 0); ctx.restore();
  ctx.save(); ctx.translate(sx(room.W) + 22, sy(room.L / 2)); ctx.rotate(Math.PI / 2); ctx.fillText(`B · ${room.L.toFixed(2)} m`, 0, 0); ctx.restore();
  // profiles
  ctx.strokeStyle = "#9fb3cfcc"; ctx.lineWidth = 4; ctx.lineCap = "butt";
  for (const p of s.profiles || []) {
    const o = -7 / T.s;   // just outside the wall line, so the mics don't hide it
    const a = micPos({ wall: p.wall, along: p.a, h: 0, off: o }, room), b = micPos({ wall: p.wall, along: p.b, h: 0, off: o }, room);
    ctx.beginPath(); ctx.moveTo(sx(a[0]), sy(a[1])); ctx.lineTo(sx(b[0]), sy(b[1])); ctx.stroke();
  }
  // camera footprint
  if (v.showCamera && s.camera.on) drawCamera(s.camera);
  const pos = s.mics.map((m) => micPos(m, room));
  // cables
  if (v.showCables) {
    s.mics.forEach((m, i) => {
      if (!m.on) return;
      const u = s.units.find((q) => q.name === m.unit); if (!u) return;
      const up = unitPos(u, room), p = pos[i], c = cableLen(m, s.units, room);
      ctx.strokeStyle = c > CABLE_LIMIT ? "#f87171" : unitColor(m.unit, s.units) + "99";
      ctx.setLineDash(c > CABLE_LIMIT ? [4, 3] : []); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(sx(up[0]), sy(up[1])); ctx.lineTo(sx(p[0]), sy(up[1])); ctx.lineTo(sx(p[0]), sy(p[1])); ctx.stroke();
    });
    ctx.setLineDash([]);
  }
  // paths
  if (v.paths !== "off") {
    const t = s.talker;
    ctx.lineWidth = 0.8;
    s.mics.forEach((m, i) => {
      if (!m.on) return;
      ctx.strokeStyle = "#22ff9a55";
      ctx.beginPath(); ctx.moveTo(sx(t[0]), sy(t[1])); ctx.lineTo(sx(pos[i][0]), sy(pos[i][1])); ctx.stroke();
      if (v.paths === "first") {
        ctx.strokeStyle = "#facc1530";
        for (const w of ["x0", "x1", "y0", "y1"]) {
          const q = reflectionPoint(t, pos[i], room, w); if (!q) continue;
          ctx.beginPath(); ctx.moveTo(sx(t[0]), sy(t[1])); ctx.lineTo(sx(q[0]), sy(q[1])); ctx.lineTo(sx(pos[i][0]), sy(pos[i][1])); ctx.stroke();
        }
      }
    });
  }
  // units
  s.units.forEach((u) => {
    const p = unitPos(u, room);
    ctx.fillStyle = unitColor(u.name, s.units); ctx.strokeStyle = "#000";
    ctx.fillRect(sx(p[0]) - 7, sy(p[1]) - 7, 14, 14); ctx.strokeRect(sx(p[0]) - 7, sy(p[1]) - 7, 14, 14);
    ctx.fillStyle = "#000"; ctx.font = "700 10px Inter, system-ui"; ctx.fillText(u.name, sx(p[0]), sy(p[1]) + 0.5);
  });
  // mics
  const rules = checkRules(s);
  const sel = new Set(v.selected);
  ctx.font = "10px Inter, system-ui";
  s.mics.forEach((m, i) => {
    const p = pos[i], X = sx(p[0]), Y = sy(p[1]);
    const flags = rules.perMic.get(i) || [];
    const r = sel.has(i) ? 7.5 : 6;
    ctx.beginPath(); ctx.arc(X, Y, r, 0, 2 * Math.PI);
    ctx.fillStyle = m.on ? micColor(m, i) : "#2a3240"; ctx.fill();
    ctx.lineWidth = sel.has(i) ? 2.5 : 1.5;
    ctx.strokeStyle = flags.some((f) => f.level === "err") ? "#f87171" : flags.length ? "#fbbf24" : sel.has(i) ? "#fff" : m.on ? "#0008" : OFF;
    ctx.stroke();
    if (hover && hover.kind === "mic" && hover.i === i) { ctx.beginPath(); ctx.arc(X, Y, r + 4, 0, 2 * Math.PI); ctx.strokeStyle = "#ffffff88"; ctx.lineWidth = 1; ctx.stroke(); }
    if (v.labels !== "off") {
      const txt = v.labels === "full" ? `${m.name} ${(m.h * 100).toFixed(0)}` : m.name;
      const nrm = inward(m, p, room);
      ctx.fillStyle = m.on ? "#dfe8f3" : "#6b7585";
      ctx.fillText(txt, X + nrm[0] * 16, Y - nrm[1] * 16);
    }
  });
  // impaired positions (true mic positions)
  if (res && res.mics_true && v.labels === "full") {
    ctx.fillStyle = "#ffffffaa";
    res.mics_true.forEach((p) => { ctx.fillRect(sx(p[0]) - 1, sy(p[1]) - 1, 2, 2); });
  }
  // ghost and peak
  const f = res && res.focus;
  if (f && f.ghost_at && res._room === `${room.W},${room.L},${room.H}` && Math.abs(f.ghost_at[2] - s.talker[2]) < 0.05) {
    const X = sx(f.ghost_at[0]), Y = sy(f.ghost_at[1]);
    ctx.strokeStyle = "#ff7ad9"; ctx.setLineDash([3, 3]); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(X, Y, 11, 0, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = "#ff7ad9"; ctx.fillText(`ghost ${f.ghost_db.toFixed(1)} dB`, X, Y - 18);
  }
  // interferers
  s.interferers.forEach((q, i) => {
    const X = sx(q.pos[0]), Y = sy(q.pos[1]);
    ctx.strokeStyle = q.on ? INTERF : OFF; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(X - 6, Y - 6); ctx.lineTo(X + 6, Y + 6); ctx.moveTo(X + 6, Y - 6); ctx.lineTo(X - 6, Y + 6); ctx.stroke();
    ctx.fillStyle = q.on ? INTERF : OFF; ctx.fillText(`✕${i + 1}`, X + 14, Y - 10);
  });
  // talker
  const t = s.talker, X = sx(t[0]), Y = sy(t[1]);
  ctx.fillStyle = TALKER; ctx.strokeStyle = "#000"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(X, Y - 9); ctx.lineTo(X + 9, Y); ctx.lineTo(X, Y + 9); ctx.lineTo(X - 9, Y); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = TALKER; ctx.fillText(`talker z ${t[2].toFixed(2)}`, X, Y + 19);
  // box select
  if (box) {
    ctx.strokeStyle = "#4fd1ff"; ctx.setLineDash([4, 3]); ctx.lineWidth = 1;
    ctx.strokeRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0); ctx.setLineDash([]);
  }
  // scale bar
  ctx.strokeStyle = "#8ea3c0"; ctx.lineWidth = 2;
  const bx = 10, by = 14;
  ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + T.s, by); ctx.stroke();
  ctx.fillStyle = "#8ea3c0"; ctx.textAlign = "left"; ctx.fillText("1 m", bx + T.s + 6, by);
}

function inward(m, p, room) {
  switch (m.wall) {
    case "y0": return [0, 1]; case "y1": return [0, -1]; case "x0": return [1, 0]; case "x1": return [-1, 0];
    default: return [0, 1];
  }
}

function drawCamera(c) {
  const yaw = (c.yaw * Math.PI) / 180, half = ((c.hfov || 65) * Math.PI) / 360;
  const [r0, r1] = c.range || [0.5, 4];
  const X = sx(c.pos[0]), Y = sy(c.pos[1]);
  // canvas y is flipped: angle a in world -> -a on screen
  ctx.save();
  ctx.beginPath();
  ctx.arc(X, Y, r1 * T.s, -(yaw + half), -(yaw - half));
  ctx.arc(X, Y, r0 * T.s, -(yaw - half), -(yaw + half), true);
  ctx.closePath();
  ctx.fillStyle = "#4fd1ff12"; ctx.fill();
  ctx.strokeStyle = "#4fd1ff55"; ctx.lineWidth = 1; ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(X, Y, 3 * T.s, -(yaw + half), -(yaw - half)); ctx.strokeStyle = "#4fd1ff22"; ctx.stroke();
  ctx.restore();
  ctx.fillStyle = "#4fd1ff";
  ctx.beginPath(); ctx.moveTo(X + Math.cos(yaw) * 10, Y - Math.sin(yaw) * 10);
  ctx.lineTo(X + Math.cos(yaw + 2.5) * 8, Y - Math.sin(yaw + 2.5) * 8); ctx.lineTo(X + Math.cos(yaw - 2.5) * 8, Y - Math.sin(yaw - 2.5) * 8); ctx.closePath(); ctx.fill();

}

// ----------------------------------------------------------------- interaction
function hit(px, py) {
  const s = store.state, room = s.room, R = 10;
  const near = (p) => Math.hypot(sx(p[0]) - px, sy(p[1]) - py) <= R;
  if (Math.hypot(sx(s.talker[0]) - px, sy(s.talker[1]) - py) <= 14) return { kind: "talker" };   // a bigger grab area: it is the thing moved most
  for (let i = s.interferers.length - 1; i >= 0; i--) if (near(s.interferers[i].pos)) return { kind: "interf", i };
  let best = null, bd = R;
  s.mics.forEach((m, i) => {
    const p = micPos(m, room), d = Math.hypot(sx(p[0]) - px, sy(p[1]) - py);
    if (d <= bd) { bd = d; best = { kind: "mic", i }; }
  });
  if (best) return best;
  for (let i = 0; i < s.units.length; i++) if (near(unitPos(s.units[i], room))) return { kind: "unit", i };
  if (s.camera.on && store.view.showCamera && near(s.camera.pos)) return { kind: "camera" };
  return null;
}

function local(e) { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

function onDown(e) {
  if (e.button !== 0) return;
  const [px, py] = local(e);
  const h = hit(px, py);
  if (h) {
    drag = { ...h, moved: false, x0: px, y0: py, shift: e.shiftKey || e.metaKey };
    cv.style.cursor = "grabbing";
  } else if (e.shiftKey) {
    box = { x0: px, y0: py, x1: px, y1: py };
  } else {
    drag = { kind: "none", moved: false, x0: px, y0: py };
  }
  e.preventDefault();
}

function onMove(e) {
  if (!cv) return;
  const [px, py] = local(e);
  if (box) { box.x1 = px; box.y1 = py; drawPlan(); return; }
  if (drag && drag.kind !== "none") {
    if (!drag.moved && Math.hypot(px - drag.x0, py - drag.y0) < 3) return;
    if (!drag.moved) { drag.moved = true; store.beginDrag(); }
    const room = store.state.room;
    const x = round(clamp(wx(px), 0, room.W), 3), y = round(clamp(wy(py), 0, room.L), 3);
    store.mutate((s) => {
      if (drag.kind === "talker") { s.talker[0] = round(x, 2); s.talker[1] = round(y, 2); }
      else if (drag.kind === "interf") { s.interferers[drag.i].pos[0] = round(x, 2); s.interferers[drag.i].pos[1] = round(y, 2); }
      else if (drag.kind === "camera") { s.camera.pos[0] = round(x, 2); s.camera.pos[1] = round(y, 2); }
      else if (drag.kind === "unit") { const u = s.units[drag.i]; u.along = round(u.wall === "y0" || u.wall === "y1" ? x : y, 3); }
      else if (drag.kind === "mic") {
        const m = s.mics[drag.i];
        if (isWall(m.wall)) m.along = round(clamp(m.wall === "y0" || m.wall === "y1" ? x : y, 0, wallLen(room, m.wall)), 3);
        else { m.x = x; m.y = y; }
      }
    }, "drag:" + drag.kind, { live: true });
    showTip(px, py, drag);
    return;
  }
  if (drag) return;
  const h = hit(px, py);
  const changed = JSON.stringify(h) !== JSON.stringify(hover);
  hover = h;
  cv.style.cursor = h ? "grab" : "default";
  if (h) showTip(px, py, h); else tip.classList.add("hidden");
  if (changed) drawPlan();
}

function onUp(e) {
  if (box) {
    const [x0, x1] = [Math.min(box.x0, box.x1), Math.max(box.x0, box.x1)], [y0, y1] = [Math.min(box.y0, box.y1), Math.max(box.y0, box.y1)];
    const room = store.state.room;
    const sel = new Set(store.view.selected);
    store.state.mics.forEach((m, i) => { const p = micPos(m, room); const X = sx(p[0]), Y = sy(p[1]); if (X >= x0 && X <= x1 && Y >= y0 && Y <= y1) sel.add(i); });
    box = null;
    store.setView({ selected: [...sel] }, "select");
    return;
  }
  if (!drag) return;
  const d = drag; drag = null;
  cv.style.cursor = "default";
  if (d.moved) {
    if (d.kind === "mic") store.state.gen.shape = "free";
    store.endDrag("drag:" + d.kind);
  } else if (d.kind === "mic") {
    const sel = new Set(d.shift ? store.view.selected : []);
    sel.has(d.i) && d.shift ? sel.delete(d.i) : sel.add(d.i);
    store.setView({ selected: [...sel] }, "select");
  } else if (d.kind === "none") {
    if (store.view.selected.length) store.setView({ selected: [] }, "select");
  }
}

function onContext(e) {
  e.preventDefault();
  const [px, py] = local(e);
  const h = hit(px, py);
  if (h && h.kind === "mic") store.mutate((s) => { s.mics[h.i].on = !s.mics[h.i].on; }, "onoff");
  else if (h && h.kind === "interf") store.mutate((s) => { s.interferers[h.i].on = !s.interferers[h.i].on; }, "interf");
}

function onDbl(e) {
  const [px, py] = local(e);
  if (hit(px, py)) return;
  const room = store.state.room;
  const x = wx(px), y = wy(py);
  if (x < 0 || y < 0 || x > room.W || y > room.L) return;
  store.mutate((s) => { s.talker[0] = round(x, 2); s.talker[1] = round(y, 2); }, "talker");
}

function showTip(px, py, h) {
  const s = store.state, room = s.room;
  let t = "";
  if (h.kind === "mic") {
    const m = s.mics[h.i], p = micPos(m, room), c = cableLen(m, s.units, room);
    const flags = checkRules(s).perMic.get(h.i) || [];
    t = `${m.name} ${m.on ? "" : "(off)"}\n${isWall(m.wall) ? `wall ${WALL_NAME[m.wall]} · ${(m.along * 100).toFixed(0)} cm from corner` : WALL_NAME[m.wall]}\nheight ${(m.h * 100).toFixed(0)} cm · (${p.map((v) => v.toFixed(2)).join(", ")})\nunit ${m.unit} in ${m.input} ${splitter(m.input)}${c != null ? ` · cable ${c.toFixed(2)} m` : ""}${flags.length ? "\n" + flags.map((f) => "⚠ " + f.text).join("\n") : ""}\nright-click: on/off`;
  } else if (h.kind === "talker") t = `Talker (${s.talker.map((v) => v.toFixed(2)).join(", ")})\ndrag to move it · double-click anywhere to jump there\nheight: Setup › Sources, or Shift-drag it in 3-D`;
  else if (h.kind === "interf") { const q = s.interferers[h.i]; t = `Interferer ✕${h.i + 1} ${q.level_db} dB\n(${q.pos.map((v) => v.toFixed(2)).join(", ")})\nright-click: on/off`; }
  else if (h.kind === "unit") { const u = s.units[h.i]; t = `Pi unit ${u.name}\nwall ${WALL_NAME[u.wall]} · ${(u.along * 100).toFixed(0)} cm · h ${(u.h * 100).toFixed(0)} cm`; }
  else if (h.kind === "camera") t = `Camera D415\n(${s.camera.pos.map((v) => v.toFixed(2)).join(", ")}) yaw ${s.camera.yaw}°`;
  tip.textContent = t;
  tip.classList.remove("hidden");
  tip.style.left = Math.min(px + 14, T.w - 220) + "px";
  tip.style.top = Math.max(4, py - 10) + "px";
}
