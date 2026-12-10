export const landmarkDefinitions = [
  { id: "rightOuterEye", index: 33, label: "右眼外眼角", weight: 1 },
  { id: "rightInnerEye", index: 133, label: "右眼内眼角", weight: 1 },
  { id: "leftInnerEye", index: 362, label: "左眼内眼角", weight: 1 },
  { id: "leftOuterEye", index: 263, label: "左眼外眼角", weight: 1 },
  { id: "noseRoot", index: 168, label: "鼻根", weight: 1 },
  { id: "noseTip", index: 1, label: "鼻尖", weight: 0.65 },
  { id: "rightNose", index: 98, label: "右侧鼻翼", weight: 0.6 },
  { id: "leftNose", index: 327, label: "左侧鼻翼", weight: 0.6 },
  { id: "rightMouth", index: 61, label: "右嘴角", weight: 0.25 },
  { id: "leftMouth", index: 291, label: "左嘴角", weight: 0.25 },
  { id: "upperLip", index: 0, label: "上唇中心", weight: 0.2 },
  { id: "lowerLip", index: 17, label: "下唇中心", weight: 0.2 },
  { id: "chin", index: 152, label: "下巴中心（正面）", weight: 0.15 },
] as const;
export type LandmarkId = (typeof landmarkDefinitions)[number]["id"];
export type CalibrationPoint = {
  id: LandmarkId;
  index: number;
  position?: number[];
  enabled: boolean;
  weight: number;
};
export type FaceCalibration = {
  version: 1;
  coordinates: "model-local-v1";
  detector: "face-landmarker-478-v1";
  fingerprint: string;
  model: string;
  updatedAt: string;
  points: CalibrationPoint[];
};
export function emptyCalibration(
  fingerprint: string,
  model: string,
): FaceCalibration {
  return {
    version: 1,
    coordinates: "model-local-v1",
    detector: "face-landmarker-478-v1",
    fingerprint,
    model,
    updatedAt: new Date().toISOString(),
    points: landmarkDefinitions.map((p) => ({
      id: p.id,
      index: p.index,
      enabled: true,
      weight: 1,
    })),
  };
}
export function parseCalibration(
  value: unknown,
  fingerprint: string,
): FaceCalibration {
  const c = value as FaceCalibration;
  if (
    !c ||
    c.version !== 1 ||
    c.coordinates !== "model-local-v1" ||
    c.detector !== "face-landmarker-478-v1" ||
    !/^[a-f0-9]{64}$/.test(c.fingerprint) ||
    c.fingerprint !== fingerprint ||
    typeof c.model !== "string" ||
    c.model.length > 255 ||
    !Array.isArray(c.points) ||
    c.points.length !== landmarkDefinitions.length
  )
    throw Error("标定文件无效或不属于当前模型；高低模不能共用标定");
  const points = landmarkDefinitions.map((def) => {
    const matches = c.points.filter((p) => p?.id === def.id);
    if (matches.length !== 1) throw Error("标定点缺失或重复");
    const p = matches[0];
    if (
      p.index !== def.index ||
      typeof p.enabled !== "boolean" ||
      !Number.isFinite(p.weight) ||
      p.weight < 0.05 ||
      p.weight > 5 ||
      (p.position !== undefined &&
        (!Array.isArray(p.position) ||
          p.position.length !== 3 ||
          !p.position.every(
            (n) =>
              typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1e6,
          )))
    )
      throw Error("标定点坐标、索引或权重无效");
    return {
      id: def.id,
      index: def.index,
      enabled: p.enabled,
      weight: p.weight,
      position: p.position?.slice(),
    };
  });
  return {
    ...emptyCalibration(fingerprint, c.model),
    points,
    updatedAt:
      typeof c.updatedAt === "string" ? c.updatedAt : new Date().toISOString(),
  };
}
export function assertSpatialDistribution(positions: number[][]) {
  const mean = [0, 0, 0];
  for (const p of positions)
    for (let i = 0; i < 3; i++) mean[i] += p[i] / positions.length;
  const c = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (const p of positions) {
    const v = p.map((n, i) => n - mean[i]);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) c[i][j] += v[i] * v[j];
  }
  const trace = c[0][0] + c[1][1] + c[2][2];
  const det =
    c[0][0] * (c[1][1] * c[2][2] - c[1][2] ** 2) -
    c[0][1] * (c[0][1] * c[2][2] - c[1][2] * c[0][2]) +
    c[0][2] * (c[0][1] * c[1][2] - c[1][1] * c[0][2]);
  if (
    !Number.isFinite(trace) ||
    trace <= Number.EPSILON ||
    det < trace ** 3 * 1e-8
  )
    throw Error("三维点分布退化，请补充鼻尖等有深度差的有效点");
}
export function validatePoints(c: FaceCalibration) {
  const active = c.points.filter((p) => p.enabled && p.position);
  if (active.length < 8)
    throw Error("至少需要 8 个已标定且启用的点，包含左右眼角和鼻部");
  for (const id of ["rightOuterEye", "leftOuterEye", "noseRoot", "noseTip"])
    if (!active.some((p) => p.id === id))
      throw Error("请标定并启用左右外眼角、鼻根和鼻尖");
  for (let i = 0; i < active.length; i++)
    for (let j = i + 1; j < active.length; j++)
      if (
        Math.hypot(
          ...active[i].position!.map((n, k) => n - active[j].position![k]),
        ) < 1e-7
      )
        throw Error("存在重复的三维点，请重新选取");
  assertSpatialDistribution(active.map((p) => p.position!));
  return active;
}
type StoreBridge = {
  read(fingerprint: string): Promise<unknown>;
  write(fingerprint: string, value: FaceCalibration): Promise<void>;
};
const bridge = () =>
  (window as Window & { rinaCalibration?: StoreBridge }).rinaCalibration;
export async function readCalibration(fingerprint: string) {
  const stored = bridge()
    ? await bridge()!.read(fingerprint)
    : JSON.parse(
        localStorage.getItem("rina-calibration." + fingerprint) ?? "null",
      );
  return stored ? parseCalibration(stored, fingerprint) : undefined;
}
export async function saveCalibration(value: FaceCalibration) {
  const c = parseCalibration(value, value.fingerprint);
  validatePoints(c);
  c.updatedAt = new Date().toISOString();
  if (bridge()) await bridge()!.write(c.fingerprint, c);
  else
    localStorage.setItem(
      "rina-calibration." + c.fingerprint,
      JSON.stringify(c),
    );
  return c;
}
