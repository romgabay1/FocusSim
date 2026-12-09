"""Back-projection (steered response power), ported from the Pi's bp/backprojection.py.

This is how the 8-mic prototype finds a source today: for every scan point the mic
signals are phase-aligned and summed,
    P(p) = mean over f of ( |sum_m X_m(f) exp(+j 2 pi f d_m(p) / c)| / M )^2
(the MATLAB formula; phase-only, every mic weighs the same). Kept separate from the
focus engine, and checked against the team's MATLAB scene in the tests.
"""

import json
from pathlib import Path

import numpy as np

from . import acoustics as ac

ROOT = Path(__file__).resolve().parent.parent


def grid_points(x, y, z):
    gx, gy, gz = np.meshgrid(np.atleast_1d(x), np.atleast_1d(y), np.atleast_1d(z), indexing="ij")
    return np.stack([gx.ravel(), gy.ravel(), gz.ravel()], axis=1), gx.shape


def received(source, mics, room, betas, order, freqs, c):
    """Mic phasors (F, M) for a unit source: direct sound plus image sources."""
    spec = ac.image_spec(room, betas, order)
    img = spec.images(source)
    d = np.linalg.norm(img[:, None, :3] - np.asarray(mics)[None], axis=-1)            # (S, M)
    k = 2 * np.pi * np.asarray(freqs)[:, None, None] / c
    return ((img[:, 3:4] / d)[None] * np.exp(-1j * k * d[None])).sum(axis=1)          # (F, M)


def steered_power(phasors, freqs, points, mics, c, reference_mic=None, chunk=20000):
    """The Pi's map: (N,) power over scan points."""
    phasors = np.atleast_2d(phasors)
    mics = np.asarray(mics, dtype=float)
    out = np.zeros(len(points))
    for s in range(0, len(points), chunk):
        d = np.linalg.norm(points[s:s + chunk, None, :] - mics[None], axis=-1)
        if reference_mic is not None:
            d = d - d[:, [reference_mic]]
        tot = np.zeros(len(d))
        for f, x in zip(freqs, phasors):
            tot += (np.abs(np.exp(1j * (2 * np.pi * f / c) * d) @ x) / len(mics)) ** 2
        out[s:s + chunk] = tot / len(freqs)
    return out


def matlab_reference():
    """The team's MATLAB scene (beamforming_L_array_ISM.m): returns the 3-D peak,
    its grid index and the source."""
    cfg = json.loads((ROOT / "reference/pi/config/matlab_reference_L8.json").read_text())
    room = np.asarray(cfg["room_size"], dtype=float)
    mics = np.asarray(cfg["mics"], dtype=float)
    c = float(cfg["speed_of_sound"])
    sim = cfg["simulation"]
    src = np.asarray(sim["source"], dtype=float)
    beta = float(sim["wall_reflection_coeff"])
    fr = cfg["frequencies_hz"]
    freqs = np.linspace(fr["start"], fr["stop"], int(fr["count"]))
    n = int(cfg["grid_resolution"])
    axes = [np.linspace(0, s, n) for s in room]
    pts, shape = grid_points(*axes)
    x = received(src, mics, room, [beta] * 6, 1, freqs, c)
    p = steered_power(x, freqs, pts, mics, c, cfg.get("reference_mic"))
    i = int(np.argmax(p))
    return {"peak": pts[i], "index": np.unravel_index(i, shape), "source": src, "freqs": freqs}
