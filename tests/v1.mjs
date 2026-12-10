import { chromium } from "playwright";
import { createServer } from "vite";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { PNG } from "pngjs";
await fs.mkdir("test-results", { recursive: true });
const server = await createServer({ server: { port: 5174, strictPort: true } });
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({
  viewport: { width: 1500, height: 980 },
  acceptDownloads: true,
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const report = [];
const pass = (x) => {
  report.push(x);
  console.log("PASS", x);
};
async function pose() {
  const d = page.waitForEvent("download");
  await page.getByRole("button", { name: "保存姿态", exact: true }).click();
  const file = await d;
  return JSON.parse(await fs.readFile(await file.path(), "utf8"));
}
try {
  await page.goto("http://127.0.0.1:5174");
  await page
    .getByRole("status")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
  await page.screenshot({ path: "test-results/v1-high.png" });
  const original = await pose();
  assert.equal(original.model, "Rina_V3_low.glb");
  assert.equal(
    await page.getByRole("button", { name: /轻量模型|低模/ }).count(),
    1,
  );
  pass("默认加载低模并完成 WebGL 渲染");
  await page.getByLabel("左右转头", { exact: true }).fill("37");
  await page.getByLabel("抬头 / 低头", { exact: true }).fill("-19");
  await page.getByLabel("侧倾", { exact: true }).fill("26");
  const rotated = await pose();
  assert.notDeepEqual(rotated.rotation, original.rotation);
  assert.ok(rotated.rotation.slice(0, 3).every((x) => Math.abs(x) > 0.05));
  pass("三轴复合旋转（含侧倾）");
  await page.getByRole("button", { name: "↷ +5°", exact: true }).click();
  const rolled = await pose();
  assert.notDeepEqual(rolled.camera.up, original.camera.up);
  const canvas = page.locator(".render-host canvas");
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(200);
  assert.notDeepEqual((await pose()).camera.position, rolled.camera.position);
  pass("相机独立侧倾与滚轮缩放");
  await page.getByLabel("载入姿态文件", { exact: true }).setInputFiles({
    name: "pose.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(rotated)),
  });
  await page.getByRole("status").filter({ hasText: "已恢复姿态" }).waitFor();
  const restored = await pose();
  restored.rotation.forEach((x, i) =>
    assert.ok(Math.abs(x - rotated.rotation[i]) < 1e-6),
  );
  pass("姿态 JSON 保存与恢复");
  await page.getByRole("button", { name: "重置视角 ⟲", exact: true }).click();
  await page.getByLabel("透明背景 PNG", { exact: true }).check();
  let download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 PNG ↗", exact: true }).click();
  let image = await download;
  await image.saveAs("test-results/v1-transparent.png");
  const png = PNG.sync.read(
    await fs.readFile("test-results/v1-transparent.png"),
  );
  assert.equal(png.width, 1536);
  assert.equal(png.height, 2048);
  assert.equal(png.data[3], 0);
  assert.ok(png.data.some((x, i) => i % 4 === 3 && x > 0));
  pass("1536 × 2048 透明截图与非空模型像素");
  await page.getByRole("button", { name: "4K", exact: true }).click();
  await page.getByLabel("透明背景 PNG", { exact: true }).uncheck();
  download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 PNG ↗", exact: true }).click();
  image = await download;
  await image.saveAs("test-results/v1-4k.png");
  const png4 = PNG.sync.read(await fs.readFile("test-results/v1-4k.png"));
  assert.equal(png4.width, 3840);
  assert.equal(png4.height, 2160);
  assert.equal(png4.data[3], 255);
  pass("3840 × 2160 不透明截图");
  await page
    .locator('input[type=file][accept=".glb"]')
    .setInputFiles("model/Rina_V3_low.glb");
  await page
    .getByRole("status")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
  assert.equal((await pose()).model, "Rina_V3_low.glb");
  await page.getByRole("button", { name: "3:4", exact: true }).click();
  await page.screenshot({ path: "test-results/v1-low.png" });
  await page.getByRole("button", { name: /Rina · 高清模型/ }).click();
  await page
    .locator(".notice")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
  assert.equal((await pose()).model, "Rina_V3_high.glb");
  pass("低模可手动导入，高清模型可从模型卡片重新加载");
  await page.getByLabel("截图宽度", { exact: true }).fill("9000");
  await page.getByRole("button", { name: "导出 PNG ↗", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "截图尺寸须" }).waitFor();
  pass("非法截图尺寸被拦截");
  await page.locator('input[type=file][accept=".glb"]').setInputFiles({
    name: "broken.glb",
    mimeType: "model/gltf-binary",
    buffer: Buffer.from("invalid"),
  });
  await page.locator(".notice.error").waitFor();
  assert.equal((await pose()).model, "Rina_V3_high.glb");
  pass("损坏 GLB 报错并保留已加载模型");
  assert.deepEqual(errors, []);
  pass("无未捕获 JavaScript 异常");
  await fs.writeFile(
    "test-results/v1-report.json",
    JSON.stringify({ passed: true, checks: report }, null, 2),
  );
} finally {
  await browser.close();
  await server.close();
}
