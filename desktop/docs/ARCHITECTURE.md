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

## Link to the NexSat server and GPU (since 0.3.0)

The heavy work (Segment Anything, 5 m enhancement, radar ship detection, plume retrievals, mosaics, the agent) runs on
the NexSat server and its GPU; the desktop app is a client of the same API the web platform uses.

- **Sign-in.** Most of those endpoints require `Authorization: Bearer <Cognito ID token>`; the access key alone only
  covers search, tiles, clips and field analysis. `app/auth.js` signs in against the same Cognito user pool as the web
  platform (public client id, `USER_PASSWORD_AUTH`), keeps the ID token in memory, refreshes it, and stores only the
  refresh token, encrypted with DPAPI. After sign-in it calls `/api/me` and adopts the user's personal access key.
- **Where the token lives.** Only in the main process. The local server adds the bearer header and `?key=` to
  `/nexsat-api/*` requests, and sends the token only to the NexSat host (never to a redirect target). The page, including
  the hosted MMGIS page, never sees the password, token or key. NexSat API calls get a 10 minute timeout.
- **Results on the map.** The server returns pictures with four lon/lat corners of a UTM grid. `tools.js` resamples each
  picture onto a north-up Web Mercator canvas (affine from three corners) so it is not skewed, then adds it as a layer.
  Result GeoTIFFs are downloaded through the app and opened in the Raster tab.
- **Honesty rules.** Tool output is only what the server returned; errors show the server's message or "unavailable".
  Areas, counts and emission rates are labelled as estimates.
- **Not in the desktop app yet.** Mine atlas and environment checks, sea routes and the ocean forecast layers, NISAR,
  live layers (earthquakes, fires, flights, ships), high-resolution ordering, saved areas and sign-up / password reset.
  The agent says so when it proposes one of these.

## The full MMGIS inside the app (since 0.4.0)

From 0.4.0 the app no longer shows only the MMGIS front end. It runs the complete MMGIS on the PC, from the same
artefacts an MMGIS server is built from, so it is administered the same way: the Configure page, missions in the
database, layers, tools, Draw, geodatasets, users and websockets. The sections above describe the earlier designs; the
"basic offline map" they describe is now only the last-resort fallback.

### What runs

| Part | What it is | Where it comes from |
|---|---|---|
| MMGIS server | `scripts/init-db.js` then `scripts/server.js`, `NODE_ENV=production` | The MMGIS source in this repository, unmodified, built with MMGIS's own `npm run build` and `configure/` build |
| Database | PostgreSQL 17.7 with PostGIS 3.7.0 | Official Windows binaries (EnterpriseDB zip, OSGeo PostGIS bundle), unmodified |
| Node runtime | Electron's own Node (`ELECTRON_RUN_AS_NODE=1`) | No separate Node install is shipped |
| NexSat tools | Four MMGIS tool plugins in `plugins/nexsat/` | `desktop/mmgis-plugin/nexsat`, added through MMGIS's plugin mechanism |

MMGIS version: **5.5.8** (this fork's base). The hosted server at mmgis.rurtech.ai reports **5.2.18**. The plugin
mechanism (`plugins/`, `plugin-cli`, tools switched per mission in Configure) exists in 5.5.x, so the native NexSat tools
need 5.5.x; a mission configuration copied from the 5.2.18 server is accepted but may show differences.

### Start and stop (`app/stack.js`)

1. First run: `initdb` creates a private cluster in `%APPDATA%\NexSat Desktop\local-mmgis\pgdata`, user `mmgis`,
   `scram-sha-256`, with a random password that is stored encrypted (DPAPI).
2. `postgres.exe` starts on `127.0.0.1` only (port 47832, or a free one), then `createdb mmgis`.
3. A working folder `local-mmgis\mmgis` is prepared: junctions to the read-only MMGIS folders in the install directory,
   and a real `Missions` folder, so missions survive upgrades. The server is started with `--preserve-symlinks` so that
   MMGIS, which locates `Missions` both from the working folder and from its script path, finds the same one.
4. `init-db.js` (PostGIS extension, session table), then `server.js` on `127.0.0.1:47888` (or a free port).
5. The app waits until the server can read its tables, then (first run) creates the site admin through MMGIS's
   `first_signup` route with a one-time setup code, signs the window in, and asks MMGIS to create its own Reference
   Mission with the NexSat tools switched on. The admin password is generated, stored encrypted, and available from
   MMGIS > Local admin account.
6. On quit the server is stopped and PostgreSQL is shut down with `pg_ctl stop -m fast`.

Environment given to MMGIS: `SITE_ACCESS=public`, `AUTH_PROVIDERS=["local"]`, `ENABLE_MMGIS_WEBSOCKETS=true`,
`ENABLE_CONFIG_WEBSOCKETS=true`, all `WITH_*` adjacent servers `false`, `HIDE_CONFIG=false`, a random `SECRET`.
Configure always requires the admin session, as on any MMGIS server.

### NexSat features as MMGIS tools

`NexSatFiles`, `NexSatRaster`, `NexSatCatalogue` and `NexSatServer` are ordinary MMGIS tools: each has a `plugin.json`
and a tool module with `make()` / `destroy()`, appears in the MMGIS toolbar, and is switched on or off per mission in
Configure > Tools. The tool module is deliberately thin. The working code needs local files and the encrypted key store,
which a web page must not hold, so it is supplied by the desktop shell and mounted into MMGIS's tool panel. Opened in a
plain browser, the tools say they need NexSat Desktop.

### Connect to an MMGIS server

MMGIS > Connect to an MMGIS server opens a remote MMGIS (default mmgis.rurtech.ai) in the same window. That server does
not have the NexSat plugins, so there the panel is attached beside the page as before. MMGIS > Import a mission copies a
remote mission's configuration into the local MMGIS; files stored on the remote server are not copied.

### Not included, and what that costs

| Left out | Effect |
|---|---|
| Python with GDAL | Elevation and band profiles, raster min/max, viewshed and sightline, and "clone mission" do not work. Maps, layers, Draw, geodatasets, Configure and the Reference Mission do. |
| TiTiler, STAC, TiPG, Veloserver | No server-side COG tiling, STAC collections in Configure, or wind layers. The NexSat raster tool reads GeoTIFF/COG itself. |
| LDAP sign-in | Only local accounts. |

### Size and limits

Installer 0.4.0: 483 MB (0.3.0 was 148 MB); 1.66 GB installed. MMGIS's server dependencies (about 35,000 files) and PostgreSQL are most of it, and those many small files make installation slow: about 10 minutes on the test PC. First start takes about 1 to 3 minutes (database creation, Reference Mission); later starts about 30 seconds. The
install folder must be writable by the user (the default per-user location is), because MMGIS writes its logs beside
its code. The database listens only on 127.0.0.1 with a random password; MMGIS listens only on 127.0.0.1.

## NexSat branding and the layer browser (since 0.5.0)

The app opens on a map called **NexSat**, not on MMGIS's Reference Mission. It is an ordinary MMGIS mission, created on
first run through MMGIS's API, that carries NexSat's name, logo and colours (the mission's `look` settings), a NASA
basemap, and a first set of feeds (India official mines, earthquakes, cyclones, world mine atlas). The window title and
menus say NexSat; MMGIS is credited in About.

**Add layers** works like the data source browser of a desktop GIS: the user picks what they want from basemaps, NASA
daily imagery and gases, NexSat feeds and public feeds, or types the address of XYZ tiles, a WMS service or a GeoJSON
file. Each choice becomes an ordinary MMGIS layer: it appears in the Layers tool with visibility and opacity, and is
saved into the mission through MMGIS's `addLayer` route, so it is there on the next start. Remove takes it out again.

- NexSat feeds are served to the map on `http://127.0.0.1:47833/nexsat-api/...` by the app's helper server, which adds
  the sign-in. Only the local MMGIS origin is allowed to read them.
- A feed that does not answer is shown as unavailable; nothing is filled in.
- **Basemap licences.** Only sources that are clean for commercial use are offered: NASA GIBS (public domain). The
  OpenStreetMap tile server, Esri, CARTO and OpenTopoMap are not used, and an earlier build's basemaps from those
  providers are removed from the NexSat map on start. NASA basemaps stop at about 500 m per pixel; sharper background
  maps (Google Map Tiles through the NexSat server, OpenFreeMap vector tiles) are not wired in yet.
- Add layers currently lives in the NexSat Files tool (first tab). A separate toolbar button needs MMGIS to be
  recompiled, which failed on the build PC for lack of memory.
- An offline land outline from Natural Earth (public domain, land only, no political borders) sits in the NexSat map's
  own folder, so the map is not empty without internet.
- MMGIS's `API` folder is copied (not linked) into the working folder in the user's profile, because MMGIS writes its
  log files there and an all-users install under Program Files is read-only.

## Account in the app (since 0.5.1)

`app/ext/account.js` is the dialog (Sign up, Log in, Forgot password, verify, first password) and `app/auth.js` makes
the same Amazon Cognito calls as the web platform (SignUp, ConfirmSignUp, ResendConfirmationCode, ForgotPassword,
ConfirmForgotPassword, InitiateAuth, RespondToAuthChallenge) from the main process. Sign-up requires the licence
checkbox and records acceptance with `POST api/terms/accept`. After log in the main process calls `GET api/me` with the
bearer token; the returned personal key is stored with safeStorage and attached to NexSat requests by the helper
server. The page never receives the key: the panel shows a masked form, and Copy key writes it to the clipboard from
the main process and clears it after a minute. `GET api/terms` is checked after sign-in; if the current version is not
accepted the person accepts or is signed out. Passwords, codes, tokens and keys are not logged.
