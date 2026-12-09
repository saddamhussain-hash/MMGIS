// NexSat Desktop - Electron main process.
// Map framework: NASA-AMMOS MMGIS (Apache 2.0). By default the window shows RurTech's hosted MMGIS
// (mmgis.rurtech.ai) with the NexSat panel injected; the bundled copy, served locally without a database, is the
// offline map and the fallback when the hosted one cannot be reached. See docs/ARCHITECTURE.md.
"use strict";

const { app, BrowserWindow, ipcMain, dialog, Menu, shell, safeStorage, protocol, net } = require("electron");
const fs = require("fs");
const path = require("path");
const https = require("https");
const log = require("./log");
const { createServer, NEXSAT_BASE } = require("./server");
const authModule = require("./auth");

const APP_DIR = __dirname;
const HOSTED_URL = process.env.NEXSAT_MMGIS_URL || "https://mmgis.rurtech.ai/?mission=Reference-Mission";
const HOSTED_ORIGIN = new URL(HOSTED_URL).origin;
const CHANNEL = "nexsat://app/"; // how the hosted page reaches the local server (see registerChannel)
const PANEL_FILES = ["vendor/geotiff.js", "vendor/proj4.js", "vendor/epsg.js", "vendor/papaparse.min.js", "vendor/togeojson.umd.js",
  "core.js", "raster.js", "stac.js", "vector.js", "tools.js", "smoke.js"];
const OPENABLE = ["tif", "tiff", "geojson", "json", "csv", "gpx", "kml", "rtz", "pdf"];

let mainWin = null;
let server = null;
let port = 0;
let accessKey = "";
let account = null;
let auth = null; // NexSat account sign-in (Cognito); needed for the GPU tools, the agent and other signed-in analyses
const pendingFiles = [];
let settings = { map: "hosted" }; // "hosted" (mmgis.rurtech.ai) or "offline" (bundled MMGIS)
let pageBase = "/";               // prefix for local URLs handed to the page: "/" offline, CHANNEL when hosted
let notice = "";                  // one-off message for the panel, e.g. why the offline map is showing

protocol.registerSchemesAsPrivileged([{ scheme: "nexsat", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true } }]);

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

function getJson(url, headers = {}) {
  return new Promise((resolve) => {
    const req = https.get(url, { headers: { "User-Agent": "NexSat-Desktop/0.1", ...headers }, timeout: 20000 }, (r) => {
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
  const user = auth ? auth.user() : null;
  if (!accessKey) return { signedIn: false, user };
  const a = account || {};
  return { signedIn: true, masked: log.mask(accessKey), plan: a.plan_name || a.plan || null, verified: !!account, user, usage: a.usage || null };
}

// After an account sign-in the server hands back the user's personal access key (GET /api/me), so tiles and downloads
// are tied to the same person and nothing has to be pasted.
async function adoptAccount() {
  const bearer = await auth.bearer();
  if (!bearer) return { ok: false, reason: "Not signed in." };
  const me = await getJson(new URL("api/me", NEXSAT_BASE).toString(), { Authorization: "Bearer " + bearer });
  if (me.status !== 200 || !me.body || !me.body.key) {
    return { ok: false, unavailable: true, reason: "Signed in, but NexSat is unavailable right now" + (me.status ? ` (HTTP ${me.status})` : "") + ". Server tools will work once it answers." };
  }
  if (accessKey && accessKey !== me.body.key) log.removeSecret(accessKey);
  accessKey = me.body.key;
  log.addSecret(accessKey);
  try { saveKey(accessKey); } catch (e) { log.warn("key kept for this session only:", e.message); }
  const r = await checkKey(accessKey);
  account = r.ok ? r.account : { plan_name: me.body.plan_name, plan: me.body.plan };
  return { ok: true };
}

// ------------------------------------------------------------------------------------------------ settings
function settingsFile() { return path.join(app.getPath("userData"), "settings.json"); }
function loadSettings() { try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), "utf8")) }; } catch { /* defaults */ } }
function saveSettings() { try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch (e) { log.warn("settings not saved", e.message); } }

// ------------------------------------------------------------------------------------------------ hosted map
// The hosted page's Content Security Policy only allows its own scripts, and it is served over https, so it cannot load
// the panel or talk to http://127.0.0.1 itself. The panel is injected by the main process, and the page reaches the
// local server (files, proxy, NexSat API with the key) through the private nexsat:// scheme, which only answers
// requests from the hosted origin.
function registerChannel() {
  protocol.handle("nexsat", async (req) => {
    const origin = req.headers.get("origin");
    if (origin && origin !== HOSTED_ORIGIN) return new Response("Forbidden", { status: 403 });
    const cors = {
      "Access-Control-Allow-Origin": HOSTED_ORIGIN, Vary: "Origin",
      "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Range, Content-Type, Accept",
      "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type, Content-Disposition",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const u = new URL(req.url);
    const headers = {};
    for (const h of ["range", "content-type", "accept"]) { const v = req.headers.get(h); if (v) headers[h] = v; }
    const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.from(await req.arrayBuffer());
    try {
      const r = await net.fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { method: req.method, headers, body });
      const h = new Headers(r.headers);
      for (const [k, v] of Object.entries(cors)) h.set(k, v);
      return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
    } catch (e) {
      return new Response(JSON.stringify({ detail: "unavailable (local service)" }), { status: 502, headers: { ...cors, "Content-Type": "application/json" } });
    }
  });
}

let panelSource = null;
function panelScript() {
  if (!panelSource) {
    const ext = path.join(APP_DIR, "ext");
    // Each library runs with AMD/CommonJS hidden so its UMD wrapper attaches to window, as it does in the offline map.
    const wrap = (f) => `;(function(define, module, exports){\n${fs.readFileSync(path.join(ext, f), "utf8")}\n}).call(window);`;
    panelSource = PANEL_FILES.map((f) => (f.startsWith("vendor/") ? wrap(f) : fs.readFileSync(path.join(ext, f), "utf8"))).join("\n");
  }
  return `window.NEXSAT_BASE=${JSON.stringify(CHANNEL)};\n` + panelSource;
}

async function injectPanel() {
  const wc = mainWin.webContents;
  await wc.insertCSS(fs.readFileSync(path.join(APP_DIR, "ext", "nexsat.css"), "utf8"));
  await wc.executeJavaScript(panelScript() + "\n;0", true);
  log.info("NexSat panel injected into", HOSTED_ORIGIN);
}

function loadMap() {
  if (settings.map === "offline") { pageBase = "/"; mainWin.loadURL(`http://127.0.0.1:${port}/`); }
  else { pageBase = CHANNEL; mainWin.loadURL(HOSTED_URL); }
  buildMenu();
}

function fallBackOffline(reason) {
  if (pageBase === "/") return;
  log.warn("hosted MMGIS unavailable, showing the offline map:", reason);
  notice = `${new URL(HOSTED_URL).host} is unavailable (${reason}), so the offline map is showing. View > Map source switches back.`;
  pageBase = "/";
  mainWin.loadURL(`http://127.0.0.1:${port}/`);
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
  const inApp = (url) => url.startsWith(base) || url.startsWith(HOSTED_ORIGIN + "/");
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url) && !inApp(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWin.webContents.on("will-navigate", (e, url) => {
    if (!inApp(url)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); }
  });
  mainWin.webContents.on("did-fail-load", (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3 && url.startsWith(HOSTED_ORIGIN)) fallBackOffline(desc || `error ${code}`);
  });
  mainWin.webContents.on("did-finish-load", () => {
    const url = mainWin.webContents.getURL();
    if (!url.startsWith(HOSTED_ORIGIN + "/")) return;
    mainWin.webContents.executeJavaScript("!!window.mmgisglobal")
      .then((isMmgis) => (isMmgis ? injectPanel() : fallBackOffline("the page is not MMGIS")))
      .catch((e) => fallBackOffline(e.message));
  });
  mainWin.webContents.on("console-message", (e) => {
    if (SMOKE_DIR && (e.level === "error" || e.level === "warning")) log.warn("renderer", e.level, String(e.message).slice(0, 400));
  });
  loadMap();
}

function send(ch, payload) { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(ch, payload); }

function describe(file) {
  const st = fs.statSync(file);
  const ext = path.extname(file).slice(1).toLowerCase();
  const token = server.registerFile(file);
  return { name: path.basename(file), ext, size: st.size, token, url: `${pageBase}local/${token}/${encodeURIComponent(path.basename(file))}` };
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
      { label: "Sign in to NexSat...", click: () => send("menu", "signin") },
      { label: "Sign out", click: () => send("menu", "signout") },
      { type: "separator" },
      { role: "quit", label: "Exit" },
    ] },
    { label: "View", submenu: [
      { label: "NexSat panel", accelerator: "CmdOrCtrl+B", click: () => send("menu", "toggle-panel") },
      { label: "Map source", submenu: [
        { label: `Hosted MMGIS (${new URL(HOSTED_URL).host})`, type: "radio", checked: settings.map !== "offline",
          click: () => { settings.map = "hosted"; saveSettings(); notice = ""; loadMap(); } },
        { label: "Offline map (bundled MMGIS)", type: "radio", checked: settings.map === "offline",
          click: () => { settings.map = "offline"; saveSettings(); notice = ""; loadMap(); } },
      ] },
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

ipcMain.handle("account:login", async (_e, { email, password }) => {
  if (!email || !password) return { ok: false, reason: "Enter your email and password." };
  try { await auth.login(email, password); }
  catch (e) { log.info("account sign-in refused:", e.code || "error"); return { ok: false, reason: e.message }; }
  const r = await adoptAccount();
  log.info("account signed in", r.ok ? "and access key received" : "(access key not received yet)");
  return { ok: true, status: keyStatus(), note: r.ok ? null : r.reason };
});

ipcMain.handle("key:clear", async () => {
  if (auth) await auth.logout();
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
ipcMain.handle("app:notice", () => { const n = notice; notice = ""; return n; });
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
    loadSettings();
    if (process.argv.includes("--offline-map")) settings.map = "offline"; // this run only, not saved
    if (process.argv.includes("--hosted-map")) settings.map = "hosted";
    registerChannel();
    accessKey = loadKey();
    if (accessKey) {
      log.addSecret(accessKey);
      checkKey(accessKey).then((r) => { if (r.ok) account = r.account; send("key:changed", keyStatus()); });
    }
    auth = authModule.create(path.join(app.getPath("userData"), "account.bin"));
    auth.restore().then(async (s) => { if (s) { await adoptAccount(); send("key:changed", keyStatus()); } });
    server = createServer({ appDir: APP_DIR, getKey: () => accessKey, getBearer: () => auth.bearer() });
    port = await server.listen();
    log.info(`NexSat Desktop ${app.getVersion()} started; local server on 127.0.0.1:${port}`);
    const args = process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith("-") && a !== "." && fs.existsSync(a));
    pendingFiles.push(...args);
    createWindow();
  });

  app.on("window-all-closed", () => { if (server) server.close(); app.quit(); });
}
