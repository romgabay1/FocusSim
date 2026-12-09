"""Request models shared by the engine and the web API.

The browser owns geometry (walls, shapes, on/off); it sends the engine resolved
positions of the mics that are switched on."""

from pydantic import BaseModel, Field


class Interferer(BaseModel):
    pos: list[float]
    level_db: float = 0.0          # source power relative to the talker


class Impairments(BaseModel):
    enabled: bool = False
    pos_sigma_cm: float = 1.0      # tape-measure error per axis
    gain_sigma_db: float = 0.5     # left after calibration
    phase_sigma_deg: float = 5.0   # left after calibration
    steer_sigma_cm: float = 0.0    # camera error on the talker / interferer positions
    temp_offset_c: float = 0.0     # real temperature minus the assumed one
    unit_offset_us: dict[str, float] = Field(default_factory=dict)   # clock offset per Pi unit
    unit_drift_ppm: dict[str, float] = Field(default_factory=dict)   # sample-rate drift per unit
    time_s: float = 0.0            # time since the last clock correction
    seed: int = 1


class SceneReq(BaseModel):
    room: list[float]                                   # W (x), L (y), H (z), meters
    betas: list[float] = Field(default_factory=lambda: [0.7] * 6)   # x0, x1, y0, y1, floor, ceil
    ism_order: int = 1
    temperature_c: float = 20.0
    late_reverb: bool = True
    mics: list[list[float]]                             # switched-on mics, [x, y, z]
    mic_units: list[str] = Field(default_factory=list)
    talker: list[float]
    interferers: list[Interferer] = Field(default_factory=list)
    freqs: list[float]
    fweights: list[float] | None = None
    bf: str = "das"                                     # das | das_phase | mvdr | lcmv
    r_model: str = "data"                               # data (interferers + noise) | noise
    diag_load_db: float = -20.0
    noise_db: float = -50.0                             # sensor self-noise, re talker at 1 m
    ambient_db: float = -40.0                           # diffuse room noise, re talker at 1 m
    impair: Impairments = Field(default_factory=Impairments)


class AnalyzeReq(SceneReq):
    slices: int = 0                # points along the longest room side; 0 = no slices
    cut_span: float = 5.0
    cut_n: int = 241
    metrics: bool = True
    iso_dirs: int = 16
    iso_sphere: bool = False


class VoxelReq(SceneReq):
    span: float = 3.0
    res: int = 25
    threshold_db: float = 3.0


class CoverageReq(SceneReq):
    z: float | None = None         # talker height; None = the talker's
    step: float = 0.25
    margin: float = 0.3
    ghost_step: float = 0.3        # grid for the ghost search; 0 = skip it
    goal_db: float = 10.0


class BatchReq(BaseModel):
    items: list[SceneReq]
    labels: list[str] = Field(default_factory=list)
    region: bool = False
    region_step: float = 1.0
    margin: float = 0.3
    goal_db: float = 10.0
    ghost_step: float = 0.0


class ContributionReq(SceneReq):
    names: list[str] = Field(default_factory=list)
    region: bool = False
    region_step: float = 1.0
    margin: float = 0.3
    goal_db: float = 10.0
    ghost_step: float = 0.0
