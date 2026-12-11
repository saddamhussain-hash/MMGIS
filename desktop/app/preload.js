// Bridge between the page (MMGIS + NexSat panel) and the main process. The page never sees the access key.
"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

// Only the app's own pages get the bridge: the local MMGIS, the local helper server and the chosen remote MMGIS.
// The main process decides, because it knows which servers those are.
const trusted = ipcRenderer.sendSync("app:trusted", location.origin) === true;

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
  account: {
    signup: (d) => ipcRenderer.invoke("account:signup", d),
    confirm: (email, code) => ipcRenderer.invoke("account:confirm", { email, code }),
    resend: (email) => ipcRenderer.invoke("account:resend", email),
    forgot: (email) => ipcRenderer.invoke("account:forgot", email),
    reset: (email, code, password) => ipcRenderer.invoke("account:reset", { email, code, password }),
    newPassword: (password) => ipcRenderer.invoke("account:newpw", password),
    terms: () => ipcRenderer.invoke("terms:status"),
    acceptTerms: () => ipcRenderer.invoke("terms:accept"),
    copyKey: () => ipcRenderer.invoke("key:copy"),
  },
  info: () => ipcRenderer.invoke("app:info"),
  openExternal: (u) => ipcRenderer.invoke("app:open-external", u),
  pendingFiles: () => ipcRenderer.invoke("app:pending-files"),
  notice: () => ipcRenderer.invoke("app:notice"),
  mmgis: {
    info: () => ipcRenderer.invoke("mmgis:info"),
    connect: (url) => ipcRenderer.invoke("mmgis:connect", url),
    open: (what) => ipcRenderer.invoke("mmgis:open", what),
  },
  on: (channel, fn) => {
    if (!["menu", "files:opened", "key:changed"].includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
  smoke: {
    config: () => ipcRenderer.invoke("smoke:config"),
    write: (name, text) => ipcRenderer.invoke("smoke:write", { name, text }),
    shot: (name) => ipcRenderer.invoke("smoke:shot", name),
    done: (code) => ipcRenderer.invoke("smoke:done", code),
    accountFacts: () => ipcRenderer.invoke("smoke:account-facts"),
  },
});
