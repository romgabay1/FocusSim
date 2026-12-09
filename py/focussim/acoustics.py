"""Room acoustics primitives.

Coordinates: origin at a floor corner of the room, x along the width W, y along the
length L, z up to the ceiling H. Meters, seconds, Hz.

Surfaces are always listed in this order: x0 (wall x = 0), x1 (wall x = W),
y0 (wall y = 0), y1 (wall y = L), floor (z = 0), ceil (z = H).
"""

from dataclasses import dataclass
import math

import numpy as np

SURFACES = ("x0", "x1", "y0", "y1", "floor", "ceil")


def speed_of_sound(temp_c):
    """Speed of sound in air, m/s (linear approximation, good from 0 to 40 °C)."""
    return 331.3 + 0.606 * temp_c


@dataclass
class ImageSpec:
    """Shoebox image sources of a point q: image_s(q) = signs[s] * q + shifts[s],
    with pressure gain gains[s] (product of the reflection coefficients it bounced off)."""
    signs: np.ndarray    # (S, 3)
    shifts: np.ndarray   # (S, 3)
    gains: np.ndarray    # (S,)
    orders: np.ndarray   # (S,) number of reflections; the direct path (order 0) is first

    def images(self, q):
        """(S, 4) array: x, y, z, gain of every image of the single point q."""
        q = np.asarray(q, dtype=float)
        return np.column_stack([self.signs * q + self.shifts, self.gains])


def image_spec(room, betas, order):
    """Image Source Method for a rectangular room (Allen & Berkley, 1979), any order.

    For q in {0,1}^3 and n in Z^3 the image is ((1-2q) * src + 2 n L) and its gain is
    b_x0^|nx-qx| * b_x1^|nx| * (same for y and z). Only images with at most `order`
    reflections are kept: order 0 -> 1 path, 1 -> 7, 2 -> 25, 3 -> 63."""
    lx, ly, lz = (float(v) for v in room)
    bx0, bx1, by0, by1, bz0, bz1 = (float(b) for b in betas)
    order = int(max(0, order))
    rows = []
    rng = range(-order, order + 1)
    for nx in rng:
        for qx in (0, 1):
            ox = abs(nx - qx) + abs(nx)
            if ox > order:
                continue
            for ny in rng:
                for qy in (0, 1):
                    oy = abs(ny - qy) + abs(ny)
                    if ox + oy > order:
                        continue
                    for nz in rng:
                        for qz in (0, 1):
                            oz = abs(nz - qz) + abs(nz)
                            if ox + oy + oz > order:
                                continue
                            gain = (bx0 ** abs(nx - qx) * bx1 ** abs(nx) *
                                    by0 ** abs(ny - qy) * by1 ** abs(ny) *
                                    bz0 ** abs(nz - qz) * bz1 ** abs(nz))
                            rows.append(((1 - 2 * qx, 1 - 2 * qy, 1 - 2 * qz),
                                         (2 * nx * lx, 2 * ny * ly, 2 * nz * lz),
                                         gain, ox + oy + oz))
    rows.sort(key=lambda r: r[3])            # direct path first
    return ImageSpec(
        signs=np.array([r[0] for r in rows], dtype=float),
        shifts=np.array([r[1] for r in rows], dtype=float),
        gains=np.array([r[2] for r in rows], dtype=float),
        orders=np.array([r[3] for r in rows], dtype=int),
    )


def steering(points, mics, freqs, c):
    """Free-field, near-field steering vectors a_m(p, f) = exp(-j 2 pi f d_m / c) / d_m.
    points (T, 3), mics (M, 3), freqs (F,) -> (T, F, M) complex128."""
    points = np.atleast_2d(np.asarray(points, dtype=float))
    d = np.linalg.norm(points[:, None, :] - np.asarray(mics, dtype=float)[None], axis=-1)
    d = np.maximum(d, 1e-3)                                   # (T, M)
    k = 2 * np.pi * np.asarray(freqs, dtype=float) / c        # (F,)
    return np.exp(-1j * k[None, :, None] * d[:, None, :]) / d[:, None, :]


def diffuse_coherence(mics, freqs, c):
    """Spherically isotropic (diffuse) field coherence between mics:
    Gamma_mn(f) = sin(k r_mn) / (k r_mn). Returns (F, M, M) real."""
    mics = np.asarray(mics, dtype=float)
    r = np.linalg.norm(mics[:, None, :] - mics[None, :, :], axis=-1)
    f = np.asarray(freqs, dtype=float)
    return np.sinc(2 * f[:, None, None] * r[None] / c)        # np.sinc(x) = sin(pi x)/(pi x)


def surface_areas(room):
    lx, ly, lz = (float(v) for v in room)
    return np.array([ly * lz, ly * lz, lx * lz, lx * lz, lx * ly, lx * ly])


def sabine(room, betas):
    """Statistical room acoustics from the reflection coefficients.
    alpha = 1 - beta^2 (energy absorbed per bounce), A = sum(S alpha),
    RT60 = 0.161 V / A (Sabine), critical distance r_c = sqrt(A / (16 pi)) for an
    omnidirectional source: at r_c the direct sound equals the reverberant sound."""
    betas = np.clip(np.asarray(betas, dtype=float), 0.0, 0.999)
    areas = surface_areas(room)
    alpha = 1.0 - betas ** 2
    a_total = float((areas * alpha).sum())
    volume = float(np.prod(room))
    rt60 = 0.161 * volume / a_total
    rc = math.sqrt(a_total / (16 * math.pi))
    return {"volume_m3": volume, "absorption_m2": a_total, "rt60_s": rt60, "rc_m": rc,
            "surface_m2": float(areas.sum())}


def beta_from_rt60(room, rt60):
    """The single reflection coefficient (same on every surface) that gives this RT60."""
    areas = surface_areas(room)
    alpha = 0.161 * float(np.prod(room)) / (max(rt60, 1e-3) * areas.sum())
    return math.sqrt(max(0.0, 1.0 - min(alpha, 1.0)))
