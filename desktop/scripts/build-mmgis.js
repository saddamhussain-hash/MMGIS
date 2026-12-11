// Builds the NASA-AMMOS MMGIS front end (unmodified: the fork root, or vendor/MMGIS outside the fork) and installs it into app/mmgis,
// rendering MMGIS's index.pug once with the page globals it expects, in single-mission mode (FORCE_CONFIG_PATH),
// so it runs without the MMGIS server or its PostgreSQL database.
//   node scripts/build-mmgis.js          (uses an existing MMGIS build/ if present)
//   node scripts/build-mmgis.js --rebuild (runs `node scripts/build.js` in MMGIS first)
"use strict";
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const root = path.join(__dirname, "..");
// Inside the MMGIS fork (this folder is desktop/ at the fork's root) build the fork's own MMGIS source;
// otherwise fall back to a separate clone in vendor/MMGIS.
const forkRoot = path.join(root, "..");
const isFork = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(forkRoot, "package.json"), "utf8")).name === "mmgis"; } catch { return false; }
})();
const mm = isFork ? forkRoot : path.join(root, "vendor", "MMGIS");
const out = path.join(root, "app", "mmgis");

if (!fs.existsSync(mm)) {
  console.log("Cloning MMGIS...");
  fs.mkdirSync(path.dirname(mm), { recursive: true });
  execSync("git clone --depth 1 https://github.com/NASA-AMMOS/MMGIS.git", { cwd: path.dirname(mm), stdio: "inherit" });
}
if (!fs.existsSync(path.join(mm, "node_modules"))) {
  console.log("Installing MMGIS dependencies (several minutes)...");
  execSync("npm ci --no-audit --no-fund --ignore-scripts", { cwd: mm, stdio: "inherit" });
}
if (process.argv.includes("--rebuild") || !fs.existsSync(path.join(mm, "build", "index.pug"))) {
  console.log("Building the MMGIS front end (webpack, several minutes)...");
  execSync("node scripts/build.js", { cwd: mm, stdio: "inherit", env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=8192" } });
}

const pug = require(path.join(mm, "node_modules", "pug"));
const version = JSON.parse(fs.readFileSync(path.join(mm, "package.json"), "utf8")).version;
let commit = "";
try { commit = execSync("git -c safe.directory=* rev-parse --short HEAD", { cwd: mm }).toString().trim(); } catch { /* not a git checkout */ }

const html = pug.renderFile(path.join(mm, "build", "index.pug"), {
  user: "guest", role: "guest", groups: "[]", LOGIN_PROVIDER: "", LOGIN_PER_REQUEST: "false", LOGOUT_URL: "",
  PROXY_STATUS_URL: "", PROXY_LOGOUT_URL: "", PROXY_LOGIN_URL: "", PROXY_REFRESH_URL: "",
  SITE_ACCESS: "public", SELF_SIGNUP: "false", AUTH_PROVIDERS: "", NODE_ENV: "production", VERSION: version,
  FORCE_CONFIG_PATH: "nexsat/mission/config.json", CLEARANCE_NUMBER: "", LINK_PREVIEW_TITLE: "NexSat Desktop",
  LINK_PREVIEW_DESCRIPTION: "NexSat Desktop", ENABLE_MMGIS_WEBSOCKETS: "false", MAIN_MISSION: "NexSat", IS_DOCKER: "",
  SKIP_CLIENT_INITIAL_LOGIN: "true", THIRD_PARTY_COOKIES: "", PORT: "", ROOT_PATH: "", WEBSOCKET_ROOT_PATH: "",
  HOSTS: "{}", WITH_TITILER: "false", LANDING_THEME: "dark", LANDING_LOGO_URL: "nexsat/ext/img/icon.png",
});

// The NexSat panel loads after MMGIS and attaches to its Leaflet map.
const ext = `
<link rel="stylesheet" href="nexsat/ext/nexsat.css">
<script src="nexsat/ext/vendor/geotiff.js"></script>
<script src="nexsat/ext/vendor/proj4.js"></script>
<script src="nexsat/ext/vendor/epsg.js"></script>
<script src="nexsat/ext/vendor/papaparse.min.js"></script>
<script src="nexsat/ext/vendor/togeojson.umd.js"></script>
<script src="nexsat/ext/core.js"></script>
<script src="nexsat/ext/raster.js"></script>
<script src="nexsat/ext/stac.js"></script>
<script src="nexsat/ext/vector.js"></script>
<script src="nexsat/ext/tools.js"></script>
<script src="nexsat/ext/layers.js"></script>
<script src="nexsat/ext/account.js"></script>
<script src="nexsat/ext/smoke.js"></script>
`;
const page = html.replace("</body>", ext + "</body>");

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "index.html"), page);
const skip = new Set(["index.pug", "index.html", "ffmpeg", "docs"]);
const copyDir = (src, dst, skipTop) => {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipTop && skipTop.has(e.name)) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else if (!e.name.endsWith(".map")) fs.copyFileSync(s, d);
  }
};
copyDir(path.join(mm, "build"), path.join(out, "build"), skip);
copyDir(path.join(mm, "public"), path.join(out, "public"), new Set(["ffmpeg", "docs", "index.html"]));
fs.writeFileSync(path.join(out, "MMGIS_VERSION.txt"), `${version}${commit ? " (" + commit + ")" : ""}\n`);
for (const f of ["LICENSE", "NOTICE"]) fs.copyFileSync(path.join(mm, f), path.join(out, f + ".txt"));
console.log(`MMGIS ${version} installed into app/mmgis`);
