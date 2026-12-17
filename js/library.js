// "My simulations": saves kept inside the website, in this browser on this computer
// (IndexedDB: survives closing the page, holds far more than localStorage; only this
// browser sees it). Each record is a whole saved simulation, the same object a
// downloaded file holds, so it can also be downloaded later. Keyed by name.

const DB_NAME = "focussim", STORE = "sims";
const OLD_KEY = "focussim.userScenarios", MOVED_KEY = "focussim.userScenarios.moved";
let dbp = null;

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("This browser does not let websites keep data (private window?). Use Save as file instead."));
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "name" });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(new Error(`Saving in this browser is not available: ${r.error && r.error.message}`));
      r.onblocked = () => reject(new Error("FocusSim is open in another tab with an older version: close that tab and try again."));
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Saving was stopped (is the disk full?)."));
  });
}

export async function list() {
  await moveOldSaves();
  const all = await run("readonly", (s) => s.getAll());
  return all.sort((a, b) => String(b.saved_at || "").localeCompare(String(a.saved_at || "")));
}
export const get = (name) => run("readonly", (s) => s.get(name));
export const remove = (name) => run("readwrite", (s) => s.delete(name));

// Save (or replace, same name) a simulation object. Returns true when it replaced one.
export async function put(sim, info) {
  const had = await get(sim.name);
  await run("readwrite", (s) => s.put({ name: sim.name, saved_at: sim.saved_at, info, sim }));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});   // ask the browser not to clear it when space is short
  return !!had;
}

// Scenarios kept by the old "Save as…" (setup only, in localStorage) join the list once.
async function moveOldSaves() {
  let old;
  try {
    if (localStorage.getItem(MOVED_KEY)) return;
    old = JSON.parse(localStorage.getItem(OLD_KEY) || "{}");
  } catch { return; }
  for (const [file, scenario] of Object.entries(old || {})) {
    if (!scenario || !scenario.room) continue;
    const name = scenario.name || file;
    if (await get(name)) continue;
    const sim = { format: "focussim-simulation", version: 1, saved_at: null, name, scenario, results: {} };
    await run("readwrite", (s) => s.put({ name, saved_at: null, info: { mics: (scenario.mics || []).filter((m) => m.on).length, results: [] }, sim }));
  }
  try { localStorage.setItem(MOVED_KEY, "1"); } catch { /* storage off */ }
}
