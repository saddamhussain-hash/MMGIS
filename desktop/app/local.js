// NexSat Desktop - first-run set-up and admin helpers for the local MMGIS server. Everything here goes through MMGIS's
// own HTTP API (the routes its Configure page uses), with the app window's session, so the window ends up signed in.
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const HOME_MISSION = "NexSat"; // the branded map the app opens on
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><radialGradient id="g" cx="35%" cy="35%" r="70%">` +
  `<stop offset="0" stop-color="#7dd3fc"/><stop offset=".6" stop-color="#0369a1"/><stop offset="1" stop-color="#082f49"/></radialGradient></defs>` +
  `<circle cx="32" cy="32" r="17" fill="url(#g)"/><ellipse cx="32" cy="32" rx="29" ry="10" fill="none" stroke="#38bdf8" stroke-width="2.5" transform="rotate(-28 32 32)"/>` +
  `<circle cx="56.5" cy="18.5" r="3.5" fill="#e0f2fe"/></svg>`;

const NEXSAT_TOOLS = [
  { name: "NexSatFiles", icon: "folder-open-outline", js: "NexSatFilesTool" },
  { name: "NexSatRaster", icon: "image-filter-hdr", js: "NexSatRasterTool" },
  { name: "NexSatCatalogue", icon: "satellite-variant", js: "NexSatCatalogueTool" },
  { name: "NexSatServer", icon: "server-network", js: "NexSatServerTool" },
];

function create({ fetcher, remoteFetch, getBase, getMissionsDir, getFeedBase, secrets, log }) {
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

  // The NexSat map: an ordinary MMGIS mission carrying NexSat's name, logo and colours, a basemap, and a first set of
  // feeds. Everything in it can be changed in Configure, and more feeds are added from the Add layers tool.
  const id = () => crypto.randomUUID();
  const tileLayer = (name, url, visible, maxNative) => ({ name, type: "tile", url, tileformat: "wmts", visibility: visible, initialOpacity: 1,
    minZoom: 0, maxNativeZoom: maxNative, maxZoom: 22, controlled: false, description: "", uuid: id(), style: { brightness: 1, contrast: 1, saturation: 1, blend: "none" } });
  const vectorLayer = (name, url, visible, color, radius, search) => ({ name, type: "vector", url, visibility: visible, initialOpacity: 1, controlled: false,
    description: "", uuid: id(), variables: search ? { search } : {},
    style: { className: name.toLowerCase().replace(/[^a-z0-9]/g, ""), strokeColor: "#0b1220", strokeWeight: 1, fillColor: color, fillOpacity: 0.85, radius } });
  const header = (name, sublayers) => ({ name, type: "header", description: "", controlled: false, uuid: id(), expanded: true, sublayers });

  // Land outline from Natural Earth (public domain), kept in the map's own folder so the map is not empty offline.
  // Land only: no political borders are drawn.
  const LAND = "Land outline (Natural Earth, offline)";
  const landLayer = () => { const l = vectorLayer(LAND, "Layers/natural-earth-land.geojson", true, "#0b1220", 0); l.style.strokeColor = "#7dd3fc"; l.style.fillOpacity = 0; return l; };
  function writeLand(dir) {
    try {
      const to = path.join(dir, HOME_MISSION, "Layers");
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(path.join(__dirname, "data", "natural-earth-land.geojson"), path.join(to, "natural-earth-land.geojson"));
      return true;
    } catch (e) { log.warn("Natural Earth land layer not written:", e.message); return false; }
  }

  async function createHome(missionsDir) {
    const made = await api("/api/configure/add", { mission: HOME_MISSION, makedir: true });
    if (made.status !== "success") return false;
    const cfg = await api("/api/configure/get?mission=" + HOME_MISSION);
    if (!cfg || !Array.isArray(cfg.layers)) return false;
    const dir = missionsDir || getMissionsDir();
    try { fs.writeFileSync(path.join(dir, HOME_MISSION, "nexsat-logo.svg"), LOGO); } catch (e) { log.warn("NexSat logo not written:", e.message); }
    const land = writeLand(dir);
    cfg.msv = { ...(cfg.msv || {}), mission: HOME_MISSION, site: "NexSat", view: ["22.5", "80", "5"], mapscale: "" };
    cfg.look = { ...(cfg.look || {}), pagename: "NexSat", missionname: "NexSat", missionsubtitle: "Satellite intelligence",
      logourl: `Missions/${HOME_MISSION}/nexsat-logo.svg`, helpurl: "https://aibhoomi.rurtech.ai/nexsat/",
      topbar: true, toolbar: true, scalebar: true, coordinates: true, zoomcontrol: true, graticule: false, miscellaneous: true,
      swap: true, copylink: true, screenshot: true, fullscreen: true, help: true, showAttributionsOnMap: true,
      bodycolor: "#0b1220", topbarcolor: "#0b1220", toolbarcolor: "#0f172a", mapcolor: "#0b1220",
      aboutModalContent: "**NexSat Desktop**: satellite intelligence on your desktop.\n\nSatellite-derived values are estimates.\n\n" +
        "Built on MMGIS by NASA-AMMOS (Apache License 2.0). Not affiliated with or endorsed by NASA or JPL." };
    const feed = (p) => getFeedBase() + p;
    cfg.layers = [
      header("NexSat feeds", [
        vectorLayer("India official mines", feed("api/mines/india/points"), true, "#f59e0b", 6, "(name)"),
        vectorLayer("Earthquakes past week", "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson", true, "#facc15", 6, "(title)"),
        vectorLayer("Tropical cyclones", feed("api/ocean/cyclones"), false, "#a78bfa", 9),
        vectorLayer("World mine atlas", feed("api/mines/points"), false, "#fb7185", 4, "(n) (c)"),
      ]),
      header("Basemaps", [
        ...(land ? [landLayer()] : []),
        tileLayer("Blue Marble with relief (NASA)", "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg", true, 8),
        tileLayer("Earth at night (NASA)", "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_CityLights_2012/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg", false, 8),
      ]),
    ];
    const wanted = [{ name: "Layers", icon: "layers", js: "LayersTool", variables: { expanded: true } }, { name: "Legend", icon: "map-legend", js: "LegendTool" },
      { name: "Info", icon: "information-variant", js: "InfoTool" }, { name: "Measure", icon: "ruler", js: "MeasureTool" }, { name: "Draw", icon: "lead-pencil", js: "DrawTool" }];
    const have = new Set((cfg.tools || []).map((t) => t.name));
    cfg.tools = [...(cfg.tools || []), ...wanted.filter((t) => !have.has(t.name)).map((t) => ({ ...t, on: true }))];
    const up = await api("/api/configure/upsert", { mission: HOME_MISSION, config: JSON.stringify(cfg) });
    if (up.status !== "success") { log.warn("NexSat map configuration refused:", up.message); return false; }
    return enableNexSatTools(HOME_MISSION);
  }

  // Background maps must be licence-clean for commercial use. Take out any basemap from a provider that is not (an
  // earlier build added some), and make sure the NASA basemap is there and showing.
  const NOT_ALLOWED = /cartocdn\.com|tile\.openstreetmap\.org|arcgisonline\.com|opentopomap\.org/;
  async function repairHome() {
    const cfg = await api("/api/configure/get?mission=" + HOME_MISSION);
    if (!cfg || !Array.isArray(cfg.layers)) return;
    let removed = 0, hasNasa = false, group = null, hasLand = false;
    const stale = /^nexsat:\/\/app\/nexsat-api\/|^http:\/\/127\.0\.0\.1:\d+\/nexsat-api\//; // feed addresses follow the app's local port
    (function walk(list) {
      for (let i = list.length - 1; i >= 0; i--) {
        const l = list[i];
        if (l.sublayers) { if (l.name === "Basemaps") group = l; walk(l.sublayers); }
        else if (NOT_ALLOWED.test(String(l.url))) { list.splice(i, 1); removed++; }
        else if (/BlueMarble/.test(String(l.url))) hasNasa = true;
        else if (l.name === LAND) hasLand = true;
        else if (stale.test(String(l.url)) && !String(l.url).startsWith(getFeedBase())) { l.url = String(l.url).replace(stale, getFeedBase()); removed++; }
      }
    })(cfg.layers);
    if (!hasLand && writeLand(getMissionsDir())) { if (group) group.sublayers.unshift(landLayer()); else cfg.layers.push(landLayer()); removed++; }
    if (!removed) return;
    if (!hasNasa) {
      const nasa = tileLayer("Blue Marble with relief (NASA)", "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg", true, 8);
      if (group) group.sublayers.push(nasa); else cfg.layers.push(nasa);
    }
    await api("/api/configure/upsert", { mission: HOME_MISSION, config: JSON.stringify(cfg) });
    log.info("NexSat map: basemaps updated,", removed, "change(s)");
  }

  // First run: create the site admin with a generated password (kept encrypted on this PC), sign the window in, and
  // create the NexSat map. Later runs only sign in.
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
      if (list.status === "success" && !list.missions.includes(HOME_MISSION)) {
        if (await createHome()) out.created.push(HOME_MISSION);
        else log.warn("local MMGIS: the NexSat map was not created");
      } else if (list.status === "success") { await repairHome(); await enableNexSatTools(HOME_MISSION); }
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

module.exports = { create, NEXSAT_TOOLS, HOME_MISSION };
