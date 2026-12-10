import { _electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
await fs.mkdir("test-results", { recursive: true });
const profile = await fs.mkdtemp(path.resolve("test-results/desktop-models-"));
const app = await _electron.launch({
  args: [".", "--user-data-dir=" + profile],
});
const report = [];
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page
    .getByRole("status")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
  assert.match(
    await page.locator(".filename").textContent(),
    /Rina_V2_low\.glb/,
  );
  report.push("Electron 生产构建通过 rina 协议默认加载低模");
  await page
    .locator('input[type=file][accept^="image/"]')
    .setInputFiles("test-results/v2-target-left.png");
  await page
    .getByTestId("face-status")
    .filter({ hasText: "照片已载入" })
    .waitFor();
  await page.getByRole("button", { name: "自动匹配朝向", exact: true }).click();
  await page
    .getByTestId("face-status")
    .filter({ hasText: "姿态已匹配" })
    .waitFor({ timeout: 90000 });
  assert.equal(await page.locator(".photo-preview circle").count(), 478);
  report.push("Electron 本地 WASM 推理、自动模型校准与姿态匹配");
  await app.evaluate(({ session }, dest) => {
    globalThis.__rinaDownload = new Promise((resolve) => {
      session.defaultSession.once("will-download", (_event, item) => {
        item.setSavePath(dest);
        item.once("done", (_e, state) =>
          resolve({ state, path: item.getSavePath() }),
        );
      });
    });
  }, path.resolve("test-results/desktop-export.png"));
  await page.getByRole("button", { name: "导出 PNG ↗", exact: true }).click();
  const downloaded = await app.evaluate(() =>
    Promise.race([
      globalThis.__rinaDownload,
      new Promise((resolve) =>
        setTimeout(() => resolve({ state: "timeout" }), 15000),
      ),
    ]),
  );
  assert.equal(downloaded.state, "completed");
  assert.ok((await fs.stat("test-results/desktop-export.png")).size > 10000);
  report.push("Electron PNG 原生保存流程与文件校验");
  const photo = process.env.RINA_TEST_PHOTO;
  if (photo) {
    await page
      .locator('input[type=file][accept^="image/"]')
      .setInputFiles(photo);
    await page
      .getByTestId("face-status")
      .filter({ hasText: "照片已载入" })
      .waitFor();
    await page
      .getByRole("button", { name: "自动匹配朝向", exact: true })
      .click();
    await page
      .getByTestId("face-status")
      .filter({ hasText: "姿态已匹配" })
      .waitFor({ timeout: 90000 });
    report.push("本地写真照片检测与匹配（无真实角度标注，仅验证流程）");
  }
  await page.locator(".left-panel").evaluate((el) => el.scrollTo(0, 0));
  await page.screenshot({ path: "test-results/desktop-final.png" });
  await page
    .locator('input[type=file][accept=".glb"]')
    .setInputFiles("model/Rina_V2_low.glb");
  await page
    .locator(".notice")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
  assert.match(
    await page.locator(".filename").textContent(),
    /Rina_V2_low\.glb/,
  );
  report.push("Electron 通过文件选择器手动导入低模");
  assert.deepEqual(errors, []);
  await fs.writeFile(
    "test-results/desktop-report.json",
    JSON.stringify({ passed: true, checks: report }, null, 2),
  );
  report.forEach((x) => console.log("PASS", x));
} finally {
  await app.close();
}
