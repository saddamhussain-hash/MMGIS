// NexSat Desktop - Electron main process.
// Map framework: NASA-AMMOS MMGIS (Apache 2.0), served locally without a database. See docs/ARCHITECTURE.md.
"use strict";

const { app, BrowserWindow, ipcMain, dialog, Menu, shell, safeStorage } = require("electron");
const fs = require("fs");
const path = require("path");
const https = require("https");
const log = require("./log");
const { createServer, NEXSAT_BASE } = require("./server");

const APP_DIR = __dirname;
const OPENABLE = ["tif", "tiff", "geojson", "json", "csv", "gpx", "kml", "rtz", "pdf"];

let mainWin = null;
let server = null;
let port = 0;
let accessKey = "";
let account = null;
const pendingFiles = [];

const smokeArg = process.argv.find((a) => a.startsWith("--smoke-test"));
const SMOKE_DIR = smokeArg ? (smokeArg.split("=")[1] || path.join(app.getPath("temp"), "nexsat-smoke")) : null;

// ------------------------------------------------------------------------------------------------ access key storage
function keyFile() { return path.join(app.getPath("userData"), "access-key.bin"); }

function loadKey() {
  try {
    if (!fs.existsSync(keyFile()) || !safeStorage.isEncryptionAvailable()) return "";
    return safeStorage.decryptString(fs.readFileSync(keyFile()));
  } catch (e) {
    log.warn("stored key could not be read", e.message);
    return "";
  }
}

function saveKey(k) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows encryption (DPAPI) is not available; the key is kept for this session only.");
  fs.writeFileSync(keyFile(), safeStorage.encryptString(k));
}

function getJson(url) {
  return new Promise((resolve) => {
    const req = https.get(url, { headers: { "User-Agent": "NexSat-Desktop/0.1" }, timeout: 20000 }, (r) => {
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => {
        let body = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not json */ }
        resolve({ status: r.statusCode, body });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => resolve({ status: 0, error: e.code || e.message }));
  });
}

async function checkKey(k) {
  const u = new URL("api/account", NEXSAT_BASE);
  u.searchParams.set("key", k);
  const r = await getJson(u.toString());
  if (r.status === 200 && r.body) return { ok: true, account: r.body };
  if (r.status === 404) return { ok: false, reason: "That access key is not recognised by NexSat." };
  return { ok: false, unavailable: true, reason: "NexSat is unavailable right now" + (r.error ? ` (${r.error})` : r.status ? ` (HTTP ${r.status})` : "") + "." };
}

function keyStatus() {
  if (!accessKey) return { signedIn: false };
  const a = account || {};
  return { signedIn: true, masked: log.mask(accessKey), plan: a.plan_name || a.plan || null, verified: !!account };
}

// ------------------------------------------------------------------------------------------------ window
function createWindow() {
  mainWin = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    title: "NexSat Desktop",
    backgroundColor: "#0b1220",
    icon: path.join(APP_DIR, "ext", "img", "icon.png"),
    webPreferences: { preload: path.join(APP_DIR, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  const base = `http://127.0.0.1:${port}/`;
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url) && !url.startsWith(base)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWin.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(base)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); }
  });
  mainWin.webContents.on("console-message", (e) => {
    if (SMOKE_DIR && (e.level === "error" || e.level === "warning")) log.warn("renderer", e.level, String(e.message).slice(0, 400));
  });
  mainWin.loadURL(base);
  buildMenu();
}

function send(ch, payload) { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(ch, payload); }

function describe(file) {
  const st = fs.statSync(file);
  const ext = path.extname(file).slice(1).toLowerCase();
  const token = server.registerFile(file);
  return { name: path.basename(file), ext, size: st.size, token, url: `/local/${token}/${encodeURIComponent(path.basename(file))}` };
}

function openFiles(paths) {
  const out = [];
  for (const p of paths) {
    try { if (fs.statSync(p).isFile()) out.push(describe(p)); } catch { /* skip */ }
  }
  return out;
}

function buildMenu() {
  const t = [
    { label: "File", submenu: [
      { label: "Open...", accelerator: "CmdOrCtrl+O", click: () => send("menu", "open") },
      { label: "Open sample GeoTIFF", click: () => send("menu", "sample") },
      { type: "separator" },
      { label: "Sign in with NexSat access key...", click: () => send("menu", "signin") },
      { label: "Sign out", click: () => send("menu", "signout") },
      { type: "separator" },
      { role: "quit", label: "Exit" },
    ] },
    { label: "View", submenu: [
      { label: "NexSat panel", accelerator: "CmdOrCtrl+B", click: () => send("menu", "toggle-panel") },
      { role: "reload" }, { role: "toggleDevTools" }, { type: "separator" },
      { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" },
    ] },
    { label: "Help", submenu: [
      { label: "About NexSat Desktop", click: () => send("menu", "about") },
      { label: "Open licences folder", click: () => shell.openPath(path.join(APP_DIR, "licences")) },
      { label: "Open log folder", click: () => shell.openPath(path.dirname(log.file)) },
      { label: "NexSat web platform", click: () => shell.openExternal(NEXSAT_BASE) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(t));
}

// ------------------------------------------------------------------------------------------------ IPC
ipcMain.handle("file:open-dialog", async () => {
  const r = await dialog.showOpenDialog(mainWin, {
    title: "Open satellite data or a NexSat report",
    properties: ["openFile", "multiSelections"],
    filters: [
      { name: "Supported files", extensions: OPENABLE },
      { name: "GeoTIFF / COG", extensions: ["tif", "tiff"] },
      { name: "Vector (GeoJSON, CSV, GPX, KML, RTZ)", extensions: ["geojson", "json", "csv", "gpx", "kml", "rtz"] },
      { name: "PDF report", extensions: ["pdf"] },
      { name: "All files", extensions: ["*"] },
    ],
  });
  return r.canceled ? [] : r.filePaths.map(describe);
});

ipcMain.handle("file:register", (_e, p) => { try { return describe(p); } catch (e) { return { error: e.message }; } });

ipcMain.handle("file:sample", (_e, name) => {
  const p = path.join(APP_DIR, "samples", path.basename(name || "sentinel2-sample-cog.tif"));
  return fs.existsSync(p) ? describe(p) : null;
});

ipcMain.handle("file:save", async (_e, { name, data, open }) => {
  let target;
  if (SMOKE_DIR) target = path.join(SMOKE_DIR, path.basename(name));
  else {
    const r = await dialog.showSaveDialog(mainWin, { defaultPath: name, title: "Save" });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, Buffer.from(data));
  log.info("saved", path.basename(target), data.byteLength, "bytes");
  return open ? { ...describe(target), saved: target } : { saved: target };
});

ipcMain.handle("pdf:open", (_e, { token, name }) => {
  const w = new BrowserWindow({ width: 1000, height: 1100, title: name || "Report", autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, plugins: true } });
  w.loadURL(`http://127.0.0.1:${port}/local/${token}/${encodeURIComponent(name || "report.pdf")}`);
  if (SMOKE_DIR) {
    // Self test: wait for the PDF viewer to draw, keep a screenshot, close the window.
    return new Promise((resolve) => {
      w.webContents.once("did-finish-load", () => setTimeout(async () => {
        try { fs.writeFileSync(path.join(SMOKE_DIR, "08-pdf-window.png"), (await w.webContents.capturePage()).toPNG()); } catch { /* ignore */ }
        const title = w.getTitle();
        w.close();
        resolve({ loaded: true, title });
      }, 2500));
      w.webContents.once("did-fail-load", (_e, code, desc) => { w.close(); resolve({ loaded: false, error: desc || code }); });
    });
  }
  return true;
});

ipcMain.handle("key:status", () => keyStatus());

ipcMain.handle("key:set", async (_e, k) => {
  k = String(k || "").trim();
  if (!k || k.length < 8 || /\s/.test(k)) return { ok: false, reason: "Paste the whole access key shown in the NexSat platform." };
  const r = await checkKey(k);
  if (!r.ok && !r.unavailable) return r;
  accessKey = k; account = r.ok ? r.account : null;
  log.addSecret(k);
  let stored = true, note = null;
  try { saveKey(k); } catch (e) { stored = false; note = e.message; }
  log.info("access key set", log.mask(k), r.ok ? "verified" : "not verified (NexSat unavailable)");
  return { ok: true, verified: r.ok, stored, note, status: keyStatus(), reason: r.unavailable ? r.reason : null };
});

ipcMain.handle("key:clear", () => {
  log.removeSecret(accessKey);
  accessKey = ""; account = null;
  try { fs.unlinkSync(keyFile()); } catch { /* none */ }
  log.info("access key removed");
  return keyStatus();
});

ipcMain.handle("app:info", () => ({
  version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome,
  mmgis: (() => { try { return fs.readFileSync(path.join(APP_DIR, "mmgis", "MMGIS_VERSION.txt"), "utf8").trim(); } catch { return "unknown"; } })(),
}));

ipcMain.handle("app:open-external", (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
ipcMain.handle("app:pending-files", () => openFiles(pendingFiles.splice(0)));
ipcMain.handle("smoke:config", () => (SMOKE_DIR ? { dir: SMOKE_DIR } : null));

ipcMain.handle("smoke:write", (_e, { name, text }) => {
  if (!SMOKE_DIR) return false;
  fs.mkdirSync(SMOKE_DIR, { recursive: true });
  fs.writeFileSync(path.join(SMOKE_DIR, path.basename(name)), text);
  return true;
});

ipcMain.handle("smoke:shot", async (_e, name) => {
  if (!SMOKE_DIR || !mainWin) return false;
  try {
    const img = await mainWin.webContents.capturePage();
    fs.mkdirSync(SMOKE_DIR, { recursive: true });
    fs.writeFileSync(path.join(SMOKE_DIR, path.basename(name)), img.toPNG());
    return true;
  } catch (e) {
    log.warn("screenshot skipped", e.message); // e.g. no visible desktop; the self test goes on
    return false;
  }
});

ipcMain.handle("smoke:done", (_e, code) => { setTimeout(() => app.exit(code || 0), 300); });

// ------------------------------------------------------------------------------------------------ startup
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    const files = argv.slice(1).filter((a) => !a.startsWith("-") && fs.existsSync(a));
    if (files.length) send("files:opened", openFiles(files));
    if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); }
  });

  app.whenReady().then(async () => {
    log.init(path.join(app.getPath("userData"), "logs"));
    accessKey = loadKey();
    if (accessKey) {
      log.addSecret(accessKey);
      checkKey(accessKey).then((r) => { if (r.ok) account = r.account; send("key:changed", keyStatus()); });
    }
    server = createServer({ appDir: APP_DIR, getKey: () => accessKey });
    port = await server.listen();
    log.info(`NexSat Desktop ${app.getVersion()} started; local server on 127.0.0.1:${port}`);
    const args = process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith("-") && a !== "." && fs.existsSync(a));
    pendingFiles.push(...args);
    createWindow();
  });

  app.on("window-all-closed", () => { if (server) server.close(); app.quit(); });
}
