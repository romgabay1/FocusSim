// Colours: the heat-map colour scale (jet-like, as in FocusAnalyzer) and Pi-unit colours.

// Jet-like stops: dark blue -> blue -> cyan -> yellow -> red -> dark red
const STOPS = [
  [0.0, [0, 0, 110]], [0.12, [0, 0, 255]], [0.36, [0, 230, 255]], [0.5, [80, 255, 140]],
  [0.64, [255, 240, 0]], [0.88, [255, 30, 0]], [1.0, [140, 0, 0]],
];

export const HEAT_SCALE = STOPS.map(([t, c]) => [t, `rgb(${c.join(",")})`]);

export function heatRGB(t) {
  t = Math.min(Math.max(t, 0), 1);
  for (let i = 1; i < STOPS.length; i++) {
    if (t <= STOPS[i][0]) {
      const [t0, c0] = STOPS[i - 1], [t1, c1] = STOPS[i];
      const u = (t - t0) / (t1 - t0 || 1);
      return [0, 1, 2].map((k) => Math.round(c0[k] + u * (c1[k] - c0[k])));
    }
  }
  return STOPS[STOPS.length - 1][1];
}

const UNIT = ["#38bdf8", "#f472b6", "#facc15", "#4ade80", "#c084fc", "#fb923c"];
export function unitColor(name, units) {
  const i = units.findIndex((u) => u.name === name);
  return UNIT[(i < 0 ? 0 : i) % UNIT.length];
}
export const OFF = "#5b6270";
export const TALKER = "#22ff9a";
export const INTERF = "#ff5470";
export const ACCENT = "#4fd1ff";
export const KEEP_COLORS = ["#ffb020", "#c084fc", "#4ade80", "#f472b6"];

export function indexColor(i, n) {
  const h = (i / Math.max(n, 1)) * 300;
  return `hsl(${h},85%,60%)`;
}

// Plotly writes into the layout objects it is given (axis type, range...), so every
// plot gets fresh style objects: never share one layout object between plots.
export const plotBase = () => ({
  paper_bgcolor: "rgba(0,0,0,0)",
  plot_bgcolor: "rgba(0,0,0,0)",
  font: { color: "#c9d3e0", size: 11, family: "Inter, system-ui, sans-serif" },
  margin: { l: 44, r: 10, t: 8, b: 30 },
});
export const axisStyle = () => ({ gridcolor: "#243040", zerolinecolor: "#3a4a60", linecolor: "#3a4a60", tickfont: { size: 10 } });
