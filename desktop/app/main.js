// NexSat Desktop - Electron main process.
// Map framework: NASA-AMMOS MMGIS (Apache 2.0). By default the app runs the complete MMGIS on this PC (its own
// server and a private PostgreSQL/PostGIS, see stack.js) and shows it in the window, with the NexSat features as MMGIS
// tools. It can instead show a remote MMGIS server (mmgis.rurtech.ai by default) with the NexSat panel injected. The
// database-free "basic offline map" is the last-resort fallback. See docs/ARCHITECTURE.md.
"use strict";

const { app, BrowserWindow, ipcMain, dialog, Menu, shell, safeStorage, protocol, net, session, clipboard } = require("electron");
const fs = require("fs");
const path = require("path");
const https = require("https");
const log = require("./log");
const { createServer, NEXSAT_BASE } = require("./server");
const authModule = require("./auth");
const stackModule = require("./stack");
const localModule = require("./local");

const APP_DIR = __dirname;
const HOSTED_URL = process.env.NEXSAT_MMGIS_URL || "https://mmgis.rurtech.ai/?mission=Reference-Mission";
const HOSTED_ORIGIN = new URL(HOSTED_URL).origin;
const CHANNEL = "nexsat://app/"; // how the hosted page reaches the local server (see registerChannel)
const PANEL_FILES = ["vendor/geotiff.js", "vendor/proj4.js", "vendor/epsg.js", "vendor/papaparse.min.js", "vendor/togeojson.umd.js",
  "core.js", "raster.js", "stac.js", "vector.js", "tools.js", "layers.js", "account.js", "smoke.js"];
const OPENABLE = ["tif", "tiff", "geojson", "json", "csv", "gpx", "kml", "rtz", "pdf"];

let mainWin = null;
let server = null;
let port = 0;
let accessKey = "";
let account = null;
let auth = null; // NexSat account sign-in (Cognito); needed for the GPU tools, the agent and other signed-in analyses
const pendingFiles = [];
let settings = { map: "local" };  // "local" (full MMGIS on this PC), "remote" (an MMGIS server) or "offline" (basic map)
let stack = null;                 // local PostgreSQL + MMGIS server
let stackInfo = null;             // { url, port, ... } once the local MMGIS is running
let local = null;                 // admin helpers for the local MMGIS (local.js)
let showing = "";                 // what the window shows now: "local", "remote" or "offline"
let pageBase = "/";               // prefix for local URLs handed to the page: "/" offline, CHANNEL when hosted
let notice = "";                  // one-off message for the panel, e.g. why the offline map is showing

protocol.registerSchemesAsPrivileged([{ scheme: "nexsat", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true } }]);

const smokeArg = process.argv.find((a) => a.startsWith("--smoke-test"));
// --account-test=<folder>: checks a signed-in account (key received and encrypted, keyed request, licence status,
// logs) and then signs out. Run after a person has signed in; it never signs in itself.
const accountArg = process.argv.find((a) => a.startsWith("--account-test="));
// --signup-name= --signup-email= --signup-org=: open the Sign up form with these filled in (never a password).
const flag = (n) => { const a = process.argv.find((x) => x.startsWith("--" + n + "=")); return a ? a.slice(n.length + 3).slice(0, 160) : ""; };
const PREFILL = flag("signup-email") ? { name: flag("signup-name"), email: flag("signup-email"), org: flag("signup-org") } : null;
const SMOKE_DIR = accountArg ? accountArg.split("=")[1] : smokeArg ? (smokeArg.split("=")[1] || path.join(app.getPath("temp"), "nexsat-smoke")) : null;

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

function mode() { return settings.map === "offline" ? "offline" : (settings.map === "hosted" || settings.map === "remote") ? "remote" : "local"; }
function remoteUrl() { return settings.remoteUrl || HOSTED_URL; }
function remoteOrigin() { try { return new URL(remoteUrl()).origin; } catch { return HOSTED_ORIGIN; } }
function localOrigin() { return stackInfo ? stackInfo.url : ""; }
function trustedOrigin(o) { return !!o && (o === remoteOrigin() || o === localOrigin() || o === `http://127.0.0.1:${port}`); }

// Small secrets that belong to this PC (database password, session secret, local admin), encrypted with DPAPI.
const secrets = {
  file() { return path.join(app.getPath("userData"), "local-mmgis.bin"); },
  all() { try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(this.file()))); } catch { return {}; } },
  get(k) { return this.all()[k] || ""; },
  set(k, v) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows encryption (DPAPI) is not available");
    const a = this.all(); a[k] = v;
    fs.writeFileSync(this.file(), safeStorage.encryptString(JSON.stringify(a)));
  },
};

// ------------------------------------------------------------------------------------------------ hosted map
// The hosted page's Content Security Policy only allows its own scripts, and it is served over https, so it cannot load
// the panel or talk to http://127.0.0.1 itself. The panel is injected by the main process, and the page reaches the
// local server (files, proxy, NexSat API with the key) through the private nexsat:// scheme, which only answers
// requests from the hosted origin.
function registerChannel() {
  protocol.handle("nexsat", async (req) => {
    const origin = req.headers.get("origin");
    if (origin && !trustedOrigin(origin)) return new Response("Forbidden", { status: 403 });
    const cors = {
      "Access-Control-Allow-Origin": origin || remoteOrigin(), Vary: "Origin",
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
  return panelSource;
}

// embed = true: the page is the local MMGIS, where the NexSat features are MMGIS tools and the panel is mounted inside
// MMGIS's own tool panel. embed = false: a remote MMGIS that does not have the tools, so the panel floats beside it.
async function injectPanel(embed) {
  const wc = mainWin.webContents;
  await wc.insertCSS(fs.readFileSync(path.join(APP_DIR, "ext", "nexsat.css"), "utf8"));
  await wc.executeJavaScript(`window.NEXSAT_BASE=${JSON.stringify(CHANNEL)};window.NEXSAT_EMBED=${embed ? "true" : "false"};\n` + panelScript() + "\n;0", true);
  log.info("NexSat panel attached to", new URL(wc.getURL()).origin, embed ? "(MMGIS tools)" : "(side panel)");
}

function startingPage() {
  const html = `<!doctype html><meta charset="utf-8"><title>NexSat Desktop</title><body style="margin:0;height:100vh;display:flex;` +
    `align-items:center;justify-content:center;background:#0b1220;color:#e2e8f0;font:15px 'Segoe UI',sans-serif"><div style="text-align:center">` +
    `<div style="font-size:22px;font-weight:600;margin-bottom:10px">NexSat Desktop</div><div id="s">Starting MMGIS</div>` +
    `<div style="margin-top:8px;color:#94a3b8;font-size:13px">The first start sets up the local database and takes about a minute.</div></div></body>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

async function ensureLocal() {
  if (stackInfo && stack.running()) return stackInfo;
  if (!stack || !stack.available()) throw new Error("the local MMGIS server is not part of this build");
  stackInfo = await stack.start((p) => {
    if (mainWin && !mainWin.isDestroyed() && mainWin.webContents.getURL().startsWith("data:"))
      mainWin.webContents.executeJavaScript(`(document.getElementById("s")||{}).textContent=${JSON.stringify("MMGIS: " + p)};0`).catch(() => {});
  });
  const done = await local.bootstrap(stackInfo.setupCode);
  if (done.created.length) notice = "NexSat is ready. Add layers picks the feeds you want; Workspace > Configure manages maps, layers and tools.";
  return stackInfo;
}

async function showLocal(pathAndQuery) {
  showing = "local"; pageBase = CHANNEL; buildMenu();
  try {
    if (!(stackInfo && stack && stack.running())) await mainWin.loadURL(startingPage());
    await ensureLocal();
    buildMenu();
    await mainWin.loadURL(stackInfo.url + (pathAndQuery || "/?mission=" + localModule.HOME_MISSION));
  } catch (e) {
    if (/ERR_ABORTED|-3\b/.test(String(e.message))) return;
    log.error("local MMGIS did not start:", e.message);
    fallBackOffline(`the local MMGIS did not start (${e.message})`);
  }
}

function loadMap() {
  const m = mode();
  if (m === "offline") { showing = "offline"; pageBase = "/"; buildMenu(); mainWin.loadURL(`http://127.0.0.1:${port}/`); }
  else if (m === "remote") { showing = "remote"; pageBase = CHANNEL; buildMenu(); mainWin.loadURL(remoteUrl()); }
  else showLocal();
}

// A remote server that cannot be reached falls back to the local MMGIS; if that cannot run either, to the basic map.
function fallBack(reason) {
  if (showing === "remote" && stack && stack.available()) {
    log.warn("remote MMGIS unavailable, showing the local MMGIS:", reason);
    notice = `${new URL(remoteUrl()).host} is unavailable (${reason}), so the local MMGIS is showing. View > Map source switches back.`;
    return showLocal();
  }
  fallBackOffline(reason);
}

function fallBackOffline(reason) {
  if (showing === "offline") return;
  log.warn("showing the basic offline map:", reason);
  notice = `Showing the basic offline map: ${reason}. View > Map source switches back.`;
  showing = "offline"; pageBase = "/"; buildMenu();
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
  const inApp = (url) => url.startsWith(base) || url.startsWith(remoteOrigin() + "/") || (!!localOrigin() && url.startsWith(localOrigin() + "/"));
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url) && !inApp(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWin.webContents.on("will-navigate", (e, url) => {
    if (!inApp(url)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); }
  });
  mainWin.webContents.on("did-fail-load", (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3 && showing === "remote" && url.startsWith(remoteOrigin())) fallBack(desc || `error ${code}`);
  });
  mainWin.webContents.on("did-finish-load", () => {
    const url = mainWin.webContents.getURL();
    if (localOrigin() && url.startsWith(localOrigin() + "/")) {
      if (/^\/configure/.test(new URL(url).pathname)) return; // the Configure page is MMGIS's own; nothing is added to it
      mainWin.webContents.executeJavaScript("!!window.mmgisglobal").then((isMmgis) => isMmgis && injectPanel(true)).catch((e) => log.warn("panel not attached:", e.message));
      return;
    }
    if (showing !== "remote" || !url.startsWith(remoteOrigin() + "/")) return;
    mainWin.webContents.executeJavaScript("!!window.mmgisglobal")
      .then((isMmgis) => (isMmgis ? injectPanel(false) : fallBack("the page is not MMGIS")))
      .catch((e) => fallBack(e.message));
  });
  mainWin.webContents.on("console-message", (e) => {
    if (SMOKE_DIR && (e.level === "error" || e.level === "warning")) log.warn("renderer", e.level, String(e.message).slice(0, 400));
  });
  // The window is NexSat's; the page underneath names itself after its mission.
  mainWin.on("page-title-updated", (e, title) => { e.preventDefault(); mainWin.setTitle(/nexsat/i.test(title) ? title : "NexSat Desktop - " + title.replace(/^MMGIS\s*/i, "").replace(/^[-: ]+/, "")); });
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
      { label: "Add layers", accelerator: "CmdOrCtrl+B", click: () => send("menu", "toggle-panel") },
      { label: "Map source", submenu: [
        { label: "Local MMGIS (this PC)", type: "radio", checked: mode() === "local", enabled: !!(stack && stack.available()),
          click: () => { settings.map = "local"; saveSettings(); notice = ""; loadMap(); } },
        { label: `Remote MMGIS server (${new URL(remoteUrl()).host})`, type: "radio", checked: mode() === "remote",
          click: () => { settings.map = "remote"; saveSettings(); notice = ""; loadMap(); } },
        { label: "Basic offline map", type: "radio", checked: mode() === "offline",
          click: () => { settings.map = "offline"; saveSettings(); notice = ""; loadMap(); } },
      ] },
      { role: "reload" }, { role: "toggleDevTools" }, { type: "separator" },
      { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" },
    ] },
    { label: "Workspace", submenu: [
      { label: "NexSat map", enabled: !!(stack && stack.available()), click: () => showLocal() },
      { label: "All maps (missions)", enabled: !!(stack && stack.available()), click: () => showLocal("/") },
      { label: "Configure (missions, layers, tools)", accelerator: "CmdOrCtrl+Shift+C", enabled: !!(stack && stack.available()), click: () => showLocal("/configure") },
      { label: "API documentation", enabled: !!(stack && stack.available()), click: () => showLocal("/api-docs") },
      { type: "separator" },
      { label: "Local admin account...", enabled: !!(stack && stack.available()), click: () => adminDialog() },
      { label: "Open Missions folder", enabled: !!stackInfo, click: () => stackInfo && shell.openPath(stackInfo.missionsDir) },
      { label: "Open server log folder", enabled: !!stackInfo, click: () => stackInfo && shell.openPath(stackInfo.logDir) },
      { type: "separator" },
      { label: "Connect to an MMGIS server...", click: () => connectDialog() },
      { label: "Import a mission from the remote server...", enabled: !!(stack && stack.available()), click: () => importDialog() },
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

// ------------------------------------------------------------------------------------------------ MMGIS menu actions
async function adminDialog() {
  const cred = local && local.admin();
  if (!cred) return dialog.showMessageBox(mainWin, { type: "info", message: "Local admin account", detail: "The local MMGIS has not been started yet, so it has no admin account. Choose View > Map source > Local MMGIS first." });
  const r = await dialog.showMessageBox(mainWin, { type: "info", buttons: ["Copy password", "Close"], defaultId: 1, cancelId: 1,
    message: "Local MMGIS admin account",
    detail: `User name: ${cred.username}\n\nThe password was generated on this PC and is stored encrypted. This window is signed in automatically; ` +
      "you only need the password to sign in to the local MMGIS from a browser. Change it, or add more users, in Configure > Users." });
  if (r.response === 0) clipboard.writeText(cred.password);
}

function connect(url) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url); } catch { return { ok: false, note: "That is not a web address." }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, note: "Only http and https addresses can be opened." };
  settings.remoteUrl = u.toString(); settings.map = "remote"; saveSettings(); notice = ""; panelSource = null;
  loadMap();
  return { ok: true, url: settings.remoteUrl };
}

async function connectDialog() {
  const hasPanel = await mainWin.webContents.executeJavaScript("!!(window.NX && window.NX.connectDialog)").catch(() => false);
  if (hasPanel) return send("menu", "connect");
  const r = await dialog.showMessageBox(mainWin, { type: "question", buttons: [`Connect to ${new URL(remoteUrl()).host}`, "Cancel"], cancelId: 1,
    message: "Connect to an MMGIS server", detail: `Opens ${remoteUrl()} in this window. To enter a different address, open a map first and choose this command again.` });
  if (r.response === 0) connect(remoteUrl());
}

async function importDialog() {
  try {
    const origin = remoteOrigin();
    const names = await local.remoteMissions(origin);
    if (!names.length) throw new Error("that server shows no missions to a visitor");
    const shown = names.slice(0, 8);
    const pick = await dialog.showMessageBox(mainWin, { type: "question", buttons: [...shown, "Cancel"], cancelId: shown.length,
      message: `Import a mission from ${new URL(origin).host}`,
      detail: "Copies the mission's configuration (layers, tools, view) into the local MMGIS. Layers that point to files stored on that server " +
        "keep their relative paths, so they show no data locally until the files are copied into the local Missions folder." });
    if (pick.response >= shown.length) return;
    await ensureLocal();
    const name = await local.importMission(origin, shown[pick.response]);
    showLocal("/?mission=" + encodeURIComponent(name));
  } catch (e) {
    dialog.showMessageBox(mainWin, { type: "warning", message: "The mission was not imported", detail: String(e.message || e) });
  }
}

ipcMain.on("app:trusted", (e, origin) => { e.returnValue = trustedOrigin(origin); });
ipcMain.handle("mmgis:info", () => ({ feedBase: `http://127.0.0.1:${port}/nexsat-api/`, showing, mode: mode(), remoteUrl: remoteUrl(), localUrl: localOrigin(), localAvailable: !!(stack && stack.available()) }));
ipcMain.handle("mmgis:connect", (_e, url) => connect(String(url || "")));
ipcMain.handle("mmgis:open", (_e, what) => { if (what === "configure") showLocal("/configure"); else if (what === "local") { settings.map = "local"; saveSettings(); loadMap(); } return true; });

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
  catch (e) { log.info("account sign-in refused:", e.code || "error"); return { ok: false, code: e.code || null, reason: e.message }; }
  const r = await adoptAccount();
  log.info("account signed in", r.ok ? "and access key received" : "(access key not received yet)");
  return { ok: true, status: keyStatus(), note: r.ok ? null : r.reason };
});

// Account creation and recovery in the app. Passwords and codes pass through to the sign-in service and are never
// stored or logged; only the outcome is logged.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function postJson(url, body, headers = {}) {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = https.request(url, { method: "POST", timeout: 20000,
      headers: { "User-Agent": "NexSat-Desktop/0.1", "Content-Type": "application/json", "Content-Length": data.length, ...headers } }, (r) => {
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => { let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not json */ } resolve({ status: r.statusCode, body: j }); });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => resolve({ status: 0, error: e.code || e.message }));
    req.end(data);
  });
}
const attempt = async (what, fn) => {
  try { const r = await fn(); log.info("account:", what, "ok"); return { ok: true, ...(r || {}) }; }
  catch (e) { log.info("account:", what, "refused:", e.code || "error"); return { ok: false, code: e.code || null, reason: e.message }; }
};

ipcMain.handle("account:signup", async (_e, { name, email, org, password, accepted }) => {
  email = String(email || "").trim();
  if (!String(name || "").trim() || !EMAIL.test(email) || !password) return { ok: false, reason: "Enter your name, a valid email and a password." };
  if (!accepted) return { ok: false, reason: "Please accept the data licences and commercial use rules to create an account." };
  const r = await attempt("sign-up", async () => auth.signup(name, email, org, password));
  if (r.ok) {
    // The same record the web sign-up leaves: who accepted which version of the licence rules, and where.
    const t = await postJson(new URL("api/terms/accept", NEXSAT_BASE).toString(), { email, where: "signup-desktop" });
    if (t.status !== 200) log.warn("licence acceptance was not recorded at sign-up", t.status || t.error);
  }
  return r;
});
ipcMain.handle("account:confirm", (_e, { email, code }) => attempt("email verification", async () => { await auth.confirm(email, code); }));
ipcMain.handle("account:resend", (_e, email) => attempt("resend verification", async () => { await auth.resend(email); }));
ipcMain.handle("account:forgot", (_e, email) => attempt("password reset request", async () => { await auth.forgot(email); }));
ipcMain.handle("account:reset", (_e, { email, code, password }) => attempt("password reset", async () => { await auth.reset(email, code, password); }));
ipcMain.handle("account:newpw", async (_e, password) => {
  const r = await attempt("first password", async () => { await auth.newPassword(password); });
  if (!r.ok) return r;
  const a = await adoptAccount();
  return { ok: true, status: keyStatus(), note: a.ok ? null : a.reason };
});

// Has this person accepted the current data licence rules? null when the server cannot say.
ipcMain.handle("terms:status", async () => {
  const bearer = auth ? await auth.bearer() : "";
  if (!bearer) return null;
  const r = await getJson(new URL("api/terms", NEXSAT_BASE).toString(), { Authorization: "Bearer " + bearer });
  return r.status === 200 && r.body ? { version: r.body.version || "", accepted: !!r.body.accepted } : null;
});
ipcMain.handle("terms:accept", async () => {
  const bearer = auth ? await auth.bearer() : "";
  if (!bearer) return { ok: false, reason: "Not signed in." };
  const r = await postJson(new URL("api/terms/accept", NEXSAT_BASE).toString(), { where: "desktop" }, { Authorization: "Bearer " + bearer });
  log.info("licence rules", r.status === 200 ? "accepted" : "acceptance not recorded");
  return r.status === 200 ? { ok: true } : { ok: false, reason: "NexSat is unavailable right now. Please try again." };
});

// Copy key: the key goes from the main process to the clipboard; the page never holds it. Cleared again after a minute
// if it is still there.
ipcMain.handle("key:copy", () => {
  if (!accessKey) return { ok: false, reason: "There is no access key yet." };
  const k = accessKey;
  clipboard.writeText(k);
  setTimeout(() => { try { if (clipboard.readText() === k) clipboard.clear(); } catch { /* clipboard busy */ } }, 60000);
  log.info("access key copied to the clipboard");
  return { ok: true };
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
  prefill: PREFILL,
  version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome,
  mmgis: (() => { try { return fs.readFileSync(path.join(APP_DIR, "mmgis", "MMGIS_VERSION.txt"), "utf8").trim(); } catch { return "unknown"; } })(),
}));

ipcMain.handle("app:open-external", (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
ipcMain.handle("app:pending-files", () => openFiles(pendingFiles.splice(0)));
ipcMain.handle("app:notice", () => { const n = notice; notice = ""; return n; });
ipcMain.handle("smoke:config", () => (SMOKE_DIR ? { dir: SMOKE_DIR, account: !!accountArg } : null));
// Facts only the main process can see, for the account test. Says whether secrets are in files; never returns them.
ipcMain.handle("smoke:account-facts", () => {
  if (!accountArg) return null;
  const read = (f) => { try { return fs.readFileSync(f); } catch { return null; } };
  const keyBytes = read(keyFile()), logDir = path.join(app.getPath("userData"), "logs");
  let logText = "";
  try { for (const f of fs.readdirSync(logDir)) logText += fs.readFileSync(path.join(logDir, f), "latin1"); } catch { /* no logs */ }
  const stack = path.join(app.getPath("userData"), "local-mmgis", "logs");
  try { for (const f of fs.readdirSync(stack)) logText += fs.readFileSync(path.join(stack, f), "latin1"); } catch { /* none */ }
  return {
    keyInMemory: !!accessKey, keyFile: !!keyBytes, keyFilePlain: !!(keyBytes && accessKey && keyBytes.includes(Buffer.from(accessKey))),
    keyMatchesStored: !!(accessKey && loadKey() === accessKey), signInFile: fs.existsSync(path.join(app.getPath("userData"), "account.bin")),
    keyInLogs: !!(accessKey && logText.includes(accessKey)), tokenInLogs: /eyJ[A-Za-z0-9_-]{20,}\.eyJ/.test(logText),
  };
});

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

// After the panel's own self test, the local MMGIS is exercised the way a user would in Configure: a mission is
// created, a layer is added, and the map is opened to check that the layer and the NexSat tools are really there.
async function localSelfTest(code) {
  const wc = mainWin.webContents;
  const file = path.join(SMOKE_DIR, "results.json");
  let results = { ok: false, steps: [] };
  try { results = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* panel test wrote nothing */ }
  const shot = async (name) => { // a picture is evidence, not the test: a failed capture must not fail the step
    for (let i = 0; i < 4; i++) {
      try { fs.writeFileSync(path.join(SMOKE_DIR, name), (await wc.capturePage()).toPNG()); return; }
      catch (e) { await new Promise((r) => setTimeout(r, 1500)); }
    }
    log.warn("screenshot not taken:", name);
  };
  const wait = async (js, ms) => { for (let t = 0; t < ms; t += 500) { if (await wc.executeJavaScript(js).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 500)); } return false; };
  const t = await local.selfTest(stackInfo.missionsDir);
  const step = async (name, fn) => { try { t.steps.push({ name, ok: true, detail: (await fn()) || "" }); } catch (e) { t.steps.push({ name, ok: false, error: String(e.message || e) }); } };
  await step("local MMGIS: Configure page opens signed in", async () => {
    await wc.loadURL(stackInfo.url + "/configure");
    if (!(await wait(`document.body.innerText.includes(${JSON.stringify(t.mission)})`, 30000))) throw new Error("the new mission is not listed in Configure");
    await shot("11-configure.png");
  });
  await step("local MMGIS: new mission shows its layer on the map", async () => {
    await wc.loadURL(stackInfo.url + "/?mission=" + t.mission);
    if (!(await wait("!!(window.mmgisAPI && window.mmgisAPI.map && window.NX && window.NX.ready === true)", 60000))) throw new Error("the map did not start");
    await new Promise((r) => setTimeout(r, 2500));
    const n = await wc.executeJavaScript(`(function(){var n=0;window.mmgisAPI.map.eachLayer(function(l){if(l.feature&&l.feature.properties&&l.feature.properties.name==="Self test point")n++;});return n;})()`);
    if (!n) throw new Error("the layer's feature is not on the map");
    await shot("12-new-mission-map.png");
    return n + " feature on the map";
  });
  await step("local MMGIS: NexSat tools are MMGIS tools in the toolbar", async () => {
    const r = await wc.executeJavaScript(`(function(){var tc=window.ToolController_;var names=(tc&&tc.toolModuleNames)||[];tc.openTool&&tc.openTool("NexSatRaster");return names.join(",");})()`);
    if (!(await wait(`(function(){var p=document.querySelector("#toolPanel .nexsatToolHost #nx-panel");if(!p)return false;var b=p.getBoundingClientRect();return b.width>300&&b.height>300&&b.left>=0&&b.right<=window.innerWidth;})()`, 15000))) throw new Error("the tool did not open in the MMGIS tool panel (" + r + ")");
    await new Promise((res) => setTimeout(res, 1200));
    await shot("13-nexsat-tool.png");
    return r;
  });
  await step("NexSat map: branding, feeds and the Add layers tool", async () => {
    const home = localModule.HOME_MISSION;
    await wc.loadURL(stackInfo.url + "/?mission=" + home);
    if (!(await wait("!!(window.mmgisAPI && window.mmgisAPI.map && window.NX && window.NX.ready === true)", 60000))) throw new Error("the NexSat map did not start");
    if (!(await wait(`(function(){var n=0;window.mmgisAPI.map.eachLayer(function(l){if(l.feature&&l.feature.properties&&l.feature.properties.src)n++;});return n>300;})()`, 60000))) throw new Error("the India mines feed drew no features");
    const info = await wc.executeJavaScript(`(function(){var n=0;window.mmgisAPI.map.eachLayer(function(l){if(l.feature)n++;});
      return {title:document.title,logo:!!document.querySelector('img[src*="nexsat-logo"]'),text:document.body.innerText.slice(0,400),features:n};})()`);
    if (!/NexSat/.test(info.title)) throw new Error("page title is " + info.title);
    await wc.executeJavaScript(`window.ToolController_.openTool("NexSatFiles");0`);
    if (!(await wait(`!!document.querySelector("#toolPanel .nexsatToolHost #nx-tab-layers.active [data-add]")`, 20000))) throw new Error("the Add layers tool did not open");
    const name = "Earthquakes past day";
    await wc.executeJavaScript(`(function(){var c=window.NX.layers._catalogue,it;c.forEach(function(g){g.items.forEach(function(i){if(i.name.indexOf("past day")>0)it=i;});});return window.NX.layers.add(it.make());})()`);
    const cfg = await local.api("/api/configure/get?mission=" + home);
    const flat = []; (function walk(a) { for (const l of a) { flat.push(l); if (l.sublayers) walk(l.sublayers); } })(cfg.layers || []);
    const saved = flat.find((l) => l.name === name);
    if (!saved) throw new Error("the added layer was not saved in the mission");
    await new Promise((r) => setTimeout(r, 2500));
    await shot("14-nexsat-map-add-layers.png");
    await wc.executeJavaScript(`window.NX.layers.remove(${JSON.stringify(name)}, ${JSON.stringify(saved.uuid)})`);
    return `title "${info.title}", logo ${info.logo ? "shown" : "not found"}, ${info.features} features drawn, layer added, saved and removed`;
  });
  await step("local MMGIS: websocket connects", async () => {
    const ok = await wc.executeJavaScript(`new Promise(function(res){try{var w=new WebSocket(location.origin.replace("http","ws")+"/");w.onopen=function(){w.close();res(true)};w.onerror=function(){res(false)};setTimeout(function(){res(false)},8000)}catch(e){res(false)}})`);
    if (!ok) throw new Error("no websocket connection");
  });
  await t.cleanup().catch(() => {});
  results.steps = (results.steps || []).concat(t.steps);
  results.ok = results.steps.every((x) => x.ok);
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  return results.ok ? code || 0 : 1;
}

ipcMain.handle("smoke:done", (_e, code) => {
  const finish = (c) => setTimeout(() => app.exit(c || 0), 300);
  if (SMOKE_DIR && !accountArg && showing === "local" && stackInfo) localSelfTest(code).then(finish, (e) => { log.error("local self test failed:", e.message); finish(1); });
  else finish(code);
});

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
    if (process.argv.includes("--hosted-map") || process.argv.includes("--remote-map")) settings.map = "remote";
    if (process.argv.includes("--local-map")) settings.map = "local";
    const res = app.isPackaged ? process.resourcesPath : path.join(APP_DIR, "..");
    stack = stackModule.create({
      mmgisDir: app.isPackaged ? path.join(res, "mmgis") : path.join(APP_DIR, "..", ".."),
      pgDir: app.isPackaged ? path.join(res, "pgsql") : path.join(APP_DIR, "..", "vendor-bin", "pgsql"),
      dataDir: path.join(app.getPath("userData"), "local-mmgis"), log, secrets,
    });
    local = localModule.create({ fetcher: (u, o) => session.defaultSession.fetch(u, o), remoteFetch: (u) => net.fetch(u, { credentials: "omit" }),
      getBase: () => localOrigin(), getMissionsDir: () => stackInfo.missionsDir, getFeedBase: () => `http://127.0.0.1:${port}/nexsat-api/`, secrets, log });
    registerChannel();
    accessKey = loadKey();
    if (accessKey) {
      log.addSecret(accessKey);
      checkKey(accessKey).then((r) => { if (r.ok) account = r.account; send("key:changed", keyStatus()); });
    }
    auth = authModule.create(path.join(app.getPath("userData"), "account.bin"));
    auth.restore().then(async (s) => { if (s) { await adoptAccount(); send("key:changed", keyStatus()); } });
    server = createServer({ appDir: APP_DIR, getKey: () => accessKey, getBearer: () => auth.bearer(), allowOrigin: () => localOrigin() });
    port = await server.listen();
    log.info(`NexSat Desktop ${app.getVersion()} started; local server on 127.0.0.1:${port}`);
    const args = process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith("-") && a !== "." && fs.existsSync(a));
    pendingFiles.push(...args);
    createWindow();
  });

  app.on("window-all-closed", () => { if (server) server.close(); app.quit(); });
  app.on("will-quit", () => { try { if (stack) stack.stop(); } catch (e) { log.warn("local MMGIS did not stop cleanly:", e.message); } });
}
