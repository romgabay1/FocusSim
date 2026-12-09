// The right "Focus analytics" panel.
import { store } from "./state.js";
import { checkRules, WALL_NAME } from "./geometry.js";
import { plotBase, axisStyle, KEEP_COLORS, ACCENT } from "./colors.js";

const $ = (s) => document.querySelector(s);
const fmt = (v, d = 1) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));
const cls = (v, goal) => (v == null ? "" : v > goal ? "good" : v > goal - 3 ? "meh" : "bad");
const cfg = { displayModeBar: false, responsive: true };

export const hist = { back: [], kept: [] };

export function initRight(onKeep) {
  $("#right").innerHTML = `
    <div class="rhead"><h2>FOCUS ANALYTICS</h2>
      <div><button id="btnKeep" title="Keep the current cuts as a reference">KEEP</button> <button id="btnClearKeep" class="small">Clear</button></div></div>
    <div class="keeps" id="keeps"></div>
    <div class="card" id="cardGoal"></div>
    <div class="card" id="cardSize"></div>
    <div class="card"><h4><span>X — across</span><span class="v" id="hX"></span></h4><div class="cut" id="cutX"></div></div>
    <div class="card"><h4><span>Y — along</span><span class="v" id="hY"></span></h4><div class="cut" id="cutY"></div></div>
    <div class="card"><h4><span>Z — height</span><span class="v" id="hZ"></span></h4><div class="cut" id="cutZ"></div></div>
    <div class="card"><h4><span>Isolation vs interferer distance</span>
      <select id="isoBand"><option value="broad">All frequencies</option><option value="low">≤ 1 kHz</option><option value="high">&gt; 1 kHz</option></select></h4>
      <div id="isoPlot" style="height:170px"></div></div>
    <div class="card"><h4><span>Array gain vs one mic</span><span class="small" id="hW"></span></h4><div id="wngPlot" style="height:130px"></div></div>
    <div class="card" id="cardRoom"></div>
    <div class="card" id="cardRules"></div>`;
  $("#btnKeep").onclick = onKeep;
  $("#btnClearKeep").onclick = () => { hist.kept = []; renderRight(store._result); };
  $("#isoBand").value = store.view.isoBand;
  $("#isoBand").onchange = (e) => { store.setView({ isoBand: e.target.value }, "view:iso"); renderRight(store._result); };
  $("#keeps").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-k]"); if (!b) return;
    hist.kept.splice(+b.dataset.k, 1); renderRight(store._result);
  });
}

export function renderRules() {
  const r = checkRules(store.state);
  const errs = r.list.filter((x) => x.level === "err"), warns = r.list.filter((x) => x.level === "warn");
  $("#cardRules").innerHTML = `<h4><span>Rule checks</span><span>${errs.length ? `<span class="badge bad">${errs.length} error${errs.length > 1 ? "s" : ""}</span>` : ""} ${warns.length ? `<span class="badge na" style="color:var(--warn)">${warns.length} warning${warns.length > 1 ? "s" : ""}</span>` : ""}${!r.list.length ? '<span class="badge ok">✔ all good</span>' : ""}</span></h4>
    ${r.list.length ? `<ul class="ruleslist">${[...errs, ...warns].slice(0, 14).map((x) => `<li class="${x.level}">${x.text}</li>`).join("")}${r.list.length > 14 ? `<li>… ${r.list.length - 14} more</li>` : ""}</ul>` : '<div class="small">Spacing, corners, profiles, 8 inputs per unit, cable reach and room bounds are fine.</div>'}`;
  const rs = $("#rulesSummary");
  rs.innerHTML = errs.length || warns.length ? `<span class="e">${errs.length ? `✘ ${errs.length}` : ""}</span> <span class="w">${warns.length ? `⚠ ${warns.length}` : ""}</span> rule checks` : '<span class="o">✔ rule checks</span>';
}

export function renderRight(r) {
  renderRules();
  const s = store.state;
  $("#keeps").innerHTML = hist.kept.map((k, i) => `<span class="k" style="border-color:${k.color};color:${k.color}">${k.label}<button data-k="${i}">✕</button></span>`).join("");
  if (!r) {
    $("#cardGoal").innerHTML = '<h4>Waiting for the first result…</h4>';
    return;
  }
  const goal = s.goals.iso_db;
  const at = r.isolation?.at || {};
  const med = (k) => at[k]?.full?.median;
  const pass = ["0.25", "0.5", "1.0"].every((k) => med(k) != null && med(k) > goal);
  const ints = r.isolation?.interferers || [];
  const activeInts = s.interferers.filter((q) => q.on);
  $("#cardGoal").innerHTML = `
    <h4><span>Goal 1 · isolation &gt; ${goal} dB up to 1 m</span>${r.isolation ? `<span class="badge ${pass ? "ok" : "bad"}">${pass ? "✔ PASS" : "✘ FAIL"}</span>` : ""}</h4>
    <div class="chips">${["0.25", "0.5", "1.0"].map((k) => `<div class="chip" title="Median over directions at mouth height, with reflections and late reverb. Early reflections only: ${fmt(at[k]?.early?.median)} dB">
      <div class="k">r = ${k} m</div><div class="val ${cls(med(k), goal)}">${fmt(med(k))} dB</div><div class="w">worst ${fmt(at[k]?.full?.worst)} · early ${fmt(at[k]?.early?.median)}</div></div>`).join("")}</div>
    ${ints.length ? `<div class="small" style="margin-top:5px">${ints.map((q, i) => `<span style="color:var(--interf)">✕${i + 1}</span> at ${fmt(q.dist_m, 2)} m: <b class="${cls(q.full, goal)}">${fmt(q.full)} dB</b> <span class="small">(early ${fmt(q.early)})</span>`).join(" · ")}</div>` : ""}
    <div class="small" style="margin-top:4px">${r.env.late_db != null ? `Late reverb caps this: without it, ${fmt(at["1.0"]?.early?.median)} dB at 1 m.` : ""} ${s.bf.kind.startsWith("das") ? `DAS tops out near 10·log10(${r.n_mics}) = ${fmt(10 * Math.log10(r.n_mics))} dB.` : ""}</div>`;

  const c = r.cuts;
  const w = (ax) => c[ax].w3;
  const wtxt = (ax) => `${w(ax).open ? "≥" : ""}${fmt(w(ax).w * 100, 0)} cm`;
  const f = r.focus || {};
  const tol = s.goals.w4_cm / 100;
  $("#cardSize").innerHTML = `
    <h4><span>Focus size at −3 dB</span><span class="small">${r.peak && r.peak.db > 0.5 && r.peak.shift_cm > 2 ? `<span class="meh">peak +${fmt(r.peak.db)} dB, ${fmt(r.peak.shift_cm, 0)} cm off the talker</span>` : "peak on the talker"}</span></h4>
    <div class="chips">${["x", "y", "z"].map((ax) => `<div class="chip" title="−6 dB: ${fmt(c[ax].w6.w * 100, 0)} cm, −10 dB: ${fmt(c[ax].w10.w * 100, 0)} cm${w(ax).open ? " (runs into the room edge)" : ""}">
      <div class="k">Δ${ax.toUpperCase()}</div><div class="val">${wtxt(ax)}</div><div class="w">−6 dB ${fmt(c[ax].w6.w * 100, 0)} cm</div></div>`).join("")}</div>
    <div class="kv" style="margin-top:5px">
      <span>−3 dB area (talker height)</span><span>${f.area3_m2 != null ? fmt(f.area3_m2, 3) + " m²" : "—"}</span>
      <span>Strongest other spot</span><span>${f.ghost_db != null ? `<b class="${f.ghost_db > -3 ? "bad" : f.ghost_db > -6 ? "meh" : "good"}">${fmt(f.ghost_db)} dB</b> at (${f.ghost_at.map((v) => v.toFixed(1)).join(", ")})` : "—"}</span>
      <span>Goal 4 test window</span><span>measured ΔX ${fmt(Math.max(0, w("x").w - tol) * 100, 0)}–${fmt((w("x").w + tol) * 100, 0)}, ΔY ${fmt(Math.max(0, w("y").w - tol) * 100, 0)}–${fmt((w("y").w + tol) * 100, 0)} cm</span>
    </div>`;

  // cuts
  for (const ax of ["x", "y", "z"]) {
    $("#h" + ax.toUpperCase()).textContent = `Δ${ax.toUpperCase()} = ${wtxt(ax)}`;
    const traces = [];
    const add = (res, name, color, dash, width = 1.4) => {
      if (!res || !res.cuts) return;
      traces.push({ x: res.cuts.t.map((t) => t * 100), y: res.cuts[ax].db, type: "scatter", mode: "lines", name, line: { color, dash, width }, hovertemplate: "%{x:.0f} cm: %{y:.1f} dB<extra>" + name + "</extra>" });
    };
    hist.back.forEach((b, i) => add(b, `Back ${i + 1}`, i ? "#4a5568" : "#718096", i ? "dot" : "dash", 1));
    hist.kept.forEach((k) => add(k.r, k.label, k.color, "dash", 1.2));
    add(r, "Current", ACCENT, "solid", 2);
    const lw = w(ax);
    const shapes = [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: -3, y1: -3, line: { color: "#ffffff55", dash: "dot", width: 1 } }];
    if (lw.w > 0) shapes.push({ type: "rect", x0: lw.lo * 100, x1: lw.hi * 100, y0: -3, y1: 0.5, fillcolor: "#4fd1ff22", line: { width: 0 } });
    Plotly.react("cut" + ax.toUpperCase(), traces, {
      ...plotBase(), margin: { l: 34, r: 6, t: 4, b: 22 }, showlegend: false, shapes,
      xaxis: { ...axisStyle(), title: { text: "" }, ticksuffix: " cm", range: [-((c.t[c.t.length - 1]) * 100), c.t[c.t.length - 1] * 100] },
      yaxis: { ...axisStyle(), range: [-30, 2], dtick: 10 },
    }, cfg);
  }

  // isolation
  const band = store.view.isoBand;
  const iso = r.isolation?.bands?.[band] || r.isolation?.bands?.broad;
  if (iso) {
    const rr = r.isolation.r;
    Plotly.react("isoPlot", [
      { x: rr, y: iso.full.median, name: "median", line: { color: ACCENT, width: 2 } },
      { x: rr, y: iso.full.worst, name: "worst direction", line: { color: "#f87171", width: 1.2, dash: "dot" } },
      { x: rr, y: iso.early.median, name: "no late reverb", line: { color: "#a0aec0", width: 1.2, dash: "dash" } },
    ], {
      ...plotBase(), margin: { l: 34, r: 6, t: 4, b: 26 }, legend: { orientation: "h", y: 1.12, x: 0, font: { size: 10 } },
      xaxis: { ...axisStyle(), ticksuffix: " m", range: [0.1, 1.5] }, yaxis: { ...axisStyle(), ticksuffix: "" },
      shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: goal, y1: goal, line: { color: "#34d39988", dash: "dash", width: 1 } },
        ...[0.25, 0.5, 1].map((x) => ({ type: "line", yref: "paper", x0: x, x1: x, y0: 0, y1: 1, line: { color: "#ffffff18", width: 1 } }))],
    }, cfg);
  }

  // array gain
  const a = r.array;
  if (a) {
    $("#hW").textContent = `WNG ${fmt(a.wng_mean_db)} dB · DI ${fmt(a.di_mean_db)} dB`;
    Plotly.react("wngPlot", [
      { x: a.f, y: a.wng_db, name: "White-noise gain", line: { color: "#facc15", width: 1.6 }, mode: "lines+markers", marker: { size: 3 } },
      { x: a.f, y: a.di_db, name: "Directivity (diffuse)", line: { color: "#c084fc", width: 1.6 }, mode: "lines+markers", marker: { size: 3 } },
    ], {
      ...plotBase(), margin: { l: 34, r: 6, t: 4, b: 26 }, legend: { orientation: "h", y: 1.18, x: 0, font: { size: 10 } },
      xaxis: { ...axisStyle(), ticksuffix: " Hz", type: a.f.length > 1 && a.f[a.f.length - 1] / a.f[0] > 4 ? "log" : "linear" },
      yaxis: { ...axisStyle() },
      shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: 10 * Math.log10(r.n_mics), y1: 10 * Math.log10(r.n_mics), line: { color: "#ffffff33", dash: "dot", width: 1 } }],
    }, cfg);
  }

  const e = r.env;
  $("#cardRoom").innerHTML = `<h4><span>Room model</span><span class="small">${r.ms} ms</span></h4><div class="kv">
    <span>RT60 (Sabine)</span><span>${fmt(e.rt60_s, 2)} s · critical distance ${fmt(e.rc_m, 2)} m</span>
    <span>Reverberant level</span><span>${fmt(e.rev_db)} dB re 1 m (early ${fmt(e.early_db)}, late ${fmt(e.late_db)})</span>
    <span>Images per source</span><span>${e.n_images} · ${r.n_mics} mics on</span>
    <span>Speed of sound</span><span>${fmt(e.c_assumed, 1)} m/s${Math.abs(e.c_true - e.c_assumed) > 0.01 ? ` (real ${fmt(e.c_true, 1)})` : ""}</span></div>`;
}

export function keepCurrent() {
  const r = store._result;
  if (!r) return;
  if (hist.kept.length >= 4) hist.kept.shift();
  const n = (store._keepN = (store._keepN || 0) + 1);
  const label = `K${n}: ${r.n_mics} mics, ΔZ ${fmt(r.cuts.z.w3.w * 100, 0)}`;
  const used = new Set(hist.kept.map((k) => k.color));
  hist.kept.push({ label, r: { cuts: r.cuts }, color: KEEP_COLORS.find((c) => !used.has(c)) || KEEP_COLORS[0] });
  renderRight(r);
}

export { WALL_NAME };
