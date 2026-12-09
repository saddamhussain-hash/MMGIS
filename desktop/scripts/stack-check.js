// Starts the local MMGIS stack outside Electron (plain Node) in a throwaway data folder and walks the first-run path:
// database, MMGIS server, first admin, sign-in, Reference Mission, a new mission with a layer. For developers:
//   node scripts/stack-check.js [dataDir]
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { create } = require("../app/stack");

const root = path.join(__dirname, "..", "..");
const dataDir = process.argv[2] || path.join(os.tmpdir(), "nexsat-stack-check");
const mem = {};
const log = { info: (...a) => console.log("[info]", ...a), warn: (...a) => console.log("[warn]", ...a), addSecret() {} };
const stack = create({ mmgisDir: root, pgDir: path.join(__dirname, "..", "vendor-bin", "pgsql"), dataDir, log,
  secrets: { get: (k) => mem[k] || (fs.existsSync(path.join(dataDir, k)) ? fs.readFileSync(path.join(dataDir, k), "utf8") : ""),
    set: (k, v) => { mem[k] = v; fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(path.join(dataDir, k), v); } } });

const jar = {};
async function call(base, p, body, method) {
  const headers = { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ") };
  if (body) headers["Content-Type"] = "application/json";
  const r = await fetch(base + p, { method: method || (body ? "POST" : "GET"), headers, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  for (const c of r.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar[kv.slice(0, i)] = kv.slice(i + 1); }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, json, text };
}

(async () => {
  const t0 = Date.now();
  const info = await stack.start();
  console.log("started in", Math.round((Date.now() - t0) / 1000), "s at", info.url);
  const base = info.url;
  const has = await call(base, "/api/users/has", {});
  console.log("has admin:", has.json);
  const password = "Nx-" + crypto.randomBytes(12).toString("base64url") + "9a!";
  if (!has.json.has) console.log("first_signup:", (await call(base, "/api/users/first_signup", { username: "admin", password, setup_code: info.setupCode })).json);
  mem.pw = mem.pw || password;
  const login = await call(base, "/api/users/login", { username: "admin", password });
  console.log("login:", login.json && login.json.status, "cookies:", Object.keys(jar).join(","));
  console.log("configure page:", (await call(base, "/configure")).status);
  console.log("reference mission:", JSON.stringify((await call(base, "/api/configure/add", { setupReferenceMission: true })).json).slice(0, 200));
  console.log("add mission:", JSON.stringify((await call(base, "/api/configure/add", { mission: "StackCheck", makedir: true })).json).slice(0, 200));
  console.log("missions:", JSON.stringify((await call(base, "/api/configure/missions")).json));
  const cfg = await call(base, "/api/configure/get?mission=Reference-Mission");
  console.log("reference tools:", cfg.json && (cfg.json.tools || []).map((t) => t.name).join(","));
  console.log("map page:", (await call(base, "/?mission=Reference-Mission")).status, "toolConfigs:", (await call(base, "/configure/public/toolConfigs.json")).status);
  stack.stop();
  console.log("stopped");
})().catch((e) => { console.error("FAILED:", e.message); stack.stop(); process.exit(1); });
