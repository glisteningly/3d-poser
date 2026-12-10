import { createServer } from "vite";
import { PerspectiveCamera, Euler, Quaternion, Vector3 } from "three";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
const server = await createServer();
try {
  const { fitPose } = await server.ssrLoadModule("/src/pose-fit.ts");
  const { emptyCalibration, parseCalibration } = await server.ssrLoadModule(
    "/src/calibration.ts",
  );
  const c = emptyCalibration("a".repeat(64), "synthetic.glb");
  const positions = [
    [-0.28, 0.35, 0.08],
    [-0.09, 0.35, 0.12],
    [0.09, 0.35, 0.12],
    [0.28, 0.35, 0.08],
    [0, 0.32, 0.18],
    [0, 0.1, 0.36],
    [-0.1, 0.08, 0.2],
    [0.1, 0.08, 0.2],
    [-0.16, -0.13, 0.1],
    [0.16, -0.13, 0.1],
    [0, -0.1, 0.16],
    [0, -0.19, 0.15],
    [0, -0.4, 0.04],
  ];
  c.points.forEach((p, i) => (p.position = positions[i]));
  const initialQ = new Quaternion().setFromEuler(
    new Euler(-0.12, 0.39, 0.22, "YXZ"),
  );
  const truthQ = new Quaternion().setFromEuler(
    new Euler(-0.17, 0.32, 0.26, "YXZ"),
  );
  const base = new PerspectiveCamera(32, 0.75, 0.01, 1000);
  base.setFocalLength(61);
  base.position.set(0, 0.3, 4.2);
  base.lookAt(0, 0, 0);
  base.updateMatrixWorld();
  const truth = base.clone();
  truth.position.add(new Vector3(0.12, -0.05, -0.8));
  truth.lookAt(0.12, -0.05, -0.8);
  truth.updateMatrixWorld();
  const targets = c.points.map((p, i) => {
    const v = new Vector3()
      .fromArray(positions[i])
      .applyQuaternion(truthQ)
      .project(truth);
    return { id: p.id, x: (v.x + 1) / 2, y: (1 - v.y) / 2, enabled: true };
  });
  const frame = {
    position: base.position.toArray(),
    target: [0, 0, 0],
    up: [0, 1, 0],
    fov: base.fov,
    focal: 61,
    aspect: 0.75,
  };
  const pose = {
    version: 1,
    model: c.model,
    rotation: initialQ.toArray(),
    camera: frame,
  };
  const input = {
    calibration: c,
    points: positions,
    targets,
    pose,
    frame,
    mode: "same",
  };
  const fitted = await fitPose(input);
  const degrees =
    (new Quaternion().fromArray(fitted.pose.rotation).angleTo(truthQ) * 180) /
    Math.PI;
  console.log("Synthetic fit", degrees, fitted.rms, fitted.beforeRms);
  assert.ok(degrees < 0.5);
  assert.ok(fitted.rms < 1e-4);
  assert.equal(fitted.frame.focal, 61);
  assert.deepEqual(fitted.frame.up, frame.up);
  const startDirection = new Vector3()
    .fromArray(frame.target)
    .sub(new Vector3().fromArray(frame.position))
    .normalize();
  const finalDirection = new Vector3()
    .fromArray(fitted.frame.target)
    .sub(new Vector3().fromArray(fitted.frame.position))
    .normalize();
  assert.ok(startDirection.distanceTo(finalDirection) < 1e-10);
  assert.ok(
    new Vector3()
      .fromArray(fitted.frame.position)
      .distanceTo(new Vector3().fromArray(fitted.frame.target)) <
      new Vector3().fromArray(frame.position).length(),
  );
  assert.ok(fitted.rms < fitted.beforeRms * 0.01);
  const shifted = structuredClone(targets);
  shifted[8].x -= 0.035;
  shifted[9].x += 0.035;
  shifted[10].y -= 0.02;
  shifted[12].y += 0.04;
  const robust = await fitPose({
    ...input,
    mode: "different",
    targets: shifted,
  });
  const robustError =
    (new Quaternion().fromArray(robust.pose.rotation).angleTo(truthQ) * 180) /
    Math.PI;
  console.log("Different-face outlier fit", robustError, robust.normalizedRms);
  assert.ok(robustError < 5);
  await assert.rejects(
    () =>
      fitPose({
        ...input,
        targets: targets.map((t, i) => ({ ...t, enabled: i < 7 })),
      }),
    /不足/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => fitPose(input, controller.signal), /取消/);
  assert.throws(() => parseCalibration(c, "b".repeat(64)), /不属于/);
  const flat = structuredClone(c);
  flat.points.forEach((p) => (p.position[2] = 0));
  await assert.rejects(() => fitPose({ ...input, calibration: flat }), /退化/);
  const invalid = structuredClone(c);
  invalid.points[0].weight = -1;
  await assert.rejects(
    () => fitPose({ ...input, calibration: invalid }),
    /权重/,
  );
  await fs.mkdir("test-results", { recursive: true });
  await fs.writeFile(
    "test-results/pose-fit-report.json",
    JSON.stringify(
      {
        passed: true,
        degrees,
        rms: fitted.rms,
        robustError,
        checks: [
          "known perspective pose recovery",
          "fixed focal and camera up",
          "shape outliers",
          "insufficient points",
          "cancellation",
          "model fingerprint mismatch",
          "degenerate calibration geometry",
          "invalid weights",
        ],
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS synthetic perspective, robust fitting and validation checks",
  );
} finally {
  await server.close();
}
