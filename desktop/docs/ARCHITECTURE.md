# NexSat Desktop - architecture decision

## What MMGIS needs on a server

NASA-AMMOS MMGIS (Apache 2.0) is an Express 5 server plus a React/jQuery/Leaflet front end
built with webpack. The full server needs PostgreSQL with PostGIS (users, sessions, drawings,
geodatasets, mission configs in the database) and, for many raster features, a Python/GDAL side.
Bundling Postgres + PostGIS + a Python GDAL stack into a desktop installer would add several
hundred MB, a database service on the user's PC and a fragile first-run setup.

MMGIS has a supported single-mission mode: when the page global `FORCE_CONFIG_PATH` is set,
the client loads its mission configuration straight from that JSON URL
(`src/App.js` -> `LandingPage.init(null, false, FORCE_CONFIG_PATH)` -> `fetch(config)`),
and never asks the database for the mission list. The remaining `/api/*` calls (options,
drawings, websockets, login) fail soft in the client.

## Choice

Electron, with:

1. **MMGIS front end, unmodified source, production webpack build** (`npm run build` in
   `vendor/MMGIS`), copied into the app as `app/mmgis/`. Its `index.pug` is rendered once at
   build time into `index.html` with the page globals MMGIS expects, including
   `FORCE_CONFIG_PATH=/nexsat/mission/config.json` (a bundled Earth mission config).
2. **A small local HTTP server inside the Electron main process** (Node `http`, no Express,
   bound to 127.0.0.1 on a random port). It serves the MMGIS build, the bundled mission config,
   the NexSat extension files, stub responses for the MMGIS `/api/*` routes that need a
   database (no Postgres at all), and a host-allowlisted range-request proxy for cloud COGs and
   the NexSat API (CORS, and so the access key never sits in page URLs or logs).
3. **The NexSat panel** (plain JS in `app/ext/`), loaded after MMGIS and attached to MMGIS's
   own Leaflet map through `window.mmgisAPI.map`. It adds: GeoTIFF/COG viewer and analysis,
   STAC browser (Earth Search, Planetary Computer, NexSat), report/vector file viewer.
4. **GeoTIFF reading in the renderer with geotiff.js** (the same library MMGIS ships),
   reprojection with proj4 (full EPSG table bundled), so no GDAL sidecar is needed.
   Local files are read with HTTP range requests through the local server, so large COGs are
   read by overview/window, never loaded whole.
5. **Access key**: entered once, checked against `/api/account`, stored encrypted with
   Electron `safeStorage` (Windows DPAPI) in the user profile. It is held in the main process
   and added to NexSat requests by the proxy; logs print only a masked form.
6. **Installer**: electron-builder NSIS, per-user install, unsigned for now.

Rejected: running the full MMGIS server (needs Postgres/PostGIS and Node 26 at runtime);
Tauri (would still need a Node sidecar for MMGIS-style serving, and WebView2 PDF/COG handling
is less predictable than Chromium in Electron); a GDAL/rio-tiler Python sidecar (adds ~300 MB
and is not needed for display, statistics and indices at screen resolution).

## Limits of this design

- MMGIS features that need its database (Draw tool saving, collaboration, configure page,
  geodataset uploads, login) are switched off in the bundled config.
- Analysis runs at display resolution for statistics and histograms (overview levels of the
  COG); the pixel inspector reads full-resolution values.

## Hosted MMGIS (since 0.2.0)

RurTech already runs MMGIS at https://mmgis.rurtech.ai (MMGIS 5.2.18, Leaflet 1.5.1, with its own database and
missions), so the app now opens that site and adds the NexSat panel to it, instead of always using the bundled copy.

- **Panel injection.** The site's Content Security Policy only allows its own scripts, so the page cannot load the panel
  from the app. After each load the main process checks that the page is MMGIS (`window.mmgisglobal`), then adds the
  panel's CSS with `insertCSS` and its scripts with `executeJavaScript`. The libraries run with AMD/CommonJS hidden so
  each attaches to `window`, exactly as in the bundled page.
- **Reaching local services.** The page is https and its CSP limits connections, so it cannot use the local
  127.0.0.1 server directly. The app registers a private `nexsat://` scheme (secure, fetch, CORS, streaming, CSP
  bypass) that forwards to the local server: local files with Range requests, the allowlisted proxy and the NexSat
  API with the key. It answers only requests whose origin is the hosted site. The key still never reaches the page.
  The panel builds every local URL with `NX.u()`, which gives `nexsat://app/...` on the hosted page and `/...` offline.
- **Bridge.** The preload exposes `window.nexsatDesktop` only to the local server and the hosted origin.
- **Layout.** On the hosted page the MMGIS root narrows by the panel width while the panel is open, so the site's top
  bar, time bar and right-hand controls are not covered. RurSat's place search floats just under the top bar.
- **Fallback.** If the hosted page fails to load or is not MMGIS, the app loads the bundled MMGIS and tells the user
  why. The bundled copy stays in the installer for this and for offline work.
- **Known limit.** Opening MMGIS's Globe split while the panel is open places the globe behind the panel; close the
  panel (Ctrl+B) to use the globe.
