import { chromium } from "playwright";
import { createServer } from "vite";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { Quaternion } from "three";
const server = await createServer({ server: { port: 5175, strictPort: true } });
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({
  viewport: { width: 1500, height: 980 },
  acceptDownloads: true,
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const report = [];
const pass = (check, detail) => {
  report.push({ check, detail });
  console.log("PASS", check, detail ?? "");
};
await page.route("**/*", (route) => {
  const url = route.request().url();
  if (/^https?:/.test(url) && !url.startsWith("http://127.0.0.1:5175"))
    return route.abort();
  return route.continue();
});
async function pose() {
  const d = page.waitForEvent("download");
  await page.getByRole("button", { name: "保存姿态", exact: true }).click();
  return JSON.parse(await fs.readFile(await (await d).path(), "utf8"));
}
async function target(yaw, pitch, roll, name) {
  await page.getByRole("button", { name: "重置视角 ⟲", exact: true }).click();
  await page.getByLabel("左右转头", { exact: true }).fill(String(yaw));
  await page.getByLabel("抬头 / 低头", { exact: true }).fill(String(pitch));
  await page.getByLabel("侧倾", { exact: true }).fill(String(roll));
  const expected = await pose();
  const d = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 PNG ↗", exact: true }).click();
  const path = `test-results/${name}.png`;
  await (await d).saveAs(path);
  await page.getByRole("button", { name: "重置视角 ⟲", exact: true }).click();
  await page.locator('input[type=file][accept^="image/"]').setInputFiles(path);
  await page
    .getByTestId("face-status")
    .filter({ hasText: "照片已载入" })
    .waitFor();
  await page.getByRole("button", { name: "自动匹配朝向", exact: true }).click();
  await page
    .getByTestId("face-status")
    .filter({ hasText: "姿态已匹配" })
    .waitFor({ timeout: 90000 });
  const actual = await pose();
  const degrees =
    (new Quaternion()
      .fromArray(expected.rotation)
      .angleTo(new Quaternion().fromArray(actual.rotation)) *
      180) /
    Math.PI;
  assert.ok(degrees < 15, `角度误差 ${degrees.toFixed(2)}°，超出 15°`);
  assert.equal(await page.locator(".photo-preview circle").count(), 478);
  pass(
    `实际 MediaPipe 检测与方向匹配 ${yaw}/${pitch}/${roll}`,
    `四元数总角差 ${degrees.toFixed(2)}°`,
  );
}
try {
  await page.goto("http://127.0.0.1:5175");
  await page
    .getByRole("status")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
  await target(24, -12, 18, "v2-target-left");
  await target(-28, 9, -20, "v2-target-right");
  await page.getByLabel("叠加对照", { exact: true }).check();
  await page
    .getByRole("button", { name: "画布采用照片比例", exact: true })
    .click();
  await page.getByLabel("照片叠加透明度", { exact: true }).fill("0.5");
  await page.screenshot({ path: "test-results/v2-match.png" });
  pass("照片关键点显示、半透明叠加与照片比例");
  await page.getByLabel("侧倾", { exact: true }).fill("7");
  assert.ok(Math.abs((await pose()).rotation[2]) > 0.01);
  pass("匹配后继续手动调整");
  await page.getByRole("button", { name: "重置视角 ⟲", exact: true }).click();
  await page
    .getByRole("button", { name: "已有正面基准", exact: false })
    .click();
  await page
    .getByTestId("face-status")
    .filter({ hasText: "已将当前模型视角" })
    .waitFor({ timeout: 90000 });
  pass("手动正面基准校准");
  const blank = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 500;
    c.height = 500;
    c.getContext("2d").fillRect(0, 0, 500, 500);
    return c.toDataURL().split(",")[1];
  });
  await page.locator('input[type=file][accept^="image/"]').setInputFiles({
    name: "no-face.png",
    mimeType: "image/png",
    buffer: Buffer.from(blank, "base64"),
  });
  await page
    .getByTestId("face-status")
    .filter({ hasText: "照片已载入" })
    .waitFor();
  const before = await pose();
  await page.getByRole("button", { name: "自动匹配朝向", exact: true }).click();
  await page
    .locator(".notice.error")
    .filter({ hasText: "未检测到人脸" })
    .waitFor({ timeout: 90000 });
  assert.deepEqual((await pose()).rotation, before.rotation);
  pass("无人脸照片明确报错并保留姿态");
  assert.deepEqual(errors, []);
  pass("拦截所有外网请求后仍完成本地推理，无未捕获异常");
  await fs.writeFile(
    "test-results/v2-report.json",
    JSON.stringify({ passed: true, checks: report }, null, 2),
  );
} catch (e) {
  await page.screenshot({ path: "test-results/v2-failure.png" });
  console.log(await page.locator(".notice").textContent());
  throw e;
} finally {
  await browser.close();
  await server.close();
}
