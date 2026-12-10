import { chromium } from "playwright";
import { createServer } from "vite";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { PerspectiveCamera } from "three";
const server = await createServer({ server: { port: 5176, strictPort: true } });
await server.listen();
await fs.mkdir("test-results", { recursive: true });
const profile = await fs.mkdtemp(path.resolve("test-results/preferences-"));
let context;
let page;
const errors = [];
const checks = [];
async function open() {
  context = await chromium.launchPersistentContext(profile, {
    channel: "chrome",
    headless: true,
    viewport: { width: 1500, height: 980 },
    acceptDownloads: true,
  });
  page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:5176");
  await page
    .locator(".notice")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
}
async function pose() {
  const d = page.waitForEvent("download");
  await page.getByRole("button", { name: "保存姿态", exact: true }).click();
  return JSON.parse(await fs.readFile(await (await d).path(), "utf8"));
}
async function assertLens(mm) {
  assert.equal(Number(await page.locator("#focal").inputValue()), mm);
  const p = await pose();
  const box = await page.locator(".render-host").boundingBox();
  const camera = new PerspectiveCamera(p.camera.fov, box.width / box.height);
  assert.ok(Math.abs(camera.getFocalLength() - mm) < 0.05);
  return p;
}
try {
  await open();
  for (const mm of [24, 35, 50, 85, 135]) {
    await page
      .getByRole("group", { name: "经典焦段" })
      .getByRole("button", { name: `${mm}mm`, exact: true })
      .click();
    await assertLens(mm);
  }
  checks.push("五个焦段预设改变实际相机焦距");
  for (const [axis, field] of [
    ["X", "抬头 / 低头"],
    ["Y", "左右转头"],
    ["Z", "侧倾"],
  ]) {
    await page.getByLabel("左右转头", { exact: true }).fill("27");
    await page.getByLabel("抬头 / 低头", { exact: true }).fill("-12");
    await page.getByLabel("侧倾", { exact: true }).fill("19");
    await page
      .getByRole("button", { name: `${axis}轴归零`, exact: true })
      .click();
    assert.equal(
      Number(await page.getByLabel(field, { exact: true }).inputValue()),
      0,
    );
    for (const [other, value] of [
      ["左右转头", 27],
      ["抬头 / 低头", -12],
      ["侧倾", 19],
    ])
      if (other !== field)
        assert.equal(
          Number(await page.getByLabel(other, { exact: true }).inputValue()),
          value,
        );
  }
  await page.getByRole("button", { name: "归零", exact: true }).click();
  for (const field of ["左右转头", "抬头 / 低头", "侧倾"])
    assert.equal(
      Number(await page.getByLabel(field, { exact: true }).inputValue()),
      0,
    );
  checks.push("单轴归零不改其他轴，全部归零保留");
  await page
    .getByRole("group", { name: "经典焦段" })
    .getByRole("button", { name: "85mm", exact: true })
    .click();
  await page.locator("#background").fill("#456789");
  await page.locator("#exposure").fill("1.6");
  await page.getByLabel("截图宽度", { exact: true }).fill("1600");
  await page.getByLabel("截图高度", { exact: true }).fill("2000");
  await page.getByLabel("辅助网格", { exact: true }).uncheck();
  await page.getByLabel("透明背景 PNG", { exact: true }).check();
  await assertLens(85);
  await context.close();
  await open();
  await assertLens(85);
  assert.equal(await page.locator("#background").inputValue(), "#456789");
  assert.equal(await page.locator("#exposure").inputValue(), "1.6");
  assert.equal(
    await page.getByLabel("截图宽度", { exact: true }).inputValue(),
    "1600",
  );
  assert.equal(
    await page.getByLabel("截图高度", { exact: true }).inputValue(),
    "2000",
  );
  assert.equal(
    await page.getByLabel("辅助网格", { exact: true }).isChecked(),
    false,
  );
  assert.equal(
    await page.getByLabel("透明背景 PNG", { exact: true }).isChecked(),
    true,
  );
  checks.push("退出并重新启动浏览器进程后恢复场景、焦距和输出参数");
  await page
    .locator('input[type=file][accept^="image/"]')
    .setInputFiles("test-results/v2-target-left.png");
  await page
    .getByTestId("face-status")
    .filter({ hasText: "照片已载入" })
    .waitFor();
  for (const mm of [85, 35]) {
    await page
      .getByRole("group", { name: "经典焦段" })
      .getByRole("button", { name: `${mm}mm`, exact: true })
      .click();
    await page.getByRole("button", { name: "↷ +5°", exact: true }).click();
    const before = await assertLens(mm);
    await page
      .getByRole("button", { name: "自动匹配朝向", exact: true })
      .click();
    await page
      .getByTestId("face-status")
      .filter({ hasText: "姿态已匹配" })
      .waitFor({ timeout: 90000 });
    const after = await assertLens(mm);
    assert.equal(after.camera.fov, before.camera.fov);
    // Restoring the camera normalizes its up vector; allow floating-point noise.
    for (const key of ["position", "up", "target"])
      assert.ok(
        after.camera[key].every(
          (value, i) => Math.abs(value - before.camera[key][i]) < 1e-12,
        ),
        `Matching changed camera ${key}`,
      );
  }
  checks.push("首次校准和复用基准匹配均保留 85/35 mm 及全部相机参数");
  await page.screenshot({ path: "test-results/v021-settings.png" });
  await page.evaluate(() =>
    localStorage.setItem("rina-poser.preferences.v1", "{bad json"),
  );
  await page.reload();
  await page.locator(".notice").filter({ hasText: "模型已就绪" }).waitFor();
  await assertLens(61);
  checks.push("损坏偏好数据可回退默认值");
  assert.deepEqual(errors, []);
  await fs.writeFile(
    "test-results/v021-report.json",
    JSON.stringify({ passed: true, checks }, null, 2),
  );
  checks.forEach((c) => console.log("PASS", c));
} catch (e) {
  await page?.screenshot({ path: "test-results/v021-failure.png" });
  throw e;
} finally {
  await context?.close();
  await server.close();
}
