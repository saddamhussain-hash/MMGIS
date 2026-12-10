// NexSat Desktop - the local MMGIS stack: a private PostgreSQL + PostGIS and the real MMGIS server, both bound to
// 127.0.0.1 and owned by this app. Nothing here changes MMGIS: the server is started with MMGIS's own scripts
// (scripts/init-db.js, then scripts/server.js) and configured only through its documented environment variables.
"use strict";

const fs = require("fs");
const net = require("net");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

// Folders of the MMGIS tree the server needs at run time. They stay read-only in the install folder and are linked
// into a working folder in the user's profile, so that the one folder MMGIS writes to (Missions) survives upgrades.
// API is copied, not linked: MMGIS writes its own log files inside it, and the install folder can be read-only
// (an install for all users in Program Files).
const COPIED = ["API"];
const LINKED = ["scripts", "build", "configure", "public", "views", "plugins", "blueprints", "spice",
  "adjacent-servers", "private", "docs", "node_modules"];

// A fixed port keeps the page's origin, and so MMGIS's saved preferences, the same from one start to the next.
function freePort(preferred) {
  const tryPort = (p) => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(p, "127.0.0.1", () => { const got = s.address().port; s.close(() => resolve(got)); });
  });
  return preferred ? tryPort(preferred).catch(() => tryPort(0)) : tryPort(0);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const token = (n) => crypto.randomBytes(n).toString("base64url");

function create({ mmgisDir, pgDir, dataDir, log, secrets }) {
  const pgData = path.join(dataDir, "pgdata");
  const workDir = path.join(dataDir, "mmgis");
  const logDir = path.join(dataDir, "logs");
  const bin = (name) => path.join(pgDir, "bin", name + ".exe");
  const state = { pg: null, server: null, port: 0, pgPort: 0, setupCode: null, stopping: false, phase: "idle" };
  let onPhase = () => {};

  function phase(p) { state.phase = p; log.info("local MMGIS:", p); try { onPhase(p); } catch { /* listener only */ } }

  function available() {
    return fs.existsSync(bin("postgres")) && fs.existsSync(path.join(mmgisDir, "scripts", "server.js")) &&
      fs.existsSync(path.join(mmgisDir, "build", "index.pug")) &&
      fs.existsSync(path.join(mmgisDir, "node_modules", "express"));
  }

  function secret(name, make) {
    let v = secrets.get(name);
    if (!v) { v = make(); secrets.set(name, v); }
    log.addSecret(v);
    return v;
  }

  // ---------------------------------------------------------------------------------------------- PostgreSQL
  function initCluster(dbPass) {
    if (fs.existsSync(path.join(pgData, "PG_VERSION"))) return;
    phase("creating the local database (first run)");
    fs.mkdirSync(dataDir, { recursive: true });
    const pw = path.join(dataDir, "init-" + token(6) + ".tmp");
    fs.writeFileSync(pw, dbPass, { mode: 0o600 });
    try {
      const r = spawnSync(bin("initdb"), ["-D", pgData, "-U", "mmgis", "-A", "scram-sha-256", "--pwfile=" + pw,
        "-E", "UTF8", "--locale=C"], { encoding: "utf8", windowsHide: true });
      if (r.status !== 0) throw new Error("initdb failed: " + String(r.stderr || r.stdout || r.error).slice(-400));
    } finally { fs.unlinkSync(pw); }
  }

  async function startPostgres() {
    // A previous run that was killed can leave its server behind; stop it so the data folder is free.
    if (fs.existsSync(path.join(pgData, "postmaster.pid")))
      spawnSync(bin("pg_ctl"), ["-D", pgData, "-m", "fast", "-w", "-t", "20", "stop"], { windowsHide: true });
    state.pgPort = await freePort(47832);
    fs.mkdirSync(logDir, { recursive: true });
    const out = fs.openSync(path.join(logDir, "postgres.log"), "a");
    state.pg = spawn(bin("postgres"), ["-D", pgData, "-p", String(state.pgPort), "-c", "listen_addresses=127.0.0.1",
      "-c", "max_connections=40", "-c", "shared_buffers=128MB"], { stdio: ["ignore", out, out], windowsHide: true });
    state.pg.on("exit", (code) => { if (!state.stopping) log.warn("PostgreSQL stopped unexpectedly, code", code); state.pg = null; });
    for (let i = 0; i < 120; i++) {
      const r = spawnSync(bin("pg_isready"), ["-h", "127.0.0.1", "-p", String(state.pgPort)], { windowsHide: true });
      if (r.status === 0) return;
      if (!state.pg) throw new Error("PostgreSQL did not start (see logs/postgres.log)");
      await sleep(500);
    }
    throw new Error("PostgreSQL did not become ready in time");
  }

  // ---------------------------------------------------------------------------------------------- MMGIS
  async function prepareWorkDir() {
    fs.mkdirSync(path.join(workDir, "Missions"), { recursive: true });
    for (const name of LINKED) {
      const target = path.join(mmgisDir, name), link = path.join(workDir, name);
      if (!fs.existsSync(target)) continue;
      let st = null;
      try { st = fs.lstatSync(link); } catch { /* not there yet */ }
      if (st && st.isSymbolicLink()) {
        if (fs.readlinkSync(link).replace(/[\\/]+$/, "").toLowerCase() === target.toLowerCase()) continue;
        fs.rmdirSync(link); // removes the link only, never what it points to
      } else if (st) continue; // a real folder someone put there: leave it alone
      // Windows can report "already exists" for a link it has just replaced; what counts is where the link points.
      const same = () => { try { return fs.readlinkSync(link).replace(/[\\/]+$/, "").toLowerCase() === target.toLowerCase(); } catch { return false; } };
      for (let i = 0; i < 5 && !same(); i++) {
        try { fs.symlinkSync(target, link, "junction"); }
        catch (e) { if (same()) break; try { fs.rmdirSync(link); } catch { /* gone */ } await new Promise((r) => setTimeout(r, 300)); if (i === 4) throw e; }
      }
    }
    for (const name of COPIED) {
      const target = path.join(mmgisDir, name), copy = path.join(workDir, name);
      let st = null;
      try { st = fs.lstatSync(copy); } catch { /* not there yet */ }
      if (st && st.isSymbolicLink()) fs.rmdirSync(copy); // the link an earlier version made; removes the link only
      // A fresh copy beside the old one, then a swap: overwriting in place fails on files Windows marks read-only.
      const fresh = copy + ".new", old = copy + ".old";
      const wipe = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* cleared next time */ } };
      const copyTree = (from, to) => {
        fs.mkdirSync(to, { recursive: true });
        for (const e of fs.readdirSync(from, { withFileTypes: true })) {
          const a = path.join(from, e.name), b = path.join(to, e.name);
          if (e.isDirectory()) { if (e.name !== "logs") copyTree(a, b); }
          else { fs.copyFileSync(a, b); try { fs.chmodSync(b, 0o666); } catch { /* stays as copied */ } }
        }
      };
      wipe(fresh); wipe(old);
      copyTree(target, fresh);
      const logs = path.join(copy, "logs");
      if (fs.existsSync(logs)) { try { fs.renameSync(logs, path.join(fresh, "logs")); } catch { /* new log folder below */ } }
      if (fs.existsSync(copy)) fs.renameSync(copy, old);
      fs.renameSync(fresh, copy);
      wipe(old);
      fs.mkdirSync(path.join(copy, "logs"), { recursive: true });
    }
    fs.copyFileSync(path.join(mmgisDir, "package.json"), path.join(workDir, "package.json"));
  }

  function env(dbPass) {
    state.setupCode = token(18);
    log.addSecret(state.setupCode);
    const e = { ...process.env };
    // MMGIS reads a retired AUTH variable as a fatal error; never pass one through from the user's environment.
    for (const k of ["AUTH", "NODE_OPTIONS", "ROOT_PATH", "MAIN_MISSION", "FORCE_CONFIG_PATH"]) delete e[k];
    return Object.assign(e, {
      ELECTRON_RUN_AS_NODE: "1", NODE_ENV: "production", PORT: String(state.port), HTTPS: "false",
      SITE_ACCESS: "public", AUTH_PROVIDERS: '["local"]', TRUST_PROXY: "false", HIDE_CONFIG: "false",
      SECRET: secret("mmgis-session-secret", () => token(36)), SETUP_CODE: state.setupCode,
      DB_HOST: "127.0.0.1", DB_PORT: String(state.pgPort), DB_NAME: "mmgis", DB_USER: "mmgis", DB_PASS: dbPass,
      WITH_STAC: "false", WITH_TIPG: "false", WITH_TITILER: "false", WITH_TITILER_PGSTAC: "false", WITH_VELOSERVER: "false",
      ENABLE_MMGIS_WEBSOCKETS: "true", ENABLE_CONFIG_WEBSOCKETS: "true", VERBOSE_LOGGING: "false",
      PGPASSWORD: dbPass, PGCONNECT_TIMEOUT: "10",
    });
  }

  // MMGIS finds its Missions folder both from the working folder and from the location of its own scripts. Keeping the
  // linked paths as they are (instead of resolving them into the install folder) makes both land in the working folder.
  function runNode(script, e, logName, wait) {
    const out = fs.openSync(path.join(logDir, logName), "a");
    const child = spawn(process.execPath, ["--preserve-symlinks", "--preserve-symlinks-main", path.join(workDir, "scripts", script)], { cwd: workDir, env: e, stdio: ["ignore", out, out], windowsHide: true });
    if (!wait) return child;
    return new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${script} exited with code ${code} (see logs/${logName})`))));
    });
  }

  async function waitHttp() {
    const url = `http://127.0.0.1:${state.port}/api/users/has`;
    for (let i = 0; i < 240; i++) {
      if (!state.server) throw new Error("the MMGIS server stopped while starting (see logs/mmgis-server.log)");
      try {
        const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        // The server listens before its tables exist; it is usable once this call can read them.
        if (r.ok && (await r.json()).status === "success") return;
      } catch { /* not listening yet */ }
      await sleep(500);
    }
    throw new Error("the MMGIS server did not answer in time");
  }

  async function start(listener) {
    if (listener) onPhase = listener;
    if (state.server) return info();
    if (!available()) throw new Error("the local MMGIS stack is not part of this build");
    state.stopping = false;
    const dbPass = secret("mmgis-db-password", () => token(24));
    initCluster(dbPass);
    phase("starting the database");
    await startPostgres();
    await prepareWorkDir();
    state.port = await freePort(47888);
    const e = env(dbPass);
    phase("preparing the MMGIS database");
    // MMGIS's init-db.js first connects to a database named after the user, so that database has to exist already.
    const made = spawnSync(bin("createdb"), ["-h", "127.0.0.1", "-p", String(state.pgPort), "-U", "mmgis", "-E", "UTF8", "mmgis"],
      { env: { ...process.env, PGPASSWORD: dbPass }, encoding: "utf8", windowsHide: true });
    if (made.status !== 0 && !/already exists/.test(String(made.stderr))) throw new Error("could not create the MMGIS database: " + String(made.stderr).slice(-300));
    await runNode("init-db.js", e, "mmgis-init-db.log", true);
    phase("starting the MMGIS server");
    state.server = runNode("server.js", e, "mmgis-server.log", false);
    state.server.on("exit", (code) => { if (!state.stopping) log.warn("MMGIS server stopped unexpectedly, code", code); state.server = null; });
    await waitHttp();
    phase("ready");
    return info();
  }

  function info() {
    return { url: `http://127.0.0.1:${state.port}`, port: state.port, setupCode: state.setupCode, logDir, missionsDir: path.join(workDir, "Missions") };
  }

  function stop() {
    state.stopping = true;
    if (state.server) { try { state.server.kill(); } catch { /* already gone */ } state.server = null; }
    if (state.pg || fs.existsSync(path.join(pgData, "postmaster.pid"))) {
      spawnSync(bin("pg_ctl"), ["-D", pgData, "-m", "fast", "-w", "-t", "20", "stop"], { windowsHide: true });
      state.pg = null;
    }
    state.phase = "idle";
  }

  return { available, start, stop, info, running: () => !!state.server, phase: () => state.phase };
}

module.exports = { create };
