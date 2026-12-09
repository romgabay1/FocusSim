"""Longer computations (coverage maps, sweeps, comparisons, mic contribution) run as
background jobs, so the page can show progress and cancel them."""

import threading
import time
import traceback
import uuid

import numpy as np

from . import engine
from .engine import Scene, jsonable, region_talkers, talker_metrics


class Cancelled(Exception):
    pass


class Job:
    def __init__(self, kind):
        self.id = uuid.uuid4().hex[:10]
        self.kind = kind
        self.status = "running"
        self.progress = 0.0
        self.message = ""
        self.result = None
        self.error = None
        self.started = time.time()
        self.finished = None
        self._cancel = threading.Event()

    def step(self, frac, message=None):
        if self._cancel.is_set():
            raise Cancelled()
        self.progress = float(min(max(frac, 0.0), 1.0))
        if message is not None:
            self.message = message

    def cancel(self):
        self._cancel.set()

    def view(self, with_result=True):
        v = {"id": self.id, "kind": self.kind, "status": self.status, "progress": self.progress,
             "message": self.message, "error": self.error,
             "seconds": round((self.finished or time.time()) - self.started, 2)}
        if with_result and self.status == "done":
            v["result"] = self.result
        return v


JOBS: dict[str, Job] = {}
LOCK = threading.Lock()
KEEP = 30


def submit(kind, fn, *args):
    job = Job(kind)
    with LOCK:
        JOBS[job.id] = job
        old = sorted(JOBS.values(), key=lambda j: j.started)[:-KEEP]
        for j in old:
            JOBS.pop(j.id, None)

    def run():
        try:
            job.result = jsonable(fn(job, *args))
            job.progress = 1.0
            job.status = "done"
        except Cancelled:
            job.status = "cancelled"
        except Exception as e:                      # shown to the user, not swallowed
            job.status = "error"
            job.error = f"{type(e).__name__}: {e}"
            traceback.print_exc()
        finally:
            job.finished = time.time()

    threading.Thread(target=run, daemon=True).start()
    return job


def get(job_id):
    return JOBS.get(job_id)


# ------------------------------------------------------------------ summaries
SUMMARY_KEYS = ("dx", "dy", "dz", "iso25", "iso50", "iso100", "iso100w", "iso100_early", "wng", "di", "ghost")


def summarize(m, goal_db):
    """Median / worst-10% / best-10% of every metric, and the share of talker
    positions that meet Goal 1 (isolation > goal at 0.25, 0.5 and 1 m)."""
    out = {}
    for k in SUMMARY_KEYS:
        if k not in m:
            continue
        v = np.asarray(m[k], dtype=float)
        v = v[np.isfinite(v)]
        if v.size == 0:
            out[k] = {"median": None, "p10": None, "p90": None}
            continue
        out[k] = {"median": float(np.median(v)), "p10": float(np.percentile(v, 10)),
                  "p90": float(np.percentile(v, 90))}
    n = len(m["iso100"])
    with np.errstate(invalid="ignore"):
        g1 = (np.nan_to_num(m["iso25"], nan=-99) > goal_db) & (np.nan_to_num(m["iso50"], nan=-99) > goal_db) \
            & (np.nan_to_num(m["iso100"], nan=-99) > goal_db)
        g100 = np.nan_to_num(m["iso100"], nan=-99) > goal_db
    out["goal1_pct"] = float(100 * g1.mean()) if n else None
    out["goal1_at1m_pct"] = float(100 * g100.mean()) if n else None
    out["n"] = n
    return out


def _talkers(sc, region, step, margin, z=None):
    if not region:
        return None, None, sc.talker[None]
    z = sc.talker[2] if z is None else z
    return region_talkers(sc.room, z, step, margin)


def ghost_grid(sc, z, step):
    """Horizontal grid at height z where a ghost could bother anyone: 0.5 m from the
    walls and at least 0.4 m from every mic."""
    lo, hi = engine.WALL_CLEAR, sc.room[:2] - engine.WALL_CLEAR
    if np.any(hi <= lo) or step <= 0:
        return None
    xs = np.arange(lo, hi[0] + 1e-9, step)
    ys = np.arange(lo, hi[1] + 1e-9, step)
    gx, gy = np.meshgrid(xs, ys)
    pts = np.stack([gx.ravel(), gy.ravel(), np.full(gx.size, z)], axis=1)
    far = np.min(np.linalg.norm(pts[:, None] - sc.mics[None], axis=-1), axis=1) >= engine.MIC_CLEAR
    return pts[far] if far.any() else None


# ---------------------------------------------------------------------- jobs
# Every job is split into a setup, independent parts and a cheap finish. The server
# runs the parts one after another in its background thread; the browser build
# (webapi.py) spreads them over several web workers. Same code, same numbers.

def _concat(parts):
    """Join per-talker metric lists from consecutive parts, in order."""
    parts = [p for p in parts if p]
    if not parts:
        return {}
    return {k: np.concatenate([np.asarray(p[k]) for p in parts]) for k in parts[0]}


def coverage_setup(req):
    sc = Scene(req)
    z = sc.talker[2] if req.z is None else float(req.z)
    xs, ys, pts = region_talkers(sc.room, z, req.step, req.margin)
    gg = ghost_grid(sc, z, req.ghost_step) if req.ghost_step > 0 else None
    return {"sc": sc, "z": z, "xs": xs, "ys": ys, "pts": pts, "gg": gg}


def coverage_part(req, k=0, n=1, progress=None, setup=None):
    """Metrics for share k of n of the talker positions."""
    st = setup or coverage_setup(req)
    idx = np.array_split(np.arange(len(st["pts"])), n)[k]
    if idx.size == 0:
        return {}
    return talker_metrics(st["sc"], st["pts"][idx], ghost_pts=st["gg"], progress=progress)


def coverage_finish(req, parts, setup=None):
    st = setup or coverage_setup(req)
    m = _concat(parts)
    shape = (len(st["ys"]), len(st["xs"]))
    maps = {k: np.round(np.asarray(v, dtype=float).reshape(shape), 3) for k, v in m.items()}
    return {"x": st["xs"], "y": st["ys"], "z": st["z"], "maps": maps, "summary": summarize(m, req.goal_db),
            "env": st["sc"].env_info(), "n_mics": len(st["sc"].mics)}


def coverage(job, req):
    """Maps over the talker region: focus size, isolation, ghost level, WNG."""
    st = coverage_setup(req)
    job.step(0.0, f"{len(st['pts'])} talker positions at z = {st['z']:.2f} m")
    m = coverage_part(req, progress=lambda f: job.step(0.98 * f), setup=st)
    return coverage_finish(req, [m], setup=st)


def batch_label(req, i):
    return req.labels[i] if i < len(req.labels) else f"#{i + 1}"


def batch_item(req, i, progress=None):
    """One scene of a sweep or comparison, scored at its talker or over the region."""
    label = batch_label(req, i)
    t0 = time.perf_counter()
    try:
        sc = Scene(req.items[i])
    except ValueError as e:
        return {"label": label, "error": str(e)}
    _, _, pts = _talkers(sc, req.region, req.region_step, req.margin)
    gg = ghost_grid(sc, sc.talker[2], req.ghost_step) if req.ghost_step > 0 else None
    m = talker_metrics(sc, pts, ghost_pts=gg, progress=progress)
    row = {"label": label, "n_mics": len(sc.mics), "ms": round(1000 * (time.perf_counter() - t0))}
    if req.region:
        row["summary"] = summarize(m, req.goal_db)
    else:
        row["values"] = {k: float(v[0]) for k, v in m.items()}
    return row


def batch_finish(req, rows):
    return {"rows": rows, "region": req.region, "goal_db": req.goal_db}


def batch(job, req):
    """Many scenes (a sweep or a comparison). Each one is scored at its talker, or
    over the talker region when region is on."""
    n = len(req.items)
    rows = []
    for i in range(n):
        job.step(i / n, f"{batch_label(req, i)} ({i + 1}/{n})")
        rows.append(batch_item(req, i, progress=lambda f, i=i: job.step((i + f) / n)))
    return batch_finish(req, rows)


def contribution_setup(req):
    base = Scene(req)
    _, _, pts = _talkers(base, req.region, req.region_step, req.margin)
    gg = ghost_grid(base, base.talker[2], req.ghost_step) if req.ghost_step > 0 else None
    return {"base": base, "pts": pts, "gg": gg, "m": len(base.mics)}


def contribution_names(req, m_all):
    return req.names if len(req.names) == m_all else [f"Rx{i + 1}" for i in range(m_all)]


def contribution_unit(req, i, setup=None):
    """Median scores with every mic on (i = -1) or with mic i switched off."""
    st = setup or contribution_setup(req)
    m_all = st["m"]
    if i < 0:
        sc = st["base"]
    else:
        keep = [j for j in range(m_all) if j != i]
        if not keep:
            return None
        sc = Scene(req.model_copy(update={"mics": [req.mics[j] for j in keep],
                                          "mic_units": [req.mic_units[j] for j in keep]
                                          if len(req.mic_units) == m_all else []}))
    m = talker_metrics(sc, st["pts"], ghost_pts=st["gg"])
    return {k: float(np.nanmedian(np.asarray(v, dtype=float))) if np.isfinite(v).any() else None
            for k, v in m.items() if k in SUMMARY_KEYS}


def contribution_finish(req, scores, setup=None):
    """scores[0]: every mic on; scores[i + 1]: mic i off."""
    st = setup or contribution_setup(req)
    names = contribution_names(req, st["m"])
    ref = scores[0]
    rows = []
    for i, s in enumerate(scores[1:]):
        if s is None:
            continue
        delta = {k: (ref[k] - s[k]) if ref.get(k) is not None and s.get(k) is not None else None for k in ref}
        rows.append({"name": names[i], "index": i, "without": s, "delta": delta})
    rows.sort(key=lambda r: -(r["delta"].get("iso100") or 0))
    return {"all": ref, "rows": rows, "region": req.region, "n_talkers": len(st["pts"])}


def contribution(job, req):
    """Switch each mic off in turn and see how much the results drop."""
    st = contribution_setup(req)
    names = contribution_names(req, st["m"])
    job.step(0.0, "all mics on")
    scores = [contribution_unit(req, -1, setup=st)]
    for i in range(st["m"]):
        job.step((i + 1) / (st["m"] + 1), f"without {names[i]}")
        scores.append(contribution_unit(req, i, setup=st))
    return contribution_finish(req, scores, setup=st)
