const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rinaExports", {
  open: () => ipcRenderer.invoke("exports:open"),
  write: (name, bytes) => ipcRenderer.invoke("exports:write", name, bytes),
  close: () => ipcRenderer.invoke("exports:close"),
});
