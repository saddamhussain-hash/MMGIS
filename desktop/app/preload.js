// Bridge between the page (MMGIS + NexSat panel) and the main process. The page never sees the access key.
"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

// Only the app's own pages get the bridge: the local server and the hosted MMGIS.
const HOSTED_ORIGIN = "https://mmgis.rurtech.ai";
const trusted = /^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) || location.origin === HOSTED_ORIGIN;

if (trusted) contextBridge.exposeInMainWorld("nexsatDesktop", {
  openDialog: () => ipcRenderer.invoke("file:open-dialog"),
  registerDropped: (file) => ipcRenderer.invoke("file:register", webUtils.getPathForFile(file)),
  sample: (name) => ipcRenderer.invoke("file:sample", name),
  save: (name, data, open) => ipcRenderer.invoke("file:save", { name, data, open }),
  openPdf: (token, name) => ipcRenderer.invoke("pdf:open", { token, name }),
  keyStatus: () => ipcRenderer.invoke("key:status"),
  setKey: (k) => ipcRenderer.invoke("key:set", k),
  clearKey: () => ipcRenderer.invoke("key:clear"),
  login: (email, password) => ipcRenderer.invoke("account:login", { email, password }),
  info: () => ipcRenderer.invoke("app:info"),
  openExternal: (u) => ipcRenderer.invoke("app:open-external", u),
  pendingFiles: () => ipcRenderer.invoke("app:pending-files"),
  notice: () => ipcRenderer.invoke("app:notice"),
  on: (channel, fn) => {
    if (!["menu", "files:opened", "key:changed"].includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
  smoke: {
    config: () => ipcRenderer.invoke("smoke:config"),
    write: (name, text) => ipcRenderer.invoke("smoke:write", { name, text }),
    shot: (name) => ipcRenderer.invoke("smoke:shot", name),
    done: (code) => ipcRenderer.invoke("smoke:done", code),
  },
});
