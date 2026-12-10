import { Matrix4, Quaternion, Vector3 } from "three";
import {
  landmarkDefinitions,
  assertSpatialDistribution,
  parseCalibration,
  validatePoints,
  type FaceCalibration,
  type LandmarkId,
} from "./calibration";
import type { CameraFrame, Pose } from "./viewer";
export type TargetPoint = {
  id: LandmarkId;
  x: number;
  y: number;
  enabled: boolean;
};
export type FitInput = {
  calibration: FaceCalibration;
  points: number[][];
  targets: TargetPoint[];
  pose: Pose;
  frame: CameraFrame;
  mode: "different" | "same";
};
export type FitResult = {
  pose: Pose;
  frame: CameraFrame;
  beforeRms: number;
  rms: number;
  normalizedRms: number;
  count: number;
  angleChange: number;
  iterations: number;
  mode: "different" | "same";
  calibrationId: string;
  warning?: string;
};
const rotationLimit = (25 * Math.PI) / 180;
function rotation(v: number[]) {
  const angle = Math.hypot(v[0], v[1], v[2]);
  return angle < 1e-12
    ? new Quaternion()
    : new Quaternion().setFromAxisAngle(
        new Vector3(v[0], v[1], v[2]).divideScalar(angle),
        angle,
      );
}
function solve(a: number[][], b: number[]) {
  const m = a.map((row, i) => [...row, b[i]]),
    n = b.length;
  for (let i = 0; i < n; i++) {
    let k = i;
    for (let j = i + 1; j < n; j++)
      if (Math.abs(m[j][i]) > Math.abs(m[k][i])) k = j;
    if (Math.abs(m[k][i]) < 1e-14) return;
    [m[i], m[k]] = [m[k], m[i]];
    const pivot = m[i][i];
    for (let j = i; j <= n; j++) m[i][j] /= pivot;
    for (let r = 0; r < n; r++)
      if (r !== i) {
        const f = m[r][i];
        for (let j = i; j <= n; j++) m[r][j] -= f * m[i][j];
      }
  }
  return m.map((row) => row[n]);
}
// Locally initialized perspective pose refinement: six bounded parameters, robust
// reprojection loss, finite-difference LM. No focal-length or shape optimization.
export async function fitPose(
  input: FitInput,
  signal?: AbortSignal,
): Promise<FitResult> {
  const active = validatePoints(
    parseCalibration(input.calibration, input.calibration.fingerprint),
  );
  const pairs = active.flatMap((p) => {
    const t = input.targets.find((t) => t.id === p.id);
    const index = input.calibration.points.findIndex((x) => x.id === p.id);
    const world = input.points[index];
    if (!t?.enabled) return [];
    if (
      !world ||
      world.length !== 3 ||
      !world.every(Number.isFinite) ||
      ![t.x, t.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
    )
      throw Error("照片点或模型点无效");
    const def = landmarkDefinitions.find((d) => d.id === p.id)!;
    return [
      {
        id: p.id,
        point: new Vector3().fromArray(world),
        x: t.x,
        y: t.y,
        weight: p.weight * (input.mode === "different" ? def.weight : 1),
      },
    ];
  });
  if (pairs.length < 8)
    throw Error("有效对应点不足 8 个，请检查照片点和启用状态");
  const find = (id: LandmarkId) => {
    const p = pairs.find((p) => p.id === id);
    if (!p) throw Error("请保留左右外眼角、鼻根和鼻尖");
    return p;
  };
  const l = find("leftOuterEye"),
    r = find("rightOuterEye"),
    nose = find("noseRoot");
  find("noseTip");
  const aspect = input.frame.aspect;
  const eyeSpan = Math.hypot((l.x - r.x) * aspect, l.y - r.y);
  const dl = Math.hypot((l.x - nose.x) * aspect, l.y - nose.y),
    dr = Math.hypot((r.x - nose.x) * aspect, r.y - nose.y);
  if (eyeSpan < 0.02 || Math.min(dl, dr) / Math.max(dl, dr) < 0.25)
    throw Error("面部过小或侧脸过于明显，无法可靠精细匹配");
  const mean = pairs
    .reduce((a, p) => a.add(p.point), new Vector3())
    .divideScalar(pairs.length);
  assertSpatialDistribution(pairs.map((p) => p.point.toArray()));
  const origin = new Vector3().fromArray(input.frame.position),
    target = new Vector3().fromArray(input.frame.target);
  const cameraQ = new Quaternion().setFromRotationMatrix(
    new Matrix4().lookAt(
      origin,
      target,
      new Vector3().fromArray(input.frame.up),
    ),
  );
  const inverse = cameraQ.clone().invert(),
    baseQ = new Quaternion().fromArray(input.pose.rotation).normalize();
  // Three.js film gauge is 35 mm; portrait retains the vertical 35 mm aperture.
  const fy = input.frame.focal / (35 / Math.max(aspect, 1)),
    fx = fy / aspect;
  if (
    !Number.isFinite(fy) ||
    input.frame.focal < 15 ||
    input.frame.focal > 200 ||
    aspect <= 0
  )
    throw Error("无效的相机参数");
  function project(params: number[]) {
    const q = rotation(params).multiply(baseQ),
      shift = new Vector3(params[3], params[4], params[5]);
    return pairs.map((p) => {
      const v = p.point
        .clone()
        .applyQuaternion(q)
        .sub(origin)
        .applyQuaternion(inverse)
        .add(shift);
      if (v.z >= -0.015) return undefined;
      return {
        x: 0.5 + (fx * v.x) / -v.z,
        y: 0.5 - (fy * v.y) / -v.z,
        depth: -v.z,
      };
    });
  }
  const huber = eyeSpan * 0.08,
    prior = eyeSpan * Math.sqrt(input.mode === "different" ? 0.03 : 0.001);
  function residual(params: number[]) {
    const projected = project(params);
    if (projected.some((p) => !p)) return;
    const result: number[] = [];
    projected.forEach((p, i) => {
      const dx = (p!.x - pairs[i].x) * aspect,
        dy = p!.y - pairs[i].y,
        n = Math.hypot(dx, dy);
      const robust =
        n > huber ? Math.sqrt(2 * huber * n - huber * huber) / n : 1;
      const w = Math.sqrt(pairs[i].weight) * robust;
      result.push(dx * w, dy * w);
    });
    result.push(params[0] * prior, params[1] * prior, params[2] * prior);
    return result;
  }
  const cost = (r: number[]) => r.reduce((s, v) => s + v * v, 0);
  const rms = (p: number[]) => {
    const projected = project(p);
    let error = 0,
      weights = 0;
    for (let i = 0; i < pairs.length; i++) {
      if (!projected[i]) return Infinity;
      error +=
        pairs[i].weight *
        (((projected[i]!.x - pairs[i].x) * aspect) ** 2 +
          (projected[i]!.y - pairs[i].y) ** 2);
      weights += pairs[i].weight;
    }
    return Math.sqrt(error / weights);
  };
  let params = [0, 0, 0, 0, 0, 0];
  const beforeRms = rms(params);
  // Use observed face size and center to initialize translation, preserving orientation.
  const projected = project(params);
  if (projected.every(Boolean)) {
    const li = pairs.indexOf(l),
      ri = pairs.indexOf(r);
    const span = Math.hypot(
      (projected[li]!.x - projected[ri]!.x) * aspect,
      projected[li]!.y - projected[ri]!.y,
    );
    const worldCenter = mean
      .clone()
      .applyQuaternion(baseQ)
      .sub(origin)
      .applyQuaternion(inverse);
    const desiredDepth = Math.max(
      0.1,
      Math.min(150, (-worldCenter.z * span) / eyeSpan),
    );
    const cx = pairs.reduce((s, p) => s + p.x, 0) / pairs.length,
      cy = pairs.reduce((s, p) => s + p.y, 0) / pairs.length;
    const guess = [
      0,
      0,
      0,
      ((cx - 0.5) * desiredDepth) / fx - worldCenter.x,
      ((0.5 - cy) * desiredDepth) / fy - worldCenter.y,
      -desiredDepth - worldCenter.z,
    ];
    if (residual(guess) && cost(residual(guess)!) < cost(residual(params)!))
      params = guess;
  }
  let lambda = 1e-3,
    iterations = 0;
  for (; iterations < 100; iterations++) {
    if (signal?.aborted) throw new DOMException("已取消精细匹配", "AbortError");
    if (iterations % 4 === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const values = residual(params);
    if (!values) throw Error("初始模型在相机后方，请先自动匹配朝向");
    const jacobian = Array.from({ length: values.length }, () =>
      Array(6).fill(0),
    );
    for (let j = 0; j < 6; j++) {
      const step = 1e-5 * Math.max(1, Math.abs(params[j])),
        p = params.slice();
      p[j] += step;
      const next = residual(p);
      if (!next) continue;
      for (let i = 0; i < values.length; i++)
        jacobian[i][j] = (next[i] - values[i]) / step;
    }
    const a = Array.from({ length: 6 }, () => Array(6).fill(0)),
      b = Array(6).fill(0);
    for (let i = 0; i < values.length; i++)
      for (let j = 0; j < 6; j++) {
        b[j] -= jacobian[i][j] * values[i];
        for (let k = 0; k < 6; k++) a[j][k] += jacobian[i][j] * jacobian[i][k];
      }
    for (let i = 0; i < 6; i++) a[i][i] += lambda * Math.max(a[i][i], 1e-6);
    const delta = solve(a, b);
    if (!delta) break;
    const next = params.map((v, i) => v + delta[i]);
    const angle = Math.hypot(...next.slice(0, 3));
    if (angle > rotationLimit)
      for (let i = 0; i < 3; i++) next[i] *= rotationLimit / angle;
    const trial = residual(next);
    if (trial && cost(trial) < cost(values)) {
      const improvement = cost(values) - cost(trial);
      params = next;
      lambda = Math.max(1e-8, lambda * 0.3);
      if (improvement < 1e-12 || Math.hypot(...delta) < 1e-7) break;
    } else {
      lambda *= 8;
      if (lambda > 1e9) break;
    }
  }
  if (signal?.aborted) throw new DOMException("已取消精细匹配", "AbortError");
  const q = rotation(params).multiply(baseQ).normalize();
  const cameraShift = new Vector3(params[3], params[4], params[5])
    .applyQuaternion(cameraQ)
    .negate();
  const forward = new Vector3(0, 0, -1).applyQuaternion(cameraQ);
  // Keep the observation center on its original depth plane. Lateral motion pans
  // both camera and center; axial motion changes the displayed camera distance.
  const lateralShift = cameraShift
    .clone()
    .addScaledVector(forward, -cameraShift.dot(forward));
  const forwardDistance = origin.distanceTo(target) - cameraShift.dot(forward);
  const position = origin.clone().add(cameraShift),
    center = target.clone().add(lateralShift),
    distance = position.distanceTo(center);
  const finalRms = rms(params),
    normalizedRms = finalRms / eyeSpan;
  const finalAngle = Math.hypot(...params.slice(0, 3));
  if (finalAngle >= rotationLimit * 0.999)
    throw Error("已达到角度调整边界，请先改善初始朝向再重试");
  const depths = project(params).map((p) => p?.depth ?? 0);
  if (
    forwardDistance < 0.05 ||
    distance < 0.05 ||
    distance > 200 ||
    !Number.isFinite(finalRms) ||
    normalizedRms > 0.4 ||
    depths.some((depth) => depth < 0.05 || depth > 200)
  )
    throw Error("残余偏差过大，无法生成可靠候选；请检查标定点、照片或初始角度");
  const frame = {
    ...input.frame,
    position: position.toArray(),
    target: center.toArray(),
  };
  const pose = {
    ...input.pose,
    rotation: q.toArray(),
    camera: {
      position: frame.position,
      target: frame.target,
      up: [...frame.up],
      fov: frame.fov,
    },
  };
  return {
    pose,
    frame,
    beforeRms,
    rms: finalRms,
    normalizedRms,
    count: pairs.length,
    angleChange: (finalAngle * 180) / Math.PI,
    iterations: iterations + 1,
    mode: input.mode,
    calibrationId: input.calibration.fingerprint,
    warning:
      normalizedRms > 0.15
        ? "残余差异较大；误差下降不代表真实朝向更准确"
        : undefined,
  };
}
