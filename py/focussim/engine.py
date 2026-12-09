"""FocusSim engine: the room, the array, and what the beamformer hears.

Two models are kept apart on purpose:
* the *belief* the beamformer is designed with: free field, nominal mic positions,
  the assumed speed of sound, and the talker where the camera says it is;
* the *truth* it then meets: wall reflections (image sources), true mic positions,
  channel gain / phase / clock errors and the real speed of sound.
Every map and number is the truth passing through weights designed from the belief.
"""

import math
import os
import sys
import time
import warnings
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from scipy import ndimage

from . import acoustics as ac
from . import beamformers as bfm


class _Serial:
    """Stands in for the thread pool where there are no threads (the browser build,
    which runs this code in Pyodide and spreads heavy jobs over web workers instead)."""
    _max_workers = 1

    def map(self, fn, *its):
        return map(fn, *its)


IN_BROWSER = sys.platform == "emscripten"
POOL = _Serial() if IN_BROWSER else ThreadPoolExecutor(max_workers=max(2, min(8, os.cpu_count() or 4)))
F32, C64 = np.float32, np.complex64
CHUNK_ELEMS = 600_000      # (points x images x mics) elements per work item
EPS = 1e-30
MIC_CLEAR = 0.4            # the ghost search ignores points this close to a mic
LOBE_DB = -6.0             # main lobe = connected region above this level around the talker
WALL_CLEAR = 0.5           # ...and points this close to a wall (people rarely stand there)
PEOPLE_Z = (0.5, 2.0)      # ...and keeps to the heights where people (and their mouths) are
RADII = np.round(np.arange(0.1, 1.5 + 1e-9, 0.05), 3)


def to_db(p, ref):
    return 10 * np.log10(np.maximum(p, EPS) / max(float(ref), EPS))


class Scene:
    """Everything fixed for one request: geometry, errors, room model."""

    def __init__(self, req):
        self.req = req
        self.room = np.asarray(req.room, dtype=float)
        if self.room.shape != (3,) or np.any(self.room <= 0):
            raise ValueError("The room needs three positive sizes.")
        self.betas = np.clip(np.asarray(req.betas, dtype=float), 0.0, 0.999)
        if self.betas.shape != (6,):
            raise ValueError("Six reflection coefficients are needed.")
        self.mics = np.asarray(req.mics, dtype=float).reshape(-1, 3)
        m = len(self.mics)
        if m == 0:
            raise ValueError("No microphone is switched on.")
        self.units = list(req.mic_units) if len(req.mic_units) == m else ["A"] * m
        self.freqs = np.asarray(req.freqs, dtype=float).ravel()
        if self.freqs.size == 0 or np.any(self.freqs <= 0):
            raise ValueError("At least one positive frequency is needed.")
        fw = np.ones_like(self.freqs) if req.fweights is None else np.asarray(req.fweights, dtype=float)
        if fw.shape != self.freqs.shape or fw.sum() <= 0:
            fw = np.ones_like(self.freqs)
        self.fw = fw / fw.sum()
        self.talker = np.asarray(req.talker, dtype=float)

        imp = req.impair
        on = bool(imp.enabled)
        # Draw every random number in a fixed order, so changing one sigma never
        # re-rolls the others.
        rng = np.random.default_rng(int(imp.seed))
        z_pos = rng.standard_normal((m, 3))
        z_gain = rng.standard_normal(m)
        z_phase = rng.standard_normal(m)
        z_steer = rng.standard_normal(3)
        z_null = rng.standard_normal((len(req.interferers), 3))

        self.c_bf = ac.speed_of_sound(req.temperature_c)
        self.c_true = ac.speed_of_sound(req.temperature_c + (imp.temp_offset_c if on else 0.0))
        self.mics_true = self.mics + (z_pos * imp.pos_sigma_cm / 100.0 if on else 0.0)
        self.steer_err = z_steer * imp.steer_sigma_cm / 100.0 if on else np.zeros(3)
        err = np.ones((self.freqs.size, m), dtype=complex)
        if on:
            gain = 10 ** (z_gain * imp.gain_sigma_db / 20)
            phase = np.deg2rad(z_phase * imp.phase_sigma_deg)
            tau = np.array([(imp.unit_offset_us.get(u, 0.0) + imp.unit_drift_ppm.get(u, 0.0) * imp.time_s) * 1e-6
                            for u in self.units])
            err = (gain * np.exp(1j * phase))[None, :] * np.exp(-2j * np.pi * self.freqs[:, None] * tau[None, :])
        self.impaired = on
        self.err = err

        self.spec = ac.image_spec(self.room, self.betas, req.ism_order)
        self.interf = [(np.asarray(i.pos, dtype=float), 10 ** (i.level_db / 10)) for i in req.interferers]
        self.null_err = z_null * imp.steer_sigma_cm / 100.0 if on else np.zeros((len(self.interf), 3))
        self.stats = ac.sabine(self.room, self.betas)
        self.gamma_true = ac.diffuse_coherence(self.mics_true, self.freqs, self.c_true)
        self.gamma_bf = ac.diffuse_coherence(self.mics, self.freqs, self.c_bf)
        # Late reverb: Sabine's diffuse level (1/r_c^2 in "direct sound at 1 m" units)
        # minus the early reflections the image sources already model.
        self.p_rev = 1.0 / self.stats["rc_m"] ** 2
        self.p_early = self._early_energy(self.talker)
        self.p_late = max(self.p_rev - self.p_early, 0.0) if req.late_reverb else 0.0
        self._rinv = None

    # ------------------------------------------------------------------ model
    def _early_energy(self, src):
        img = self.spec.images(src)
        refl = self.spec.orders > 0
        if not refl.any():
            return 0.0
        d = np.linalg.norm(img[refl, None, :3] - self.mics_true[None], axis=-1)
        return float(np.mean(((img[refl, 3:4] / np.maximum(d, 1e-3)) ** 2).sum(axis=0)))

    def env_info(self):
        lg = lambda v: 10 * math.log10(v) if v > 0 else None
        return {"rt60_s": self.stats["rt60_s"], "rc_m": self.stats["rc_m"],
                "volume_m3": self.stats["volume_m3"], "absorption_m2": self.stats["absorption_m2"],
                "rev_db": lg(self.p_rev), "early_db": lg(self.p_early), "late_db": lg(self.p_late),
                "c_assumed": self.c_bf, "c_true": self.c_true, "n_images": int(len(self.spec.gains))}

    def transfer(self, pts):
        """Raw per-mic transfer, with channel errors: (N, 3) -> (N, F, M) complex128."""
        pts = np.asarray(pts, dtype=float).reshape(-1, 3)
        ip = pts[:, None, :] * self.spec.signs + self.spec.shifts                     # (N, S, 3)
        d = np.maximum(np.linalg.norm(ip[:, :, None, :] - self.mics_true[None, None], axis=-1), 1e-3)
        k = 2 * np.pi * self.freqs / self.c_true
        ph = np.exp(-1j * k[None, :, None, None] * d[:, None])                       # (N, F, S, M)
        h = ((self.spec.gains[None, None, :, None] / d[:, None]) * ph).sum(axis=2)
        return h * self.err[None]

    def field(self, pts, weff=None, mic_power=False, exact=False):
        """What the array hears from a unit source at each point.

        pts  (T, N, 3): evaluation points (T groups, e.g. one per focal point)
        weff (T, F, M): combining weights conj(w) * channel error
        Returns y (T, F, N) complex64 (array output) if weff is given, and
        p (T, F, N, M) float32 (power at each mic) if mic_power."""
        pts = np.asarray(pts, dtype=F32)
        t_n, n_n, _ = pts.shape
        signs = self.spec.signs.astype(F32)
        shifts = self.spec.shifts.astype(F32)
        gains = self.spec.gains.astype(F32)
        mics = self.mics_true.astype(F32)
        n_s, n_m, n_f = len(gains), len(mics), self.freqs.size
        k = 2 * np.pi * self.freqs / self.c_true
        df = np.diff(self.freqs)
        uniform = (not exact) and n_f > 2 and np.allclose(df, df[0], rtol=1e-6, atol=1e-9)
        y = np.empty((t_n, n_f, n_n), dtype=C64) if weff is not None else None
        p = np.empty((t_n, n_f, n_n, n_m), dtype=F32) if mic_power else None
        weff64 = None if weff is None else np.asarray(weff).astype(C64)
        errp = (np.abs(self.err) ** 2).astype(F32)

        per_pt = n_s * n_m
        max_pts = max(1, CHUNK_ELEMS // per_pt)
        if n_n >= max_pts:
            tc, nc = 1, max_pts
        else:
            tc, nc = max(1, max_pts // n_n), n_n
        chunks = [(t0, min(t_n, t0 + tc), n0, min(n_n, n0 + nc))
                  for t0 in range(0, t_n, tc) for n0 in range(0, n_n, nc)]

        def work(ch):
            t0, t1, n0, n1 = ch
            ip = pts[t0:t1, n0:n1, None, :] * signs + shifts                      # (t, n, S, 3)
            d2 = np.zeros(ip.shape[:3] + (n_m,), dtype=F32)
            for ax in range(3):
                d2 += (ip[..., ax, None] - mics[:, ax]) ** 2
            d = np.sqrt(d2)
            np.maximum(d, F32(1e-3), out=d)
            amp = gains[:, None] / d                                               # (t, n, S, M)
            if uniform:
                ph = np.exp((-1j * k[0]) * d).astype(C64)
                step = np.exp((-1j * (k[1] - k[0])) * d).astype(C64)
            buf = np.empty(d.shape, dtype=C64)
            for fi in range(n_f):
                if not uniform:
                    ph = np.exp((-1j * k[fi]) * d).astype(C64)
                np.multiply(amp, ph, out=buf)
                e = buf.sum(axis=2)                                                # (t, n, M)
                if y is not None:
                    y[t0:t1, fi, n0:n1] = np.matmul(e, weff64[t0:t1, fi, :, None])[..., 0]
                if p is not None:
                    p[t0:t1, fi, n0:n1, :] = (e.real ** 2 + e.imag ** 2) * errp[fi]
                if uniform and fi < n_f - 1:
                    ph *= step

        list(POOL.map(work, chunks))
        if weff is not None and mic_power:
            return y, p
        return y if weff is not None else p

    def rinv(self):
        """Inverse noise covariance for MVDR/LCMV (with diagonal loading)."""
        if self._rinv is None:
            m = len(self.mics)
            r = np.zeros((self.freqs.size, m, m), dtype=complex)
            r += 10 ** (self.req.noise_db / 10) * np.eye(m)
            r += 10 ** (self.req.ambient_db / 10) * self.gamma_bf
            if self.req.r_model == "data" and self.interf:
                q = np.array([pos for pos, _ in self.interf])
                pw = np.array([pw for _, pw in self.interf])
                h = self.transfer(q)                                               # (J, F, M)
                r += np.einsum("j,jfm,jfn->fmn", pw, h, h.conj())
                if self.p_late > 0:
                    eg = self.err[:, :, None] * self.err.conj()[:, None, :]
                    r += pw.sum() * self.p_late * self.gamma_true * eg
            self._rinv = bfm.loaded_inverse(r, self.req.diag_load_db)
        return self._rinv

    def weights(self, focal):
        """Weights steered at each focal point (plus the camera error, if any).
        focal (T, 3) -> w (T, F, M), a0 (T, F, M)."""
        focal = np.atleast_2d(np.asarray(focal, dtype=float))
        aim = focal + self.steer_err
        a0 = ac.steering(aim, self.mics, self.freqs, self.c_bf)
        kind = self.req.bf
        if kind == "das":
            w = bfm.das(a0)
        elif kind == "das_phase":
            w = bfm.das(a0, phase_only=True)
        elif kind in ("mvdr", "lcmv"):
            rinv = self.rinv()
            if kind == "lcmv" and self.interf:
                q = np.array([pos for pos, _ in self.interf]) + self.null_err       # where the camera sees them
                an = ac.steering(q, self.mics, self.freqs, self.c_bf)              # (J, F, M)
                nulls = np.broadcast_to(np.transpose(an, (1, 2, 0))[None], (len(aim),) + an.shape[1:] + (len(q),))
                too_close = np.linalg.norm(aim[:, None, :] - q[None], axis=-1) < 0.3
                nulls = nulls * (~too_close)[:, None, None, :]
                w = bfm.lcmv(a0, rinv, nulls)
            else:
                w = bfm.mvdr(a0, rinv)
        else:
            raise ValueError(f"Unknown beamformer '{kind}'.")
        return w, a0

    def weff(self, w):
        return np.conj(w) * self.err[None]

    def late_out(self, weff):
        """Late-reverb power at the array output per focal point and frequency: (T, F)."""
        if self.p_late <= 0:
            return np.zeros(weff.shape[:2])
        return self.p_late * np.real(np.einsum("tfm,fmn,tfn->tf", weff, self.gamma_true, weff.conj()))


# ---------------------------------------------------------------------- helpers
def focus_power(sc, weff, pts):
    """Broadband output power (frequency-weighted) for points (N, 3) and one focal point."""
    y = sc.field(np.asarray(pts, dtype=float).reshape(1, -1, 3), weff=weff)[0]
    return sc.fw @ (np.abs(y) ** 2)


def lobe_width(t, d, level):
    """Width of the contiguous region around t = 0 where d >= level, with the
    crossings interpolated. open = the region runs into the room's edge or the span."""
    i0 = int(np.argmin(np.abs(t)))
    if not np.isfinite(d[i0]) or d[i0] < level:
        return {"w": 0.0, "lo": 0.0, "hi": 0.0, "open": False}

    def walk(step):
        i = i0
        while True:
            j = i + step
            if j < 0 or j >= len(t) or not np.isfinite(d[j]):
                return float(t[i]), True
            if d[j] < level:
                frac = (d[i] - level) / (d[i] - d[j]) if d[i] != d[j] else 0.5
                return float(t[i] + (t[j] - t[i]) * frac), False
            i = j

    hi, open_hi = walk(1)
    lo, open_lo = walk(-1)
    return {"w": hi - lo, "lo": lo, "hi": hi, "open": open_hi or open_lo}


def cut_points(p0, room, span, n):
    n = int(n) + (1 - int(n) % 2)                       # odd, so t = 0 is a sample
    t = np.linspace(-span / 2, span / 2, n)
    pts = np.repeat(np.asarray(p0, dtype=float)[None, None, :], 3, axis=0).repeat(n, axis=1)
    for a in range(3):
        pts[a, :, a] += t
    inside = np.all((pts >= -1e-9) & (pts <= room + 1e-9), axis=-1)
    return t, pts, inside


def directions(n, sphere=False):
    if not sphere:
        a = 2 * np.pi * np.arange(n) / n
        return np.stack([np.cos(a), np.sin(a), np.zeros(n)], axis=1)
    n = max(n, 24)
    i = np.arange(n) + 0.5
    phi = np.arccos(1 - 2 * i / n)
    th = np.pi * (1 + 5 ** 0.5) * i
    return np.stack([np.cos(th) * np.sin(phi), np.sin(th) * np.sin(phi), np.cos(phi)], axis=1)


def slice_axes(room, res):
    h = max(room[0], room[1]) / max(int(res) - 1, 2)
    return [np.linspace(0, room[i], max(3, int(round(room[i] / h)) + 1)) for i in range(3)]


def jsonable(o):
    """numpy -> plain Python; NaN / inf -> None (JSON has no NaN)."""
    if isinstance(o, dict):
        return {k: jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [jsonable(v) for v in o]
    if isinstance(o, np.ndarray):
        if o.dtype.kind in "fc":
            a = np.real(o).astype(float)
            if np.isfinite(a).all():
                return a.tolist()
            return jsonable(a.tolist())
        return o.tolist()
    if isinstance(o, (float, np.floating)):
        f = float(o)
        return f if math.isfinite(f) else None
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.bool_):
        return bool(o)
    return o


# --------------------------------------------------------------------- analysis
def _slices(sc, weff, p0, p0pow, res):
    xs, ys, zs = slice_axes(sc.room, res)
    gx, gy = np.meshgrid(xs, ys)                                    # (ny, nx)
    xy = np.stack([gx, gy, np.full_like(gx, p0[2])], axis=-1)
    gxz, gzx = np.meshgrid(xs, zs)                                  # (nz, nx)
    xz = np.stack([gxz, np.full_like(gxz, p0[1]), gzx], axis=-1)
    gyz, gzy = np.meshgrid(ys, zs)                                  # (nz, ny)
    yz = np.stack([np.full_like(gyz, p0[0]), gyz, gzy], axis=-1)
    planes = [("xy", xy), ("xz", xz), ("yz", yz)]
    allp = np.concatenate([pl.reshape(-1, 3) for _, pl in planes])
    d_all = to_db(focus_power(sc, weff, allp), p0pow)
    out, focus = {}, {"ghost_db": None, "ghost_at": None, "area3_m2": None}
    h = xs[1] - xs[0]
    best_ghost = -np.inf
    k = 0
    for name, pl in planes:
        n = pl.shape[0] * pl.shape[1]
        d = d_all[k:k + n].reshape(pl.shape[:2])
        k += n
        dist0 = np.linalg.norm(pl - p0, axis=-1)
        i0 = np.unravel_index(int(np.argmin(dist0)), d.shape)
        mic_d = np.min(np.linalg.norm(pl[:, :, None, :] - sc.mics[None, None], axis=-1), axis=-1)
        inner = np.all((pl >= WALL_CLEAR - 1e-9) & (pl <= sc.room - WALL_CLEAR + 1e-9), axis=-1)
        people = (pl[..., 2] >= PEOPLE_Z[0]) & (pl[..., 2] <= PEOPLE_Z[1])
        valid = np.isfinite(d) & (mic_d >= MIC_CLEAR) & inner & people
        lab, _ = ndimage.label(d >= LOBE_DB)
        main = (lab == lab[i0]) if lab[i0] > 0 else np.zeros_like(valid)
        main = ndimage.binary_dilation(main, iterations=1)
        cand = valid & ~main
        if cand.any():
            j = np.unravel_index(int(np.argmax(np.where(cand, d, -np.inf))), d.shape)
            if d[j] > best_ghost:
                best_ghost = d[j]
                focus["ghost_db"], focus["ghost_at"] = float(d[j]), pl[j].tolist()
        if name == "xy":
            lab3, _ = ndimage.label(d >= -3.0)
            focus["area3_m2"] = float((lab3 == lab3[i0]).sum() * h * h) if lab3[i0] > 0 else 0.0
        axes = {"xy": (xs, ys), "xz": (xs, zs), "yz": (ys, zs)}[name]
        out[name] = {"u": axes[0], "v": axes[1], "db": np.round(np.clip(d, -60, 30), 1)}
    out["at"] = p0.tolist()
    return out, focus


def _isolation(sc, weff, p0, extra, dirs, sphere):
    """Goal 1: SIR at the array output minus the mean single-mic SIR, for an
    interferer at distance r from the talker (median and worst over directions)."""
    dvec = directions(dirs, sphere)
    q = p0[None, None, :] + RADII[:, None, None] * dvec[None]                  # (R, D, 3)
    inside = np.all((q > 0.05) & (q < sc.room - 0.05), axis=-1)
    extra = np.asarray(extra, dtype=float).reshape(-1, 3)
    pts = np.concatenate([p0[None], q.reshape(-1, 3), extra])
    y, pm = sc.field(pts[None], weff=weff, mic_power=True)
    pout, pm = np.abs(y[0]) ** 2, pm[0]                                         # (F, N), (F, N, M)
    rev_out = sc.late_out(weff)[0]                                              # (F,)
    rev_mic = sc.p_late * np.abs(sc.err) ** 2                                   # (F, M)
    n_q = q.shape[0] * q.shape[1]
    bands = {"broad": np.ones(sc.freqs.size, bool), "low": sc.freqs <= 1000, "high": sc.freqs > 1000}
    res = {"r": RADII, "bands": {}, "at": {}, "interferers": []}
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        for band, sel in bands.items():
            if not sel.any():
                continue
            fw = sc.fw[sel]
            res["bands"][band] = {}
            for variant, late in (("full", True), ("early", False)):
                so = fw @ (pout[sel] + (rev_out[sel, None] if late else 0.0))
                sm = np.einsum("f,fnm->nm", fw, pm[sel] + (rev_mic[sel, None, :] if late else 0.0))
                iso = to_db(so[0], 1.0) - to_db(so, 1.0) - np.mean(to_db(sm[0], 1.0)[None] - to_db(sm, 1.0), axis=-1)
                grid = iso[1:1 + n_q].reshape(q.shape[:2])
                grid[~inside] = np.nan
                med, worst = np.nanmedian(grid, axis=1), np.nanmin(grid, axis=1)
                res["bands"][band][variant] = {"median": med, "worst": worst}
                if band == "broad":
                    for r in (0.25, 0.5, 1.0):
                        i = int(np.argmin(np.abs(RADII - r)))
                        res["at"].setdefault(str(r), {})[variant] = {"median": med[i], "worst": worst[i]}
                    for j in range(len(extra)):
                        if variant == "full":
                            res["interferers"].append({"dist_m": float(np.linalg.norm(extra[j] - p0))})
                        res["interferers"][j][variant] = float(iso[1 + n_q + j])
    return res


def _array_quality(sc, w, a0):
    """White-noise gain and directivity vs an average single mic, per frequency."""
    w, a = w[0], a0[0]
    wha = np.abs(np.einsum("fm,fm->f", w.conj(), a)) ** 2
    ma = np.mean(np.abs(a) ** 2, axis=-1)
    nw = np.real(np.einsum("fm,fm->f", w.conj(), w))
    gw = np.real(np.einsum("fm,fmn,fn->f", w.conj(), sc.gamma_bf, w))
    wng, di = wha / (nw * ma), wha / (gw * ma)
    return {"f": sc.freqs, "wng_db": to_db(wng, 1), "di_db": to_db(di, 1),
            "wng_mean_db": float(to_db(sc.fw @ wng, 1)), "di_mean_db": float(to_db(sc.fw @ di, 1)),
            "gain_check": float(np.max(np.abs(np.sqrt(wha) - 1)))}


def analyze(req):
    """The Focus view: cuts, slices, ghosts, isolation, array quality."""
    t_start = time.perf_counter()
    sc = Scene(req)
    p0 = sc.talker
    w, a0 = sc.weights(p0)
    weff = sc.weff(w)
    p0pow = float(focus_power(sc, weff, p0)[0])
    out = {"env": sc.env_info(), "n_mics": len(sc.mics)}

    t, pts, inside = cut_points(p0, sc.room, req.cut_span, req.cut_n)
    d = to_db(focus_power(sc, weff, pts), p0pow).reshape(3, -1)
    d[~inside] = np.nan
    cuts = {"t": t}
    near = np.abs(t) <= 1.0
    shift = np.zeros(3)
    peak = 0.0
    for a, name in enumerate("xyz"):
        cuts[name] = {"db": np.round(d[a], 2), "w3": lobe_width(t, d[a], -3.0),
                      "w6": lobe_width(t, d[a], -6.0), "w10": lobe_width(t, d[a], -10.0)}
        da = np.where(near & np.isfinite(d[a]), d[a], -np.inf)
        j = int(np.argmax(da))
        shift[a], peak = t[j], max(peak, float(da[j]))
    out["cuts"] = cuts
    # Where the focus really peaks (per axis, from the 2 cm cuts): with errors on,
    # the loudest point moves away from the talker.
    out["peak"] = {"shift_cm": float(100 * np.linalg.norm(shift)), "shift": shift, "db": peak,
                   "at": p0 + shift}

    if req.slices and req.slices > 2:
        out["slices"], out["focus"] = _slices(sc, weff, p0, p0pow, min(int(req.slices), 401))
    if req.metrics:
        extra = [pos for pos, _ in sc.interf]
        out["isolation"] = _isolation(sc, weff, p0, extra, int(req.iso_dirs), bool(req.iso_sphere))
        out["array"] = _array_quality(sc, w, a0)
    if sc.impaired:
        out["mics_true"] = sc.mics_true
        out["aim"] = (p0 + sc.steer_err).tolist()
    out["ms"] = round(1000 * (time.perf_counter() - t_start), 1)
    return jsonable(out)


def voxels(req):
    """The 3D Voxel window: the focus as a 3-D grid around the talker."""
    t_start = time.perf_counter()
    sc = Scene(req)
    p0 = sc.talker
    w, _ = sc.weights(p0)
    weff = sc.weff(w)
    p0pow = float(focus_power(sc, weff, p0)[0])
    res = int(min(max(req.res, 5), 61))
    half = req.span / 2
    axes = [np.linspace(max(0.0, p0[i] - half), min(sc.room[i], p0[i] + half), res) for i in range(3)]
    grid = np.stack(np.meshgrid(*axes, indexing="ij"), axis=-1)
    d = to_db(focus_power(sc, weff, grid.reshape(-1, 3)), p0pow).reshape(res, res, res)
    thr = -abs(req.threshold_db)
    lab, _ = ndimage.label(d >= thr)
    i0 = tuple(int(np.argmin(np.abs(axes[i] - p0[i]))) for i in range(3))
    comp = (lab == lab[i0]) if lab[i0] > 0 else np.zeros(d.shape, bool)
    steps = np.array([ax[1] - ax[0] for ax in axes])
    box = None
    if comp.any():
        idx = np.argwhere(comp)
        lo, hi = idx.min(axis=0), idx.max(axis=0)
        box = {"lo": [axes[i][lo[i]] - steps[i] / 2 for i in range(3)],
               "hi": [axes[i][hi[i]] + steps[i] / 2 for i in range(3)],
               "size": ((hi - lo + 1) * steps).tolist()}
    return jsonable({"x": axes[0], "y": axes[1], "z": axes[2], "db": np.round(np.clip(d, -60, 30), 2).ravel(),
                     "threshold_db": thr, "box": box, "n_vox": int(comp.sum()),
                     "volume_m3": float(comp.sum() * np.prod(steps)), "step": steps,
                     "ms": round(1000 * (time.perf_counter() - t_start), 1)})


def talker_metrics(sc, talkers, cut_span=3.0, cut_n=121, dirs=8, progress=None, chunk=32, ghost_pts=None):
    """Focus size and isolation for many talker positions at once (coverage, sweeps).
    ghost_pts (G, 3): where to look for the strongest other spot (outside the main lobe)."""
    talkers = np.atleast_2d(np.asarray(talkers, dtype=float))
    n_t = len(talkers)
    t, _, _ = cut_points(np.zeros(3), sc.room, cut_span, cut_n)
    n_c = len(t)
    r3 = np.array([0.25, 0.5, 1.0])
    dv = directions(dirs)
    keys = ("dx", "dy", "dz", "dx_open", "dy_open", "dz_open", "iso25", "iso50", "iso100",
            "iso100w", "iso100_early", "wng", "di", "ghost")
    out = {k: np.full(n_t, np.nan) for k in keys}
    eye = np.eye(3)
    rev_mic = sc.p_late * np.abs(sc.err) ** 2
    for c0 in range(0, n_t, chunk):
        tk = talkers[c0:c0 + chunk]
        n = len(tk)
        w, a0 = sc.weights(tk)
        weff = sc.weff(w)
        # focus cuts
        cp = tk[:, None, None, :] + t[None, None, :, None] * eye[None, :, None, :]      # (n, 3, nc, 3)
        inside = np.all((cp >= -1e-9) & (cp <= sc.room + 1e-9), axis=-1)
        y = sc.field(cp.reshape(n, 3 * n_c, 3), weff=weff)
        pw = np.einsum("f,tfn->tn", sc.fw, np.abs(y) ** 2).reshape(n, 3, n_c)
        dcut = 10 * np.log10(np.maximum(pw, EPS) / np.maximum(pw[:, :1, n_c // 2:n_c // 2 + 1], EPS))
        dcut[~inside] = np.nan
        for i in range(n):
            for a, name in enumerate(("dx", "dy", "dz")):
                lw = lobe_width(t, dcut[i, a], -3.0)
                out[name][c0 + i] = lw["w"]
                out[name + "_open"][c0 + i] = float(lw["open"])
        # isolation at 0.25 / 0.5 / 1 m
        q = tk[:, None, None, :] + r3[None, :, None, None] * dv[None, None]               # (n, 3, D, 3)
        inq = np.all((q > 0.05) & (q < sc.room - 0.05), axis=-1)
        pts = np.concatenate([tk[:, None, :], q.reshape(n, -1, 3)], axis=1)
        y2, pm = sc.field(pts, weff=weff, mic_power=True)
        rev_out = sc.late_out(weff)                                                        # (n, F)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            for late, suffix in ((True, ""), (False, "_early")):
                so = np.einsum("f,tfn->tn", sc.fw, np.abs(y2) ** 2 + (rev_out[..., None] if late else 0.0))
                sm = np.einsum("f,tfnm->tnm", sc.fw, pm + (rev_mic[None, :, None, :] if late else 0.0))
                iso = (to_db(so[:, :1], 1) - to_db(so[:, 1:], 1)
                       - np.mean(to_db(sm[:, :1, :], 1) - to_db(sm[:, 1:, :], 1), axis=-1))
                iso = iso.reshape(n, 3, len(dv))
                iso[~inq] = np.nan
                med = np.nanmedian(iso, axis=2)
                if late:
                    out["iso25"][c0:c0 + n], out["iso50"][c0:c0 + n], out["iso100"][c0:c0 + n] = med.T
                    out["iso100w"][c0:c0 + n] = np.nanmin(iso[:, 2], axis=1)
                else:
                    out["iso100_early"][c0:c0 + n] = med[:, 2]
        # ghost: strongest spot outside the main lobe (a disc of radius max(0.5 m, -3 dB width))
        if ghost_pts is not None and len(ghost_pts):
            g = np.broadcast_to(ghost_pts[None], (n,) + ghost_pts.shape)
            pg = np.einsum("f,tfn->tn", sc.fw, np.abs(sc.field(g, weff=weff)) ** 2)
            dg = 10 * np.log10(np.maximum(pg, EPS) / np.maximum(pw[:, 0, n_c // 2][:, None], EPS))
            r_ex = np.maximum(0.5, np.nan_to_num(np.maximum(out["dx"][c0:c0 + n], out["dy"][c0:c0 + n]), nan=0.5))
            hd = np.linalg.norm(ghost_pts[None, :, :2] - tk[:, None, :2], axis=-1)
            dg[hd < r_ex[:, None]] = -np.inf
            gmax = dg.max(axis=1)
            out["ghost"][c0:c0 + n] = np.where(np.isfinite(gmax), gmax, np.nan)
        # array quality
        wha = np.abs(np.einsum("tfm,tfm->tf", w.conj(), a0)) ** 2
        ma = np.mean(np.abs(a0) ** 2, axis=-1)
        nw = np.real(np.einsum("tfm,tfm->tf", w.conj(), w))
        gw = np.real(np.einsum("tfm,fmn,tfn->tf", w.conj(), sc.gamma_bf, w))
        out["wng"][c0:c0 + n] = to_db((wha / (nw * ma)) @ sc.fw, 1)
        out["di"][c0:c0 + n] = to_db((wha / (gw * ma)) @ sc.fw, 1)
        if progress:
            progress((c0 + n) / n_t)
    return out


def region_talkers(room, z, step, margin):
    """Talker positions on a horizontal grid at height z, `margin` from the walls."""
    axes = []
    for i in range(2):
        lo, hi = margin, room[i] - margin
        if hi <= lo:
            axes.append(np.array([room[i] / 2]))
        else:
            n = max(2, int(math.floor((hi - lo) / step + 1e-9)) + 1)
            axes.append(np.linspace(lo, lo + (n - 1) * step, n) if lo + (n - 1) * step <= hi + 1e-9
                        else np.linspace(lo, hi, n))
    gx, gy = np.meshgrid(axes[0], axes[1])
    pts = np.stack([gx.ravel(), gy.ravel(), np.full(gx.size, z)], axis=1)
    return axes[0], axes[1], pts
