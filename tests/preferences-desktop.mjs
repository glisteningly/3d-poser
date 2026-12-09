import { _electron } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
const profile = await fs.mkdtemp(
  path.resolve("test-results/electron-preferences-"),
);
let app;
async function open() {
  app = await _electron.launch({ args: [".", "--user-data-dir=" + profile] });
  const page = await app.firstWindow();
  await page
    .locator(".notice")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
  return page;
}
try {
  let page = await open();
  await page.getByRole("button", { name: "85mm", exact: true }).click();
  await page.locator("#background").fill("#456789");
  await page.locator("#exposure").fill("1.6");
  await app.close();
  page = await open();
  assert.equal(await page.locator("#focal").inputValue(), "85");
  assert.equal(await page.locator("#background").inputValue(), "#456789");
  assert.equal(await page.locator("#exposure").inputValue(), "1.6");
  await page.screenshot({ path: "test-results/v021-desktop.png" });
  console.log("PASS Electron 生产构建关闭重开后恢复焦距、背景和曝光");
  await fs.writeFile(
    "test-results/v021-desktop-report.json",
    JSON.stringify(
      { passed: true, check: "Electron restart preserves local settings" },
      null,
      2,
    ),
  );
} finally {
  await app?.close();
}
