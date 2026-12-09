// Talking to the engine. Two kinds, same answers:
// * "server": the FocusSim Python server on this computer (FocusSim.command), fastest;
// * "browser": the online version, where the same Python runs in this page (pyengine.js).
// chooseEngine() picks the server when one answers, else the browser engine.

let kind = null, browser = null;

export async function chooseEngine() {
  if (kind) return kind;
  const meta = document.querySelector('meta[name="focussim-engine"]');   // set by tools/build_site.py
  if (meta) kind = meta.content;
  else try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const r = await fetch("api/info", { signal: ctrl.signal, cache: "no-store" });
    clearTimeout(t);
    const j = r.ok ? await r.json().catch(() => null) : null;
    kind = j && j.name === "FocusSim" ? "server" : "browser";
  } catch { kind = "browser"; }
  if (kind === "browser") {
    browser = await import("./pyengine.js");
    browser.start().catch(() => {});      // begin loading Python now; calls wait for it
  }
  return kind;
}

export const engineKind = () => kind;
// true while the in-browser engine is still loading (the first visit downloads ~30 MB)
export const engineLoading = () => kind === "browser" && !browser.isReady();

async function call(method, url, body, signal) {
  const r = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  if (!r.ok) {
    let msg = data && data.detail ? data.detail : `${r.status} ${r.statusText}`;
    if (Array.isArray(msg)) msg = msg.map((d) => `${(d.loc || []).join(".")}: ${d.msg}`).join("; ");
    throw new Error(msg);
  }
  return data;
}

const B = () => browser;
export const api = {
  info: () => (kind === "browser" ? B().info() : call("GET", "/api/info")),
  analyze: (req, signal) => (kind === "browser" ? B().analyze(req, signal) : call("POST", "/api/analyze", req, signal)),
  voxels: (req, signal) => (kind === "browser" ? B().voxels(req, signal) : call("POST", "/api/voxels", req, signal)),
  scenarios: () => (kind === "browser" ? B().scenarios() : call("GET", "/api/scenarios")),
  scenario: (k, file) => (kind === "browser" ? B().scenario(k, file) : call("GET", `/api/scenarios/${k}/${encodeURIComponent(file)}`)),
  saveScenario: (name, body) => (kind === "browser" ? B().saveScenario(name, body) : call("POST", `/api/scenarios/user/${encodeURIComponent(name)}`, body)),
  startJob: (k, req) => call("POST", `/api/jobs/${k}`, req),
  job: (id) => call("GET", `/api/jobs/${id}`),
  cancelJob: (id) => call("POST", `/api/jobs/${id}/cancel`),
};

// Start a job and follow it. onProgress(job) gets { progress, message, seconds }.
// Returns { promise, cancel }.
export function runJob(k, req, onProgress) {
  if (kind === "browser") return B().runJob(k, req, onProgress);
  let id = null, stopped = false;
  const promise = (async () => {
    const j = await api.startJob(k, req);
    id = j.id;
    for (;;) {
      await new Promise((res) => setTimeout(res, 250));
      const s = await api.job(id);
      onProgress && onProgress(s);
      if (s.status === "done") return s.result;
      if (s.status === "error") throw new Error(s.error || "The job failed.");
      if (s.status === "cancelled" || stopped) throw new Error("Cancelled.");
    }
  })();
  return { promise, cancel: () => { stopped = true; if (id) api.cancelJob(id).catch(() => {}); } };
}
