import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { unzipSync } from "fflate";
import { PNG } from "pngjs";
const root = path.resolve("dist-web"),
  prefix = "/3d-poser/";
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.endsWith("favicon.ico")) {
      res.writeHead(204);
      res.end();
      return;
    }
    if (!url.pathname.startsWith(prefix)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const file = path.resolve(
      root,
      decodeURIComponent(url.pathname.slice(prefix.length) || "index.html"),
    );
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw Error("not a file");
    const mime =
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".wasm": "application/wasm",
        ".glb": "model/gltf-binary",
        ".json": "application/json",
      }[path.extname(file)] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": mime, "Content-Length": stat.size });
    createReadStream(file)
      .on("error", () => res.destroy())
      .pipe(res);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(4178, "127.0.0.1", r));
const origin = "http://127.0.0.1:4178",
  url = origin + prefix;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({
  viewport: { width: 1500, height: 1000 },
  acceptDownloads: true,
});
const errors = [],
  requests = [],
  badResponses = [],
  checks = [];
const pass = (x) => {
  checks.push(x);
  console.log("PASS", x);
};
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => requests.push(r.url()));
page.on("response", (r) => {
  if (r.status() >= 400) badResponses.push(r.url());
});
await page.route("**/*", (route) => {
  const u = route.request().url();
  if (/^https?:/.test(u) && !u.startsWith(origin + "/")) return route.abort();
  return route.continue();
});
const button = (name) => page.getByRole("button", { name, exact: true });
async function pose() {
  const d = page.waitForEvent("download");
  await button("保存姿态").click();
  return JSON.parse(await fs.readFile(await (await d).path(), "utf8"));
}
const ready = () =>
  page
    .locator(".notice")
    .filter({ hasText: "模型已就绪" })
    .waitFor({ timeout: 90000 });
try {
  await fs.mkdir("test-results", { recursive: true });
  await page.goto(url);
  await ready();
  assert.match(await page.locator(".filename").innerText(), /Rina_V3_low\.glb/);
  assert.equal(await page.evaluate(() => !!window.rinaExports), false);
  assert.ok(
    requests.some((u) => u.endsWith(prefix + "models/Rina_V3_low.glb")),
  );
  assert.ok(!requests.some((u) => u.endsWith("/Rina_V3_high.glb")));
  pass("真实静态子路径部署默认低模，不预加载高清模型");
  await page.locator("#background").fill("#34495e");
  await button("85mm").click();
  await page.reload();
  await ready();
  assert.equal(await page.locator("#focal").inputValue(), "85");
  assert.equal(await page.locator("#background").inputValue(), "#34495e");
  pass("Web 参数记忆");
  await page.locator("#focal").fill("61");
  await page.locator("#focal").press("Tab");
  await page.getByLabel("截图宽度", { exact: true }).fill("480");
  await page.getByLabel("截图高度", { exact: true }).fill("640");
  await page.getByLabel("左右转头", { exact: true }).fill("18");
  await page.getByLabel("抬头 / 低头", { exact: true }).fill("-8");
  await page.getByLabel("侧倾", { exact: true }).fill("12");
  let download = page.waitForEvent("download");
  await button("导出 PNG ↗").click();
  const picture = await download;
  await picture.saveAs("test-results/web-reference.png");
  const png = PNG.sync.read(
    await fs.readFile("test-results/web-reference.png"),
  );
  assert.equal(png.width, 480);
  assert.equal(png.height, 640);
  await button("重置视角 ⟲").click();
  await page
    .locator('input[type=file][accept^="image/"]')
    .setInputFiles("test-results/web-reference.png");
  await page
    .getByTestId("face-status")
    .filter({ hasText: "照片已载入" })
    .waitFor();
  await button("自动匹配朝向").click();
  await page
    .getByTestId("face-status")
    .filter({ hasText: "姿态已匹配" })
    .waitFor({ timeout: 90000 });
  assert.equal(await page.locator(".photo-preview circle").count(), 478);
  assert.ok(
    requests.some(
      (u) => u.includes(prefix + "mediapipe/") && u.endsWith(".wasm"),
    ),
  );
  pass("静态 Web 下的截图、照片导入与实际 WASM 检测");
  await button("重置视角 ⟲").click();
  await button("面部标定 / 精细匹配").click();
  const modal = page.getByRole("dialog");
  await button("自动初标（需校正）").click();
  await modal
    .locator(".refinement-status")
    .filter({ hasText: "自动初标完成" })
    .waitFor({ timeout: 90000 });
  await button("保存模型标定").click();
  await modal
    .locator(".refinement-status")
    .filter({ hasText: "标定已保存" })
    .waitFor();
  assert.ok(
    await page.evaluate(() =>
      Object.keys(localStorage).some((k) => k.startsWith("rina-calibration.")),
    ),
  );
  await button("2 · 精细匹配").click();
  await button("生成精细候选").click();
  await modal
    .locator(".refinement-status")
    .filter({ hasText: "候选已生成" })
    .waitFor({ timeout: 90000 });
  await button("关闭").click();
  pass("低模标定、Web 存储及精细候选");
  await page.getByLabel("同时保存 JSON 参数", { exact: true }).check();
  await page.getByLabel("生成焦段联系表", { exact: true }).check();
  const before = await pose();
  download = page.waitForEvent("download");
  await button("批量导出").click();
  const archive = await download;
  assert.match(archive.suggestedFilename(), /\.zip$/);
  await archive.saveAs("test-results/web-batch.zip");
  const entries = unzipSync(await fs.readFile("test-results/web-batch.zip")),
    names = Object.keys(entries);
  assert.equal(names.filter((n) => n.endsWith(".json")).length, 3);
  assert.equal(names.filter((n) => n.endsWith(".png")).length, 4);
  const metadata = names
    .filter((n) => n.endsWith(".json"))
    .map((n) => JSON.parse(new TextDecoder().decode(entries[n])));
  assert.deepEqual(
    metadata.map((m) => m.camera.focal).sort((a, b) => a - b),
    [35, 50, 85],
  );
  assert.ok(
    metadata.every(
      (m) =>
        m.model === "Rina_V3_low.glb" &&
        m.frame.width === 480 &&
        m.frame.height === 640,
    ),
  );
  assert.deepEqual(await pose(), before);
  pass("Web 批量 ZIP 包含逐焦段 PNG、JSON 和联系表，原视角保持不变");
  await page.evaluate(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb, ...args) {
      toBlob.call(this, (b) => setTimeout(() => cb(b), 250), ...args);
    };
  });
  download = page.waitForEvent("download");
  await button("批量导出").click();
  await page.getByText("正在导出 2/3 · 50 mm", { exact: true }).waitFor();
  await button("取消").click();
  const partial = await download;
  assert.match(partial.suggestedFilename(), /_partial\.zip$/);
  const partialNames = Object.keys(
    unzipSync(await fs.readFile(await partial.path())),
  );
  assert.ok(
    partialNames.filter((n) => n.endsWith(".png")).length >= 1 &&
      partialNames.filter((n) => n.endsWith(".png")).length < 3,
  );
  assert.deepEqual(await pose(), before);
  pass("Web 取消导出保存已生成部分的有效 ZIP");
  await page.screenshot({ path: "test-results/web-preview.png" });
  await page
    .getByRole("button", { name: "Rina · 高清模型", exact: false })
    .click();
  await ready();
  assert.match(await page.locator(".filename").innerText(), /Rina_V3_high\.glb/);
  pass("高清模型可按需加载");
  assert.deepEqual(errors, []);
  assert.deepEqual(badResponses, []);
  await fs.writeFile(
    "test-results/web-report.json",
    JSON.stringify({ passed: true, checks }, null, 2),
  );
} catch (e) {
  console.log(await page.locator(".notice").innerText());
  console.log(await page.locator(".refinement-error").allTextContents());
  await page.screenshot({ path: "test-results/web-failure.png" });
  throw e;
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
