const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("rinaCalibration", {
  read: (fingerprint) => ipcRenderer.invoke("calibration:read", fingerprint),
  write: (fingerprint, value) =>
    ipcRenderer.invoke("calibration:write", fingerprint, value),
});

contextBridge.exposeInMainWorld("rinaExports", {
  open: () => ipcRenderer.invoke("exports:open"),
  write: (name, bytes) => ipcRenderer.invoke("exports:write", name, bytes),
  close: () => ipcRenderer.invoke("exports:close"),
});
