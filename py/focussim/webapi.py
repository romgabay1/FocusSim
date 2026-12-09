"""Entry points for the online version, where this package runs in the browser
(Pyodide, one copy per web worker) instead of behind the FastAPI server.

The calls mirror the server's routes and take and return JSON text. A heavy job is
run as check() -> part() for each piece, spread over the workers by the page ->
finish(), using the same split as jobs.py, so it gives the server's numbers.
Pieces travel between workers as JSON that keeps NaN (Python reads it back);
only final results are made strict JSON for the page.
"""

import json

import numpy as np

from . import engine, jobs
from .models import AnalyzeReq, BatchReq, ContributionReq, CoverageReq, VoxelReq

MODELS = {"coverage": CoverageReq, "batch": BatchReq, "contribution": ContributionReq}
_last = {}   # kind -> (request text, request, setup): a worker reuses it for every piece it gets


def _out(o):
    return json.dumps(engine.jsonable(o), separators=(",", ":"), allow_nan=False)


def _plain(o):
    """numpy -> plain Python, keeping NaN, for pieces passed between workers."""
    if isinstance(o, dict):
        return {k: _plain(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_plain(v) for v in o]
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, np.generic):
        return o.item()
    return o


def info():
    return json.dumps({"name": "FocusSim", "engine": "browser"})


def analyze(text):
    return _out(engine.analyze(AnalyzeReq.model_validate_json(text)))


def voxels(text):
    return _out(engine.voxels(VoxelReq.model_validate_json(text)))


def _setup(kind, text):
    hit = _last.get(kind)
    if hit and hit[0] == text:
        return hit[1], hit[2]
    if kind not in MODELS:
        raise ValueError(f"Unknown job {kind!r}.")
    req = MODELS[kind].model_validate_json(text)
    if kind == "coverage":
        st = jobs.coverage_setup(req)
    elif kind == "contribution":
        st = jobs.contribution_setup(req)
    else:
        if not req.items:
            raise ValueError("Nothing to run.")
        st = None
    _last[kind] = (text, req, st)
    return req, st


def check(kind, text):
    """Validate the request (as the server does before starting a job) and say how
    many pieces it has and what to show while it runs."""
    req, st = _setup(kind, text)
    if kind == "coverage":
        return json.dumps({"units": len(st["pts"]),
                           "message": f"{len(st['pts'])} talker positions at z = {st['z']:.2f} m"})
    if kind == "contribution":
        return json.dumps({"units": st["m"] + 1, "message": f"{st['m']} mics, one off at a time",
                           "names": jobs.contribution_names(req, st["m"])})
    return json.dumps({"units": len(req.items), "message": f"{len(req.items)} scenes",
                       "labels": [jobs.batch_label(req, i) for i in range(len(req.items))]})


def part(kind, text, i, n, progress=None):
    """Piece i: coverage share i of n; batch scene i; contribution 0 = all mics on,
    i = mic i - 1 switched off."""
    req, st = _setup(kind, text)
    i, n = int(i), int(n)
    cb = (lambda f: progress(float(f))) if progress is not None else None
    if kind == "coverage":
        out = jobs.coverage_part(req, i, n, progress=cb, setup=st)
    elif kind == "batch":
        out = jobs.batch_item(req, i, progress=cb)
    else:
        out = jobs.contribution_unit(req, i - 1, setup=st)
    return json.dumps(_plain(out), separators=(",", ":"))


def finish(kind, text, pieces):
    req, st = _setup(kind, text)
    parts = [json.loads(p) for p in pieces]
    if kind == "coverage":
        return _out(jobs.coverage_finish(req, parts, setup=st))
    if kind == "batch":
        return _out(jobs.batch_finish(req, parts))
    return _out(jobs.contribution_finish(req, parts, setup=st))
