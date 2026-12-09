// Copies the browser builds of third-party libraries into app/ext/vendor and their licences into app/licences.
"use strict";
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const nm = (p) => path.join(root, "node_modules", p);
const vendor = path.join(root, "app", "ext", "vendor");
const lic = path.join(root, "app", "licences");
fs.mkdirSync(vendor, { recursive: true });
fs.mkdirSync(lic, { recursive: true });

const libs = [
  ["geotiff/dist-browser/geotiff.js", "geotiff.js", "geotiff"],
  ["proj4/dist/proj4.js", "proj4.js", "proj4"],
  ["papaparse/papaparse.min.js", "papaparse.min.js", "papaparse"],
  ["@tmcw/togeojson/dist/togeojson.umd.js", "togeojson.umd.js", "@tmcw/togeojson"],
];
for (const [src, dst, pkg] of libs) {
  fs.copyFileSync(nm(src), path.join(vendor, dst));
  const dir = nm(pkg);
  const lf = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  const ver = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version;
  if (lf) fs.copyFileSync(path.join(dir, lf), path.join(lic, `${pkg.replace(/[@/]/g, "_")}-${ver}-LICENSE.txt`));
}

// EPSG table (CC0) as a lazily used global, so any GeoTIFF projection can be reprojected offline.
const defs = JSON.parse(fs.readFileSync(nm("proj4js-definitions/proj4js-definitions.json"), "utf8"));
fs.writeFileSync(path.join(vendor, "epsg.js"), "window.NEXSAT_EPSG=" + JSON.stringify(Object.fromEntries(defs)) + ";\n");
fs.copyFileSync(nm("proj4js-definitions/LICENSE"), path.join(lic, "proj4js-definitions-LICENSE.txt"));

// Licences of the bundled database (PostgreSQL, PostGIS and the libraries in its bundle).
for (const f of fs.readdirSync(path.join(root, "third-party-licences"))) fs.copyFileSync(path.join(root, "third-party-licences", f), path.join(lic, f));

// MMGIS licence and NOTICE travel with the app.
// Inside the MMGIS fork the licence files are at the fork root; outside it, in vendor/MMGIS.
const forkRoot = path.join(root, "..");
const isFork = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(forkRoot, "package.json"), "utf8")).name === "mmgis"; } catch { return false; }
})();
const mm = isFork ? forkRoot : path.join(root, "vendor", "MMGIS");
if (!fs.existsSync(path.join(mm, "LICENSE"))) throw new Error("MMGIS LICENSE not found in " + mm + "; it must ship with the app");
{
  for (const f of ["LICENSE", "NOTICE", "ATTRIBUTIONS.md"]) {
    if (fs.existsSync(path.join(mm, f))) fs.copyFileSync(path.join(mm, f), path.join(lic, `MMGIS-${f}${f.includes(".") ? "" : ".txt"}`));
  }
}
console.log("vendor libraries, EPSG table and licences copied:", fs.readdirSync(vendor).join(", "));
