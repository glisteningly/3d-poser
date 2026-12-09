export const SETTINGS_KEY = "rina-poser.preferences.v1";
export const defaults = {
  focal: 61,
  linkComposition: false,
  background: "#202630",
  exposure: 1,
  grid: true,
  axes: false,
  transparent: false,
  width: 1536,
  height: 2048,
  opacity: 0.35,
  showPoints: true,
};
export type Settings = typeof defaults;
export function readSettings(): Settings {
  const result = { ...defaults };
  try {
    const value = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    if (!value || typeof value !== "object") return result;
    for (const key of [
      "grid",
      "axes",
      "transparent",
      "showPoints",
      "linkComposition",
    ] as const)
      if (typeof value[key] === "boolean") result[key] = value[key];
    if (
      typeof value.background === "string" &&
      /^#[\da-f]{6}$/i.test(value.background)
    )
      result.background = value.background;
    const ranges = {
      focal: [15, 200],
      exposure: [0.1, 3],
      width: [128, 8192],
      height: [128, 8192],
      opacity: [0, 1],
    } as const;
    for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
      const n = value[key],
        [min, max] = ranges[key];
      if (
        typeof n === "number" &&
        Number.isFinite(n) &&
        n >= min &&
        n <= max &&
        (!(key === "width" || key === "height") || Number.isInteger(n))
      )
        result[key] = n;
    }
    if (result.width * result.height > 34000000) {
      result.width = defaults.width;
      result.height = defaults.height;
    }
  } catch {
    /* Unavailable storage or malformed preferences use safe defaults. */
  }
  return result;
}
export function writeSettings(settings: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* Storage restrictions must not stop the viewer. */
  }
}
