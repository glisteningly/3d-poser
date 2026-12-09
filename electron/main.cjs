const { app, BrowserWindow, protocol, net } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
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
      const win = new BrowserWindow({
        show: false,
        width: 1500,
        height: 980,
        minWidth: 1080,
        minHeight: 740,
        backgroundColor: "#14171c",
        autoHideMenuBar: true,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      mainWindow = win;
      win.once("ready-to-show", showMainWindow);
      win.on("closed", () => {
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
