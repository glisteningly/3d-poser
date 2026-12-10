import { chromium, _electron } from "playwright";
import { createServer } from "vite";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
const server = await createServer({ server: { port: 5179, strictPort: true } });
await server.listen();
await fs.mkdir("test-results", { recursive: true });
let browser, app, page;
const errors = [],
  checks = [],
  layouts = [];
const pass = (name) => {
  checks.push(name);
  console.log("PASS", name);
};
const ready = () =>
  page
    .locator(".notice")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
const status = (text) =>
  page.getByTestId("face-status").filter({ hasText: text }).waitFor();
async function drop(files, selector = ".photo-dropzone") {
  const transfer = await page.evaluateHandle((files) => {
    const data = new DataTransfer();
    for (const file of files)
      data.items.add(
        new File(
          [Uint8Array.from(atob(file.bytes), (c) => c.charCodeAt(0))],
          file.name,
          { type: file.type },
        ),
      );
    return data;
  }, files);
  try {
    await page
      .locator(selector)
      .dispatchEvent("drop", { dataTransfer: transfer });
  } finally {
    await transfer.dispose();
  }
}
async function metrics(size) {
  await page.setViewportSize(size);
  await page.waitForTimeout(100);
  const result = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    bodyWidth: document.documentElement.scrollWidth,
    bodyHeight: document.documentElement.scrollHeight,
    mainBottom: document.querySelector("main").getBoundingClientRect().bottom,
    viewport: document
      .querySelector(".viewport-area")
      .getBoundingClientRect()
      .toJSON(),
    panels: [...document.querySelectorAll(".panel")].map((e) => ({
      width: e.clientWidth,
      scrollWidth: e.scrollWidth,
      height: e.clientHeight,
      scrollHeight: e.scrollHeight,
      overflow: e.scrollHeight - e.clientHeight,
    })),
    overflows: [
      ...document.querySelectorAll(
        ".field-label,.section-heading,.angle-actions,.focal-presets",
      ),
    ]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.className),
  }));
  assert.equal(result.bodyWidth, size.width);
  assert.equal(result.bodyHeight, size.height);
  assert.ok(Math.abs(result.mainBottom - size.height) < 1);
  assert.ok(result.viewport.height > size.height - 180, JSON.stringify(result));
  assert.ok(result.panels.every((p) => p.scrollWidth <= p.width));
  assert.deepEqual(result.overflows, []);
  layouts.push(result);
  return result;
}
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  page = await browser.newPage({
    viewport: { width: 1366, height: 768 },
    acceptDownloads: true,
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:5179/");
  await ready();
  for (const size of [
    { width: 1366, height: 768 },
    { width: 1280, height: 720 },
    { width: 1024, height: 640 },
    { width: 900, height: 600 },
    { width: 800, height: 480 },
    { width: 1920, height: 1080 },
  ]) {
    const result = await metrics(size);
    if (size.width === 1366) {
      assert.equal(result.panels[0].overflow, 0);
      assert.ok(result.panels[1].overflow < 550);
    }
  }
  pass(
    "100% 缩放下的笔记本、小窗口（最低 800×480）及桌面布局，无页面溢出",
  );
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByLabel("截图宽度", { exact: true }).fill("480");
  await page.getByLabel("截图高度", { exact: true }).fill("640");
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 PNG ↗", exact: true }).click();
  const png = await fs.readFile(await (await downloaded).path());
  const picture = {
    name: "drag-reference.png",
    type: "image/png",
    bytes: png.toString("base64"),
  };
  const zone = page.locator(".photo-dropzone");
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["image"], "preview.png", { type: "image/png" }));
    return data;
  });
  await zone.dispatchEvent("dragenter", { dataTransfer: transfer });
  assert.match(await zone.getAttribute("class"), /drag-over/);
  await zone
    .locator("small")
    .dispatchEvent("dragenter", { dataTransfer: transfer });
  await zone
    .locator("small")
    .dispatchEvent("dragleave", { dataTransfer: transfer });
  assert.match(await zone.getAttribute("class"), /drag-over/);
  await zone.dispatchEvent("dragleave", { dataTransfer: transfer });
  assert.doesNotMatch(await zone.getAttribute("class"), /drag-over/);
  await transfer.dispose();
  await drop([picture]);
  await status("照片已载入");
  assert.equal(await page.locator(".photo-filename").innerText(), picture.name);
  assert.doesNotMatch(await zone.getAttribute("class"), /drag-over/);
  pass("文件拖入高亮、经过子元素不闪烁、离开复原，PNG 松手导入");
  const before = await page.locator(".photo-preview img").getAttribute("src");
  for (const [files, error] of [
    [
      [{ name: "model.glb", type: "model/gltf-binary", bytes: "dGVzdA==" }],
      "请使用 PNG",
    ],
    [
      [{ name: "broken.png", type: "image/png", bytes: "dGVzdA==" }],
      "无法解码图片",
    ],
    [[picture, picture], "请每次拖入一张"],
  ]) {
    await drop(files);
    await page.locator(".notice.error").filter({ hasText: error }).waitFor();
    assert.equal(
      await page.locator(".photo-preview img").getAttribute("src"),
      before,
    );
    assert.equal(
      await page.locator(".photo-filename").innerText(),
      picture.name,
    );
  }
  pass("非图片、损坏图片和多文件拖入明确提示，并保留原照片");
  const variants = await page.evaluate(async () => {
    const image = document.querySelector(".photo-preview img"),
      canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return ["image/jpeg", "image/webp"].map((type) => ({
      name: type === "image/jpeg" ? "reference.jpg" : "reference.webp",
      type,
      bytes: canvas.toDataURL(type).split(",")[1],
    }));
  });
  for (const file of variants) {
    await drop([file], ".photo-dropzone .photo-preview");
    await status("照片已载入");
    assert.equal(await page.locator(".photo-filename").innerText(), file.name);
  }
  await drop([{ ...picture, name: "unknown-type.PNG", type: "" }]);
  await status("照片已载入");
  pass("JPG / WebP 拖入预览替换、无 MIME 的 PNG 扩展名兼容");
  await page.getByRole("button", { name: "自动匹配朝向", exact: true }).click();
  await status("姿态已匹配");
  assert.equal(await page.locator(".photo-preview circle").count(), 478);
  const preview = await page.locator(".photo-preview").boundingBox();
  const image = await page.locator(".photo-preview img").boundingBox();
  assert.ok(preview.height <= 130);
  assert.ok(Math.abs(image.width / image.height - 0.75) < 0.001);
  assert.ok(Math.abs(preview.height - image.height - 2) < 0.1);
  const result = await metrics({ width: 1366, height: 768 });
  assert.ok(result.panels[0].overflow < 300);
  await page.locator(".left-panel").evaluate((e) => e.scrollTo(0, 0));
  await page.locator(".right-panel").evaluate((e) => e.scrollTo(0, 0));
  await page.screenshot({ path: "test-results/laptop-compact.png" });
  pass("拖入照片继续真实 MediaPipe 匹配，紧凑预览不扭曲关键点");
  await page
    .locator('input[type=file][accept^="image/"]')
    .setInputFiles({
      name: "click-reference.png",
      mimeType: "image/png",
      buffer: png,
    });
  await status("照片已载入");
  assert.equal(
    await page.locator(".photo-filename").innerText(),
    "click-reference.png",
  );
  pass("点击文件选择仍能替换参考照片");
  const profile = await fs.mkdtemp(path.resolve("test-results/ui-electron-"));
  app = await _electron.launch({ args: [".", "--user-data-dir=" + profile] });
  page = await app.firstWindow();
  page.on("pageerror", (e) => errors.push(e.message));
  await ready();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1024, 680),
  );
  assert.match(await page.locator(".filename").innerText(), /Rina_V3_low\.glb/);
  await drop([picture]);
  await status("照片已载入");
  await page.getByRole("button", { name: "自动匹配朝向", exact: true }).click();
  await status("姿态已匹配");
  assert.equal(await page.locator(".photo-preview circle").count(), 478);
  await page.screenshot({ path: "test-results/laptop-electron.png" });
  pass("Electron 小窗口默认 V3 低模，拖入照片及本地面部检测");
  assert.deepEqual(errors, []);
  await fs.writeFile(
    "test-results/ui-report.json",
    JSON.stringify({ passed: true, checks, layouts }, null, 2),
  );
} catch (e) {
  if (page) {
    console.log(
      await page
        .locator(".notice")
        .innerText()
        .catch(() => ""),
    );
    await page
      .screenshot({ path: "test-results/ui-failure.png" })
      .catch(() => {});
  }
  throw e;
} finally {
  await app?.close();
  await browser?.close();
  await server.close();
}
