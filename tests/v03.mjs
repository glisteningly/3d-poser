import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { _electron, chromium } from "playwright";
import { PNG } from "pngjs";
import { PerspectiveCamera, Vector3 } from "three";
import { createServer } from "vite";

const output = path.resolve("test-results");
await fs.mkdir(output, { recursive: true });
const server = await createServer({ server: { port: 5177, strictPort: true } });
await server.listen();
let browser;
let desktop;
const errors = [];
const checks = [];
const verify = (condition, label) => {
  assert.ok(condition, label);
  checks.push(label);
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const ready = (page) =>
  page.locator(".notice").filter({ hasText: "模型已就绪" }).waitFor();
const lens = (page, mm) => button(page, mm + "mm").click();
async function download(page, name) {
  const pending = page.waitForEvent("download");
  await button(page, name).click();
  const file = await pending;
  return fs.readFile(await file.path());
}
const readPose = async (page) => JSON.parse(await download(page, "保存姿态"));
const distance = (pose) =>
  new Vector3()
    .fromArray(pose.camera.position)
    .distanceTo(new Vector3().fromArray(pose.camera.target));
const near = (a, b, tolerance = 1e-7) => Math.abs(a - b) <= tolerance;
const screenX = (pose, point) => {
  const camera = new PerspectiveCamera(pose.camera.fov, 0.75);
  camera.position.fromArray(pose.camera.position);
  camera.up.fromArray(pose.camera.up);
  camera.lookAt(new Vector3().fromArray(pose.camera.target));
  camera.updateMatrixWorld();
  return point.clone().project(camera).x;
};

try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 1500, height: 980 },
    acceptDownloads: true,
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:5177");
  await ready(page);
  const eyeLevel = await readPose(page);
  verify(
    near(eyeLevel.camera.position[1], 0.368) &&
      near(distance(eyeLevel), 4.2) &&
      eyeLevel.camera.target.every((n) => n === 0) &&
      eyeLevel.rotation[3] === 1,
    "高清模型默认机位与双眼同高，保留胸像构图和初始姿态",
  );
  await page.locator("#camera-distance").fill("5");
  await page.locator("#camera-distance").press("Tab");
  await button(page, "重置视角 ⟲").click();
  assert.deepEqual((await readPose(page)).camera, eyeLevel.camera);
  await lens(page, 35);
  const base = await readPose(page);
  await lens(page, 85);
  const fixed = await readPose(page);
  verify(
    near(distance(fixed), 4.2) && fixed.camera.fov < base.camera.fov,
    "固定机位保持真实相机距离",
  );
  await lens(page, 35);
  await page.getByLabel("保持构图", { exact: true }).check();
  await button(page, "保存 A").click();
  await lens(page, 85);
  const linked = await readPose(page);
  const flat = new Vector3(0.25, 0, 0),
    raised = new Vector3(0.25, 0, 0.4);
  const oldDepthRatio = screenX(base, raised) / screenX(base, flat);
  const newDepthRatio = screenX(linked, raised) / screenX(linked, flat);
  verify(
    near(distance(linked), 10.2) &&
      near(screenX(base, flat), screenX(linked, flat)) &&
      newDepthRatio < oldDepthRatio,
    "35→85 mm 联动保持参考平面尺度并产生真实深度透视",
  );
  await lens(page, 24);
  await lens(page, 135);
  await lens(page, 85);
  verify(
    near(distance(await readPose(page)), 10.2),
    "往返切换焦段无累计距离漂移",
  );
  await page.locator("#camera-distance").fill("200");
  await page.locator("#camera-distance").press("Tab");
  await lens(page, 135);
  const rejected = await readPose(page);
  verify(
    near(distance(rejected), 200) &&
      (await page.locator("#focal").inputValue()) === "85",
    "联动遇到远距边界时保持原相机状态",
  );
  await button(page, "撤销上次调整").click();
  verify(near(distance(await readPose(page)), 10.2), "撤销恢复上一次距离");
  await button(page, "恢复 A").click();
  verify(
    near(distance(await readPose(page)), 4.2) &&
      (await page.locator("#focal").inputValue()) === "35",
    "A/B 可恢复焦距及距离",
  );

  await page.getByLabel("截图宽度", { exact: true }).fill("640");
  await page.getByLabel("截图高度", { exact: true }).fill("800");
  const fullBytes = await download(page, "导出 PNG ↗");
  const full = PNG.sync.read(fullBytes);
  const bounds = await page.getByTestId("viewport").boundingBox();
  await button(page, "手动框选").click();
  await page.mouse.click(
    bounds.x + bounds.width / 4,
    bounds.y + bounds.height / 4,
  );
  await page.mouse.click(
    bounds.x + bounds.width * 0.75,
    bounds.y + bounds.height * 0.75,
  );
  const saveParameters = page.getByLabel("同时保存 JSON 参数", { exact: true });
  await saveParameters.check();
  const sidecar = page.waitForEvent("download", (file) =>
    file.suggestedFilename().endsWith(".json"),
  );
  const cropped = PNG.sync.read(await download(page, "导出 PNG ↗"));
  const { crop } = JSON.parse(
    await fs.readFile(await (await sidecar).path(), "utf8"),
  );
  await saveParameters.uncheck();
  assert.ok(near(cropped.width, 320, 2) && near(cropped.height, 400, 2));
  assert.deepEqual([cropped.width, cropped.height], [crop.width, crop.height]);
  let samples = 0,
    close = 0;
  for (let y = 10; y < cropped.height - 10; y += 10) {
    for (let x = 10; x < cropped.width - 10; x += 10) {
      const a = cropped.data[(y * cropped.width + x) * 4];
      const b = full.data[((y + crop.y) * full.width + x + crop.x) * 4];
      if (Math.abs(a - b) < 18) close++;
      samples++;
    }
  }
  verify(close / samples > 0.95, "偏轴裁切与原图对应区域匹配");
  await button(page, "整图").click();

  await page.getByLabel("保持构图", { exact: true }).uncheck();
  await page.locator("#focal").fill("61");
  await page.locator("#focal").press("Tab");
  const reference = await download(page, "导出 PNG ↗");
  await page.locator('input[type=file][accept^="image/"]').setInputFiles({
    name: "reference.png",
    mimeType: "image/png",
    buffer: reference,
  });
  await button(page, "并排对照照片").click();
  await page.getByAltText("当前渲染", { exact: true }).waitFor();
  await page.getByLabel("关键点误差", { exact: true }).check();
  await page
    .getByText(/原始投影 RMS/)
    .waitFor({ timeout: 10000 })
    .catch(async (error) => {
      throw Error(await page.locator(".notice").innerText(), { cause: error });
    });
  await page.getByLabel("相似变换诊断", { exact: true }).check();
  await page.getByText(/对齐后 RMS/).waitFor();
  verify(
    (await page.locator(".comparison-vectors line").count()) >= 5,
    "照片并排、误差矢量及相似变换诊断",
  );
  await button(page, "返回实时视口").click();
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.id = "anchor-test-model";
    input.type = "file";
    input.hidden = true;
    document.body.append(input);
  });
  await page
    .locator("#anchor-test-model")
    .setInputFiles("model/Rina_V2_low.glb");
  const anchorAccuracy = await page.evaluate(async () => {
    const { Viewer } = await import("/src/viewer.ts");
    const { detectFace, imageFromBlob } = await import("/src/face.ts");
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-1000px;width:600px;height:800px";
    document.body.append(host);
    const viewer = new Viewer(host);
    const input = document.querySelector("#anchor-test-model");
    const file = input.files[0];
    const url = URL.createObjectURL(file);
    try {
      await viewer.load(url, file.name);
      const base = viewer.frame();
      const face = await detectFace(
        await imageFromBlob(await viewer.capture(600, 800, false)),
      );
      const points = [168, 33, 263].map((i) =>
        viewer.pick(face.points[i].x, face.points[i].y),
      );
      if (points.some((p) => !p))
        throw Error("无法在 Rina 轻量模型拾取眼角或面部中心");
      const result = viewer.linkedFrame(base, 85, points);
      const fallback = viewer.linkedFrame(base, 85, [
        [1000, 1000, 1000],
        points[1],
        points[2],
      ]);
      const project = (frame) => {
        const camera = viewer.cameraFor(frame);
        return points.map((p) =>
          viewer.model
            .localToWorld(camera.position.clone().fromArray(p))
            .project(camera),
        );
      };
      const [center1, left1, right1] = project(base);
      const [center2, left2, right2] = project(result.frame);
      const scale = (a, b) => Math.hypot((a.x - b.x) * base.aspect, a.y - b.y);
      return {
        anchored: result.anchored,
        fallback: fallback.anchored,
        offset: scale(center1, center2) / (2 * Math.min(1, base.aspect)),
        scaleError: Math.abs(scale(left2, right2) / scale(left1, right1) - 1),
      };
    } finally {
      URL.revokeObjectURL(url);
      input.remove();
      viewer.dispose();
      host.remove();
    }
  });
  verify(
    anchorAccuracy.anchored &&
      !anchorAccuracy.fallback &&
      anchorAccuracy.offset < 0.01 &&
      anchorAccuracy.scaleError < 0.02,
    "轻量模型面部锚点维持位置和尺度，遮挡或越界时回退",
  );
  await lens(page, 35);
  await button(page, "生成焦段预览").click();
  await page.getByAltText("85 mm 渲染", { exact: true }).waitFor();
  verify(
    (await page.locator(".focal-comparison article").count()) === 3 &&
      (await page.locator("#focal").inputValue()) === "35",
    "顺序预览三个焦段并保留原相机",
  );
  await page.screenshot({ path: path.join(output, "v03-comparison.png") });
  await button(page, "返回实时视口").click();
  await page.getByLabel("截图宽度", { exact: true }).fill("8192");
  await page.getByLabel("截图高度", { exact: true }).fill("128");
  await page.locator("#focal").fill("200");
  await page.locator("#focal").press("Tab");
  const ultrawide = await readPose(page);
  await page.locator('input[type=file][accept=".json"]').setInputFiles({
    name: "ultrawide.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(ultrawide)),
  });
  await page.locator(".notice").filter({ hasText: "已恢复姿态" }).waitFor();
  verify(
    ultrawide.camera.fov < 1 &&
      (await page.locator("#focal").inputValue()) === "200",
    "合法超宽画幅的窄 FOV 姿态可恢复",
  );

  const profile = await fs.mkdtemp(path.join(output, "v03-electron-"));
  const folder = await fs.mkdtemp(path.join(output, "v03-exports-"));
  desktop = await _electron.launch({
    args: [".", "--user-data-dir=" + profile],
  });
  const window = await desktop.firstWindow();
  window.on("pageerror", (e) => errors.push(e.message));
  await ready(window);
  await desktop.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [selected],
    });
  }, folder);
  await window.getByLabel("85 mm", { exact: true }).uncheck();
  await window.getByLabel("同时保存 JSON 参数", { exact: true }).check();
  await window.getByLabel("生成焦段联系表", { exact: true }).check();
  await window.getByLabel("截图宽度", { exact: true }).fill("480");
  await window.getByLabel("截图高度", { exact: true }).fill("640");
  const desktopBounds = await window.getByTestId("viewport").boundingBox();
  await button(window, "手动框选").click();
  await window.mouse.click(
    desktopBounds.x + desktopBounds.width * 0.32,
    desktopBounds.y + desktopBounds.height * 0.28,
  );
  await window.mouse.click(
    desktopBounds.x + desktopBounds.width * 0.65,
    desktopBounds.y + desktopBounds.height * 0.53,
  );
  await window.locator(".notice").filter({ hasText: "裁切框已设置" }).waitFor();
  await window.evaluate(() => {
    Date.now = () => 1234567890123;
  });
  await button(window, "批量导出").click();
  await window
    .locator(".notice")
    .filter({ hasText: "已导出 2 张 PNG" })
    .waitFor();
  const files = await fs.readdir(folder);
  assert.equal(files.filter((f) => f.endsWith(".png")).length, 3);
  const metadata = await Promise.all(
    files
      .filter((f) => f.endsWith(".json"))
      .map(async (f) =>
        JSON.parse(await fs.readFile(path.join(folder, f), "utf8")),
      ),
  );
  assert.deepEqual(metadata.map((x) => x.camera.focal).sort(), [35, 50]);
  verify(
    metadata.every(
      (x) =>
        near(x.resolution.width, 158, 2) &&
        x.frame.width === 480 &&
        x.crop &&
        x.anchorMode === "target",
    ),
    "Electron 目录写入、逐焦段 PNG 与元数据以及联系表",
  );
  const firstPng = files.find(
    (f) => f.includes("_f035_") && f.endsWith(".png"),
  );
  const existing = await fs.readFile(path.join(folder, firstPng));
  await button(window, "批量导出").click();
  await window
    .locator(".notice")
    .filter({ hasText: "目标文件已存在" })
    .waitFor();
  verify(
    existing.equals(await fs.readFile(path.join(folder, firstPng))),
    "重名提示保留已存在的 PNG",
  );
  await window.evaluate(() => {
    Date.now = () => 1234567890124;
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      toBlob.call(
        this,
        (blob) => setTimeout(() => callback(blob), 500),
        ...args,
      );
    };
  });
  await button(window, "批量导出").click();
  await button(window, "取消").click();
  await window.locator(".notice").filter({ hasText: "已取消" }).waitFor();
  verify(
    (await fs.readdir(folder)).length === files.length &&
      (await window.locator("#focal").inputValue()) === "61",
    "批量取消保留已保存文件和原相机",
  );
  assert.deepEqual(errors, []);
  await fs.writeFile(
    path.join(output, "v03-report.json"),
    JSON.stringify(
      {
        checks,
        anchorAccuracy,
        depthRatios: [oldDepthRatio, newDepthRatio],
        cropPixelAgreement: close / samples,
      },
      null,
      2,
    ),
  );
  checks.forEach((check) => console.log("PASS", check));
} finally {
  await desktop?.close();
  await browser?.close();
  await server.close();
}
