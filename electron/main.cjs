const {
  app,
  BrowserWindow,
  protocol,
  net,
  dialog,
  ipcMain,
  screen,
} = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { randomUUID } = require("node:crypto");
protocol.registerSchemesAsPrivileged([
  {
    scheme: "rina",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);
let mainWindow;
let exportDirectory;
function checkExportCaller(event) {
  if (
    event.sender !== mainWindow?.webContents ||
    event.senderFrame !== event.sender.mainFrame
  )
    throw Error("Invalid export caller");
}
function calibrationFile(fingerprint) {
  if (typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint))
    throw Error("Invalid model fingerprint");
  return path.join(
    app.getPath("userData"),
    "face-calibrations",
    fingerprint + ".json",
  );
}
ipcMain.handle("calibration:read", async (event, fingerprint) => {
  checkExportCaller(event);
  const file = calibrationFile(fingerprint);
  try {
    if ((await fs.stat(file)).size > 256000) throw Error("标定文件过大");
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
});
ipcMain.handle("calibration:write", async (event, fingerprint, value) => {
  checkExportCaller(event);
  const file = calibrationFile(fingerprint);
  if (
    !value ||
    value.version !== 1 ||
    value.fingerprint !== fingerprint ||
    value.coordinates !== "model-local-v1" ||
    value.detector !== "face-landmarker-478-v1" ||
    !Array.isArray(value.points) ||
    value.points.length !== 13
  )
    throw Error("标定数据无效");
  const json = JSON.stringify(value);
  if (
    typeof value.model !== "string" ||
    value.model.length > 255 ||
    new Set(value.points.map((p) => p?.id)).size !== 13 ||
    value.points.some(
      (p) =>
        !p ||
        typeof p.id !== "string" ||
        p.id.length > 64 ||
        !Number.isInteger(p.index) ||
        p.index < 0 ||
        p.index > 477 ||
        typeof p.enabled !== "boolean" ||
        !Number.isFinite(p.weight) ||
        p.weight < 0.05 ||
        p.weight > 5 ||
        (p.position !== undefined &&
          (!Array.isArray(p.position) ||
            p.position.length !== 3 ||
            !p.position.every(
              (n) =>
                typeof n === "number" &&
                Number.isFinite(n) &&
                Math.abs(n) < 1e6,
            ))),
    )
  )
    throw Error("标定点数据无效");
  if (Buffer.byteLength(json) > 256000) throw Error("标定数据过大");
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, json, { flag: "wx" });
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
});
ipcMain.handle("exports:open", async (event) => {
  checkExportCaller(event);
  exportDirectory = undefined;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled) return false;
  exportDirectory = result.filePaths[0];
  return true;
});
ipcMain.handle("exports:write", async (event, name, bytes) => {
  checkExportCaller(event);
  if (
    !exportDirectory ||
    typeof name !== "string" ||
    !/^Rina_[a-zA-Z0-9_-]{1,115}\.(png|json)$/.test(name) ||
    !(bytes instanceof ArrayBuffer) ||
    bytes.byteLength > 140_000_000
  )
    throw Error("无效的导出文件");
  const destination = path.join(exportDirectory, name);
  let file;
  try {
    file = await fs.open(destination, "wx");
    await file.writeFile(Buffer.from(bytes));
    await file.close();
  } catch (error) {
    if (file) {
      await file.close().catch(() => {});
      await fs.unlink(destination).catch(() => {});
    }
    if (error.code === "EEXIST") throw Error("目标文件已存在：" + name);
    throw error;
  }
});
ipcMain.handle("exports:close", (event) => {
  checkExportCaller(event);
  exportDirectory = undefined;
});
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showMainWindow);
  app.whenReady().then(() => {
    protocol.handle("rina", (request) => {
      const url = new URL(request.url);
      const root =
        url.hostname === "models"
          ? path.join(__dirname, "../model")
          : path.join(__dirname, "../dist");
      const target = path.resolve(root, "." + decodeURIComponent(url.pathname));
      if (!target.startsWith(root + path.sep))
        return new Response("Forbidden", { status: 403 });
      return net.fetch(pathToFileURL(target).toString());
    });
    function open() {
      const available = screen.getPrimaryDisplay().workAreaSize;
      const win = new BrowserWindow({
        show: false,
        width: Math.min(1500, available.width),
        height: Math.min(980, available.height),
        minWidth: Math.min(800, available.width),
        minHeight: Math.min(480, available.height),
        backgroundColor: "#14171c",
        autoHideMenuBar: true,
        webPreferences: {
          preload: path.join(__dirname, "preload.cjs"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      mainWindow = win;
      win.once("ready-to-show", showMainWindow);
      win.on("closed", () => {
        exportDirectory = undefined;
        mainWindow = undefined;
      });
      win.webContents.on("did-fail-load", (_event, code, description) => {
        console.error(`Window load failed (${code}): ${description}`);
        showMainWindow();
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      if (process.env.RINA_DEV_URL) win.loadURL(process.env.RINA_DEV_URL);
      else win.loadURL("rina://app/index.html");
    }
    open();
    app.on("activate", () => {
      if (!BrowserWindow.getAllWindows().length) open();
    });
  });
}
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
