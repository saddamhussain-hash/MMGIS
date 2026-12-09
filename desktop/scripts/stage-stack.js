// Stages what the installer needs to run the full MMGIS on a PC:
//   stage/mmgis  - the built MMGIS tree (unmodified source, built with MMGIS's own `npm run build` and the Configure
//                  build) plus its production node_modules, the NexSat tool plugins, licences
//   stage/pgsql  - PostgreSQL 17 with PostGIS 3 (official Windows binaries, see docs/ARCHITECTURE.md), trimmed
// Run after `npm run build` in the MMGIS root and in configure/. Usage: node scripts/stage-stack.js [--skip-npm]
"use strict";
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const desktop = path.join(__dirname, "..");
const root = path.join(desktop, "..");
const stage = path.join(desktop, "stage");
const out = path.join(stage, "mmgis");
const skipNpm = process.argv.includes("--skip-npm");

function need(p, why) { if (!fs.existsSync(p)) throw new Error(`${p} is missing: ${why}`); }
function copy(rel, opts = {}) {
  const from = path.join(root, rel), to = path.join(out, rel);
  if (!fs.existsSync(from)) { if (opts.optional) return; throw new Error("missing " + from); }
  fs.cpSync(from, to, { recursive: true, filter: opts.filter });
  console.log("staged", rel);
}

need(path.join(root, "build", "index.pug"), "run `npm run build` in the MMGIS root first");
need(path.join(root, "configure", "build", "index.pug"), "run `npm ci && npm run build` in configure/ first");
need(path.join(root, "plugins", "nexsat", "tools"), "copy desktop/mmgis-plugin/nexsat to plugins/nexsat and rebuild");
need(path.join(desktop, "vendor-bin", "pgsql", "bin", "postgres.exe"), "unpack PostgreSQL and PostGIS into vendor-bin/pgsql");

// Keep node_modules from an earlier staging run when the lockfile has not changed: it is the slow part.
const lock = fs.readFileSync(path.join(root, "package-lock.json"));
const keepModules = skipNpm || (fs.existsSync(path.join(out, "package-lock.json")) && fs.existsSync(path.join(out, "node_modules", "express")) &&
  Buffer.compare(lock, fs.readFileSync(path.join(out, "package-lock.json"))) === 0);
fs.mkdirSync(out, { recursive: true });
for (const name of fs.readdirSync(out)) {
  if (name === "node_modules" && keepModules) continue;
  fs.rmSync(path.join(out, name), { recursive: true, force: true });
}

for (const f of ["package.json", "package-lock.json", "LICENSE", "NOTICE", "README.md"]) copy(f, { optional: f === "NOTICE" });
for (const d of ["API", "scripts", "build", "public", "views", "plugins", "blueprints", "spice", "private"]) copy(d, { filter: (p) => !/[\\/]logs[\\/]/.test(p) });
copy("adjacent-servers", { filter: (p) => !/[\\/](__pycache__|\.venv|venv)([\\/]|$)/.test(p) });
copy(path.join("configure", "build"));
copy(path.join("configure", "public"));
copy(path.join("configure", "package.json"));
copy(path.join("docs", "mmgis-openapi.json"));
fs.mkdirSync(path.join(out, "Missions"), { recursive: true });

if (!keepModules) {
  console.log("installing MMGIS production dependencies (npm ci --omit=dev) ...");
  execSync("npm ci --omit=dev --ignore-scripts --no-audit --no-fund", { cwd: out, stdio: "inherit" });
}
need(path.join(out, "node_modules", "@img", "sharp-win32-x64"), "sharp's Windows binary was not installed");
// electron-builder leaves a folder named node_modules out of an extra resource, unless that folder is itself listed as
// one. package.json therefore lists stage/mmgis/node_modules as its own extra resource.

// PostgreSQL + PostGIS: drop what a private, local-only database does not use.
const pgFrom = path.join(desktop, "vendor-bin", "pgsql"), pgTo = path.join(stage, "pgsql");
fs.rmSync(pgTo, { recursive: true, force: true });
const dropDirs = /^(pgAdmin 4|doc|include|StackBuilder|symbols|installer|scripts|debug_symbols)$/i;
fs.cpSync(pgFrom, pgTo, { recursive: true, filter: (p) => {
  const rel = path.relative(pgFrom, p);
  if (!rel) return true;
  const top = rel.split(path.sep)[0];
  if (dropDirs.test(top)) return false;
  if (/\.(lib|pdb|a)$/i.test(p)) return false;
  if (/^share[\\/](doc|man|locale)([\\/]|$)/i.test(rel)) return false;
  return true;
} });
console.log("staged pgsql");

function size(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    n += e.isDirectory() ? size(p) : fs.statSync(p).size;
  }
  return n;
}
console.log(`stage/mmgis ${(size(out) / 1048576).toFixed(0)} MB, stage/pgsql ${(size(pgTo) / 1048576).toFixed(0)} MB`);
