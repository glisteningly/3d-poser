// The algorithm and UI stay shared; only file access and asset origins differ.
export function modelUrl(file: string) {
  if (location.protocol === "rina:")
    return "rina://models/" + encodeURIComponent(file);
  return new URL(
    import.meta.env.BASE_URL + "models/" + encodeURIComponent(file),
    document.baseURI,
  ).href;
}
export const desktop = Boolean(
  (window as Window & { rinaExports?: unknown }).rinaExports,
);
