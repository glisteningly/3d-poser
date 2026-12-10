import { chromium, _electron } from "playwright";
import { createServer } from "vite";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
const server = await createServer({ server: { port: 5178, strictPort: true } });
await server.listen();
await fs.mkdir("test-results", { recursive: true });
let browser, desktop, page;
const checks = [],
  errors = [];
const pass = (x) => {
  checks.push(x);
  console.log("PASS", x);
};
const button = (name) => page.getByRole("button", { name, exact: true });
const modal = () => page.getByRole("dialog");
async function pose() {
  const d = page.waitForEvent("download");
  await button("保存姿态").click();
  return JSON.parse(await fs.readFile(await (await d).path(), "utf8"));
}
async function exported(name) {
  const d = page.waitForEvent("download");
  await button(name).click();
  return JSON.parse(await fs.readFile(await (await d).path(), "utf8"));
}
async function ready() {
  await page
    .locator(".notice")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
}
async function open() {
  await button("面部标定 / 精细匹配").click();
  await modal().waitFor();
  await modal()
    .locator(".refinement-status")
    .filter({ hasText: /先将模型|已载入/ })
    .waitFor({ timeout: 30000 });
}
async function generated() {
  await modal()
    .locator(".refinement-status")
    .filter({ hasText: "候选已生成" })
    .waitFor({ timeout: 90000 });
}
async function fixture(yaw, pitch, roll, name) {
  await page.getByLabel("左右转头", { exact: true }).fill(String(yaw));
  await page.getByLabel("抬头 / 低头", { exact: true }).fill(String(pitch));
  await page.getByLabel("侧倾", { exact: true }).fill(String(roll));
  const d = page.waitForEvent("download");
  await button("导出 PNG ↗").click();
  await (await d).saveAs("test-results/" + name);
  await button("重置视角 ⟲").click();
}
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  page = await browser.newPage({
    viewport: { width: 1500, height: 1080 },
    acceptDownloads: true,
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:5178");
  await ready();
  await page
    .getByRole("button", { name: "Rina · 高清模型", exact: false })
    .click();
  await ready();
  await fixture(24, -12, 18, "refinement-target-left.png");
  await fixture(-28, 9, -20, "refinement-target-right.png");
  await page
    .locator('input[type=file][accept^="image/"]')
    .setInputFiles("test-results/refinement-target-left.png");
  await page
    .getByTestId("face-status")
    .filter({ hasText: "照片已载入" })
    .waitFor();
  const initial = await pose();
  await open();
  await button("自动初标（需校正）").click();
  await modal()
    .locator(".refinement-status")
    .filter({ hasText: "自动初标完成" })
    .waitFor({ timeout: 90000 });
  assert.equal(await modal().locator(".refinement-image circle").count(), 13);
  pass("模型内容指纹、13 点自动初标与编号显示");
  const doc = await exported("导出标定 JSON");
  assert.match(doc.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(doc.coordinates, "model-local-v1");
  await modal().locator(".calibration-list button").nth(5).click();
  const circle = modal().locator(".refinement-image circle").nth(5);
  const x = Number(await circle.getAttribute("cx")) / 1000,
    y = Number(await circle.getAttribute("cy")) / 1000;
  const box = await modal().locator(".refinement-image").boundingBox();
  await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
  assert.equal(await modal().locator(".refinement-image circle").count(), 13);
  await button("撤销点选").click();
  pass("模型表面手工重选与撤销");
  await button("保存模型标定").click();
  await modal()
    .locator(".refinement-status")
    .filter({ hasText: "标定已保存" })
    .waitFor();
  await modal()
    .locator("input[type=file]")
    .setInputFiles({
      name: "wrong.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({ ...doc, fingerprint: "0".repeat(64) }),
      ),
    });
  await modal()
    .getByRole("alert")
    .filter({ hasText: "不属于当前模型" })
    .waitFor();
  pass("错误模型指纹的标定导入被拒绝");
  await button("2 · 精细匹配").click();
  await button("生成精细候选").click();
  await generated();
  assert.equal(
    await modal().locator(".refinement-candidates article").count(),
    1,
  );
  const candidate = await exported("导出候选参数");
  assert.equal(candidate.result.frame.focal, 61);
  assert.ok(candidate.result.rms < candidate.result.beforeRms);
  assert.equal(candidate.result.calibrationId, doc.fingerprint);
  await page.screenshot({ path: "test-results/refinement-fixed.png" });
  await button("关闭").click();
  assert.deepEqual(await pose(), initial);
  pass("锁定焦距拟合实际模型渲染参考图、候选导出，关闭不改变现场");
  await open();
  await button("生成精细候选").click();
  await generated();
  const applied = await exported("导出候选参数");
  await button("应用精细候选").click();
  await modal().waitFor({ state: "hidden" });
  const after = await pose();
  assert.deepEqual(after.rotation, applied.result.pose.rotation);
  assert.deepEqual(after.camera, applied.result.pose.camera);
  await button("保存 A").click();
  await button("撤销上次调整").click();
  assert.deepEqual(await pose(), initial);
  await button("恢复 A").click();
  await page.getByLabel("同时保存 JSON 参数", { exact: true }).check();
  const sidecar = page.waitForEvent("download", (file) =>
    file.suggestedFilename().endsWith(".json"),
  );
  await button("导出 PNG ↗").click();
  const metadata = JSON.parse(
    await fs.readFile(await (await sidecar).path(), "utf8"),
  );
  assert.equal(metadata.sourceRefinement.modelFingerprint, doc.fingerprint);
  assert.equal(metadata.sourceRefinement.pointCount, 13);
  await page.getByLabel("同时保存 JSON 参数", { exact: true }).uncheck();
  await button("撤销上次调整").click();
  assert.deepEqual(await pose(), initial);
  pass("确认应用、A/B、撤销与导出来源记录保持一致");
  await open();
  await modal().locator("select").nth(1).selectOption("candidates");
  await button("生成精细候选").click();
  await generated();
  assert.equal(
    await modal().locator(".refinement-candidates article").count(),
    3,
  );
  await page.screenshot({ path: "test-results/refinement-focals.png" });
  await button("放大 50 mm 候选").click();
  assert.equal(
    await modal().locator(".refinement-candidates article").count(),
    1,
  );
  await button("返回全部候选").click();
  assert.equal(
    await modal().locator(".refinement-candidates article").count(),
    3,
  );
  await button("关闭").click();
  assert.deepEqual(await pose(), initial);
  pass("35 / 50 / 85 mm 多焦段候选保留原相机");
  await open();
  const targetInputs = modal().locator(".target-list input[type=checkbox]");
  for (let i = 7; i < 13; i++) await targetInputs.nth(i).uncheck();
  await button("生成精细候选").click();
  await modal()
    .getByRole("alert")
    .filter({ hasText: "有效对应点不足" })
    .waitFor();
  for (let i = 7; i < 13; i++) await targetInputs.nth(i).check();
  await page.evaluate(() => {
    [...document.querySelectorAll("dialog button")]
      .find((b) => b.textContent.trim() === "生成精细候选")
      .click();
    setTimeout(
      () => document.querySelector(".refinement-header button").click(),
      0,
    );
  });
  await modal().waitFor({ state: "hidden", timeout: 30000 });
  assert.deepEqual(await pose(), initial);
  pass("有效点不足与取消计算均保留实时姿态");
  await page
    .locator('input[type=file][accept^="image/"]')
    .setInputFiles(
      process.env.RINA_TEST_PHOTO ?? "test-results/refinement-target-right.png",
    );
  await page
    .getByTestId("face-status")
    .filter({ hasText: "照片已载入" })
    .waitFor();
  await open();
  assert.equal(await modal().locator(".target-list input").count(), 0);
  if (process.env.RINA_TEST_PHOTO) {
    await button("采用照片画幅").click();
    await modal().locator("select").nth(1).selectOption("fixed");
    await button("生成精细候选").click();
    await generated();
    await page.screenshot({ path: "test-results/refinement-real-photo.png" });
    pass("本地写真精细候选流程通过（无真实角度标注）");
  }
  await button("识别 / 重置照片点").click();
  await modal()
    .locator(".refinement-status")
    .filter({ hasText: "照片点已识别" })
    .waitFor();
  await modal().locator(".target-list button").nth(5).click();
  const photoBox = await modal().locator(".target-image").boundingBox();
  await page.mouse.click(
    photoBox.x + photoBox.width * 0.51,
    photoBox.y + photoBox.height * 0.36,
  );
  await modal()
    .locator(".refinement-status")
    .filter({ hasText: "照片点已修正" })
    .waitFor();
  await button("关闭").click();
  pass("更换照片清除旧对应点，并支持手工修正照片点");
  await page
    .locator('input[type=file][accept=".glb"]')
    .setInputFiles("model/Rina_V3_low.glb");
  await ready();
  await open();
  assert.ok((await modal().innerText()).includes("尚未完成标定"));
  assert.equal(await modal().locator(".refinement-image circle").count(), 0);
  await button("关闭").click();
  pass("切换低模不复用高模标定");
  await page
    .getByRole("button", { name: "Rina · 高清模型", exact: false })
    .click();
  await ready();
  await open();
  await button("1 · 模型标定").click();
  assert.equal(await modal().locator(".refinement-image circle").count(), 13);
  await button("关闭").click();
  pass("高模标定可重新载入");
  await fs.writeFile(
    "test-results/refinement-calibration.json",
    JSON.stringify(doc, null, 2),
  );
  const profile = await fs.mkdtemp(
    path.resolve("test-results/refinement-electron-"),
  );
  async function launch() {
    desktop = await _electron.launch({
      args: [".", "--user-data-dir=" + profile],
    });
    page = await desktop.firstWindow();
    page.on("pageerror", (e) => errors.push(e.message));
    await ready();
    await page
      .getByRole("button", { name: "Rina · 高清模型", exact: false })
      .click();
    await ready();
  }
  await launch();
  await open();
  await modal()
    .locator("input[type=file]")
    .setInputFiles("test-results/refinement-calibration.json");
  await modal()
    .locator(".refinement-status")
    .filter({ hasText: "已导入标定" })
    .waitFor();
  await button("保存模型标定").click();
  await modal()
    .locator(".refinement-status")
    .filter({ hasText: "标定已保存" })
    .waitFor();
  await button("关闭").click();
  await desktop.close();
  await launch();
  await open();
  await button("1 · 模型标定").click();
  assert.equal(await modal().locator(".refinement-image circle").count(), 13);
  const files = await fs.readdir(path.join(profile, "face-calibrations"));
  assert.deepEqual(files, [doc.fingerprint + ".json"]);
  const rejected = await page.evaluate(async () => {
    try {
      await window.rinaCalibration.read("../escape");
      return false;
    } catch {
      return true;
    }
  });
  assert.ok(rejected);
  pass("Electron 用户数据目录持久化、重启恢复及受限 IPC");
  assert.deepEqual(errors, []);
  await fs.writeFile(
    "test-results/refinement-report.json",
    JSON.stringify(
      {
        passed: true,
        checks,
        fixedCandidate: {
          beforeRms: candidate.result.beforeRms,
          rms: candidate.result.rms,
          normalizedRms: candidate.result.normalizedRms,
        },
      },
      null,
      2,
    ),
  );
} catch (e) {
  if (page) {
    console.log(
      await page
        .locator(".refinement-status")
        .textContent()
        .catch(() => ""),
    );
    console.log(await page.locator(".refinement-error").allTextContents());
    await page
      .screenshot({ path: "test-results/refinement-failure.png" })
      .catch(() => {});
  }
  throw e;
} finally {
  await desktop?.close();
  await browser?.close();
  await server.close();
}
