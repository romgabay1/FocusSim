"""Beamformer weights. Every beamformer here is distortionless toward the point it
is steered at: w^H a0 = 1, so the talker passes with gain 1 (0 dB).

Shapes: a0 (T, F, M) steering vectors at T focal points; Rinv (F, M, M);
nulls (T, F, M, J) steering vectors of J points to cancel. Output w (T, F, M).
The array output for a mic signal vector x is y = w^H x = sum_m conj(w_m) x_m.
"""

import numpy as np

KINDS = ("das", "das_phase", "mvdr", "lcmv")


def das(a0, phase_only=False):
    """Delay-and-sum.
    matched:    w = a0 / ||a0||^2  (closer mics weigh more; best against white noise)
    phase_only: every mic the same weight, only the delays line up (the Pi's localizer)."""
    mag = np.abs(a0)
    if phase_only:
        return (a0 / np.maximum(mag, 1e-12)) / mag.sum(axis=-1, keepdims=True)
    return a0 / (mag ** 2).sum(axis=-1, keepdims=True)


def mvdr(a0, rinv):
    """Minimum Variance Distortionless Response: w = R^-1 a0 / (a0^H R^-1 a0)."""
    num = np.einsum("fmn,tfn->tfm", rinv, a0)
    den = np.einsum("tfm,tfm->tf", a0.conj(), num)
    return num / den[..., None]


def lcmv(a0, rinv, nulls):
    """Linearly Constrained Minimum Variance: w = R^-1 C (C^H R^-1 C)^-1 g with
    C = [a0, nulls...] and g = [1, 0, ...]: gain 1 at the focus, 0 at each null.
    A null column that is all zeros (for example, a null too close to the focus) is
    ignored thanks to the small regularization."""
    if nulls is None or nulls.shape[-1] == 0:
        return mvdr(a0, rinv)
    c = np.concatenate([a0[..., None], nulls], axis=-1)              # (T, F, M, K)
    ric = np.einsum("fmn,tfnk->tfmk", rinv, c)
    g_mat = np.einsum("tfmk,tfml->tfkl", c.conj(), ric)               # (T, F, K, K)
    k = c.shape[-1]
    scale = np.real(np.trace(g_mat, axis1=-2, axis2=-1))[..., None, None] / k
    g_mat = g_mat + 1e-9 * scale * np.eye(k)
    g = np.zeros(g_mat.shape[:-1], dtype=complex)
    g[..., 0] = 1.0
    x = np.linalg.solve(g_mat, g[..., None])[..., 0]                  # (T, F, K)
    return np.einsum("tfmk,tfk->tfm", ric, x)


def loaded_inverse(r, load_db):
    """Inverse of R after diagonal loading by 10^(load_db/10) * trace(R)/M.
    Loading keeps MVDR/LCMV from over-trusting the model (robustness, Cox 1987)."""
    m = r.shape[-1]
    tr = np.real(np.trace(r, axis1=-2, axis2=-1)) / m
    r = r + (10 ** (load_db / 10)) * tr[:, None, None] * np.eye(m)
    return np.linalg.inv(r)
