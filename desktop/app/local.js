// NexSat Desktop - first-run set-up and admin helpers for the local MMGIS server. Everything here goes through MMGIS's
// own HTTP API (the routes its Configure page uses), with the app window's session, so the window ends up signed in.
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const NEXSAT_TOOLS = [
  { name: "NexSatFiles", icon: "folder-open-outline", js: "NexSatFilesTool" },
  { name: "NexSatRaster", icon: "image-filter-hdr", js: "NexSatRasterTool" },
  { name: "NexSatCatalogue", icon: "satellite-variant", js: "NexSatCatalogueTool" },
  { name: "NexSatServer", icon: "server-network", js: "NexSatServerTool" },
];

function create({ fetcher, remoteFetch, getBase, secrets, log }) {
  async function api(p, body) {
    const r = await fetcher(getBase() + p, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    try { return JSON.parse(text); } catch { return { status: r.ok ? "success" : "failure", message: text.slice(0, 200) }; }
  }

  function admin() {
    try { return JSON.parse(secrets.get("mmgis-admin") || "null"); } catch { return null; }
  }

  // MMGIS accepts a mission's tools as a list in its configuration; this is what Configure > Tools writes.
  async function enableNexSatTools(mission) {
    const cfg = await api("/api/configure/get?mission=" + encodeURIComponent(mission));
    if (!cfg || !Array.isArray(cfg.tools)) return false;
    const have = new Set(cfg.tools.map((t) => t.name));
    const add = NEXSAT_TOOLS.filter((t) => !have.has(t.name)).map((t) => ({ ...t, on: true }));
    if (!add.length) return true;
    cfg.tools.push(...add);
    const r = await api("/api/configure/upsert", { mission, config: JSON.stringify(cfg) });
    return r.status === "success";
  }

  // First run: create the site admin with a generated password (kept encrypted on this PC), sign the window in, and
  // create MMGIS's own Reference Mission so the map is not empty. Later runs only sign in.
  async function bootstrap(setupCode) {
    const out = { signedIn: false, created: [] };
    const has = await api("/api/users/has", {});
    if (has.status !== "success") throw new Error("the MMGIS server did not report its accounts");
    if (!has.has) {
      const cred = { username: "admin", password: "Nx-" + crypto.randomBytes(15).toString("base64url") + "7a!" };
      log.addSecret(cred.password);
      const r = await api("/api/users/first_signup", { ...cred, setup_code: setupCode });
      if (r.status !== "success") throw new Error("could not create the local admin: " + (r.message || "refused"));
      secrets.set("mmgis-admin", JSON.stringify(cred));
      log.info("local MMGIS: site admin created");
    }
    const cred = admin();
    if (cred) {
      log.addSecret(cred.password);
      const r = await api("/api/users/login", { username: cred.username, password: cred.password });
      out.signedIn = r.status === "success";
      if (!out.signedIn) log.warn("local MMGIS: automatic admin sign-in was refused");
    }
    if (out.signedIn) {
      const list = await api("/api/configure/missions");
      if (list.status === "success" && !list.missions.length) {
        const r = await api("/api/configure/add", { setupReferenceMission: true });
        if (r.status === "success") { out.created.push(r.mission); await enableNexSatTools(r.mission); }
        else log.warn("local MMGIS: Reference Mission was not created:", r.message);
      }
    }
    return out;
  }

  async function missions() {
    const r = await api("/api/configure/missions");
    return r.status === "success" ? r.missions : [];
  }

  // Copy a mission's configuration from a remote MMGIS into the local one. Only what that server shows to a visitor.
  async function remoteMissions(origin) {
    const r = await remoteFetch(origin + "/api/configure/missions");
    const j = await r.json();
    if (j.status !== "success") throw new Error(j.message || "the server did not list its missions");
    return j.missions;
  }
  async function importMission(origin, name) {
    const r = await remoteFetch(origin + "/api/configure/get?mission=" + encodeURIComponent(name));
    const cfg = await r.json();
    if (!cfg || cfg.status === "failure" || !Array.isArray(cfg.layers)) throw new Error((cfg && cfg.message) || "the server did not return that mission");
    const existing = await missions();
    let local = name.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^(\d)/, "M$1");
    if (existing.includes(local)) local += "-imported";
    const made = await api("/api/configure/add", { mission: local, makedir: true });
    if (made.status !== "success") throw new Error(made.message || "the local server refused the mission");
    const up = await api("/api/configure/upsert", { mission: local, config: JSON.stringify(cfg) });
    if (up.status !== "success") throw new Error(up.message || "the configuration was not accepted");
    return local;
  }

  // Self test of the things a user does in Configure: make a mission, add a layer, and read both back.
  async function selfTest(missionsDir) {
    const steps = [];
    const step = async (name, fn) => {
      try { const detail = await fn(); steps.push({ name, ok: true, detail: detail || "" }); }
      catch (e) { steps.push({ name, ok: false, error: String(e.message || e) }); }
    };
    const mission = "SelfTest";
    await step("local MMGIS: admin session can list missions", async () => {
      const m = await missions();
      return m.join(", ") || "none yet";
    });
    await step("local MMGIS: create a mission", async () => {
      if ((await missions()).includes(mission)) await api("/api/configure/destroy", { mission });
      const r = await api("/api/configure/add", { mission, makedir: true });
      if (r.status !== "success") throw new Error(r.message || "refused");
      if (!fs.existsSync(path.join(missionsDir, mission, "Layers"))) throw new Error("mission folder was not created");
    });
    await step("local MMGIS: add a layer to the mission", async () => {
      const fc = { type: "FeatureCollection", features: [
        { type: "Feature", properties: { name: "Self test point" }, geometry: { type: "Point", coordinates: [77.59, 12.97] } }] };
      fs.writeFileSync(path.join(missionsDir, mission, "Layers", "selftest.geojson"), JSON.stringify(fc));
      const cfg = await api("/api/configure/get?mission=" + mission);
      if (!Array.isArray(cfg.layers)) throw new Error("configuration not readable");
      cfg.msv = { ...(cfg.msv || {}), view: ["12.97", "77.59", "9"] };
      cfg.layers.push({ name: "Self Test Layer", type: "vector", url: "Layers/selftest.geojson", initialOpacity: 1, visibility: true,
        style: { className: "selftest", strokeColor: "#ffffff", strokeWeight: 2, fillColor: "#38bdf8", fillOpacity: 0.9, radius: 9 },
        description: "", controlled: false, uuid: crypto.randomUUID(), variables: {} });
      const r = await api("/api/configure/upsert", { mission, config: JSON.stringify(cfg) });
      if (r.status !== "success") throw new Error(r.message || "refused");
      if (!(await enableNexSatTools(mission))) throw new Error("NexSat tools could not be switched on");
      const back = await api("/api/configure/get?mission=" + mission);
      if (!back.layers.some((l) => l.name === "Self Test Layer")) throw new Error("layer missing after saving");
      return back.tools.map((t) => t.name).join(", ");
    });
    return { mission, steps, cleanup: () => api("/api/configure/destroy", { mission }) };
  }

  return { api, admin, bootstrap, missions, enableNexSatTools, remoteMissions, importMission, selfTest };
}

module.exports = { create, NEXSAT_TOOLS };
