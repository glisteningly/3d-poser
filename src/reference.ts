import type { FaceResult } from "./face";
import type { Crop } from "./viewer";

type Point = { x: number; y: number };
const indices = [168, 1, 33, 263, 61, 291, 152];

export function containCoordinates(
  point: Point,
  sourceAspect: number,
  destinationAspect: number,
): Point {
  const width = Math.min(1, sourceAspect / destinationAspect);
  const height = Math.min(1, destinationAspect / sourceAspect);
  return {
    x: (1 - width) / 2 + point.x * width,
    y: (1 - height) / 2 + point.y * height,
  };
}

export function compareLandmarks(
  photo: FaceResult,
  render: FaceResult,
  photoAspect: number,
  aspect: number,
  aligned: boolean,
) {
  const metric = (p: Point) => ({ x: p.x * aspect, y: p.y });
  const target = indices.map((i) =>
    metric(containCoordinates(photo.points[i], photoAspect, aspect)),
  );
  const rendered = indices.map((i) => metric(render.points[i]));
  const span = (points: Point[]) =>
    Math.hypot(points[3].x - points[2].x, points[3].y - points[2].y);
  const width = span(target);
  if (width < 0.015 || span(rendered) < 0.015)
    throw Error("眼角间距过小，无法比较误差");
  const frontEnough = (points: Point[]) => {
    const d = (i: number) =>
      Math.hypot(points[i].x - points[0].x, points[i].y - points[0].y);
    return Math.min(d(2), d(3)) / Math.max(d(2), d(3)) >= 0.3;
  };
  if (!frontEnough(target) || !frontEnough(rendered))
    throw Error("侧脸或关键点分布不适合计算误差");
  const center = (points: Point[]) =>
    points.reduce(
      (mean, p) => ({
        x: mean.x + p.x / points.length,
        y: mean.y + p.y / points.length,
      }),
      { x: 0, y: 0 },
    );
  const a = center(rendered),
    b = center(target);
  let dot = 0,
    cross = 0,
    energy = 0;
  rendered.forEach((p, i) => {
    const x = p.x - a.x,
      y = p.y - a.y,
      u = target[i].x - b.x,
      v = target[i].y - b.y;
    dot += x * u + y * v;
    cross += x * v - y * u;
    energy += x * x + y * y;
  });
  const transformed = aligned
    ? rendered.map((p) => ({
        x: b.x + ((p.x - a.x) * dot - (p.y - a.y) * cross) / energy,
        y: b.y + ((p.x - a.x) * cross + (p.y - a.y) * dot) / energy,
      }))
    : rendered;
  const rms = Math.sqrt(
    transformed.reduce(
      (sum, p, i) => sum + (p.x - target[i].x) ** 2 + (p.y - target[i].y) ** 2,
      0,
    ) / target.length,
  );
  return {
    rms: rms / width,
    relativeHeight: rms,
    vectors: transformed.map((p, i) => ({
      x1: p.x / aspect,
      y1: p.y,
      x2: target[i].x / aspect,
      y2: target[i].y,
    })),
  };
}

export function suggestCrop(face: FaceResult, fullHead: boolean): Crop {
  const xs = face.points.map((p) => p.x),
    ys = face.points.map((p) => p.y);
  const left = Math.min(...xs),
    top = Math.min(...ys);
  const width = Math.max(...xs) - left,
    height = Math.max(...ys) - top;
  const x = Math.max(0, left - width * (fullHead ? 0.55 : 0.12));
  const y = Math.max(0, top - height * (fullHead ? 0.75 : 0.13));
  const right = Math.min(1, left + width * (fullHead ? 1.55 : 1.12));
  const bottom = Math.min(1, top + height * (fullHead ? 1.4 : 1.1));
  return { x, y, width: right - x, height: bottom - y };
}

export function pixelCrop(crop: Crop, width: number, height: number): Crop {
  const x = Math.round(crop.x * width),
    y = Math.round(crop.y * height);
  return {
    x,
    y,
    width: Math.min(width, Math.round((crop.x + crop.width) * width)) - x,
    height: Math.min(height, Math.round((crop.y + crop.height) * height)) - y,
  };
}

export function contactSheet(items: { image: ImageBitmap; label: string }[]) {
  const canvas = document.createElement("canvas");
  const columns = Math.min(3, items.length),
    rows = Math.ceil(items.length / columns);
  const cellWidth = 480,
    cellHeight = 550;
  canvas.width = columns * cellWidth;
  canvas.height = rows * cellHeight;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#14171c";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = "19px sans-serif";
  for (const [i, item] of items.entries()) {
    const { image } = item;
    const x = (i % columns) * cellWidth,
      y = Math.floor(i / columns) * cellHeight;
    const scale = Math.min(
      (cellWidth - 20) / image.width,
      (cellHeight - 55) / image.height,
    );
    const w = image.width * scale,
      h = image.height * scale;
    ctx.drawImage(
      image,
      x + (cellWidth - w) / 2,
      y + (cellHeight - 40 - h) / 2,
      w,
      h,
    );
    ctx.fillStyle = "#ffffff";
    ctx.fillText(item.label, x + 12, y + cellHeight - 14);
  }
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error("联系表编码失败"))),
      "image/png",
    ),
  );
}
