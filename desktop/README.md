# NexSat Desktop

Windows desktop app for NexSat users: open, view and analyse satellite GeoTIFFs, browse STAC catalogues and open
NexSat reports and outputs, online and offline. The map framework is **MMGIS** by NASA-AMMOS (Apache License 2.0).
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for why it is built this way.

**Map source.** The window shows RurTech's hosted MMGIS, https://mmgis.rurtech.ai (mission `Reference-Mission`), with
the NexSat panel added on the right; the map narrows to make room for the panel. A copy of MMGIS is also bundled
and runs locally without a database: it is the offline map, and the app switches to it by itself (and says so) when
mmgis.rurtech.ai cannot be reached. View > Map source chooses between them; the choice is remembered. For one run,
`--offline-map` or `--hosted-map` overrides it, and the `NEXSAT_MMGIS_URL` environment variable points the app at
another MMGIS address.

Installer: `dist/NexSat-Desktop-Setup-<version>.exe` (per-user NSIS installer, **not code-signed yet**, so Windows
SmartScreen shows "unknown publisher": choose More info > Run anyway).

## Account and access key (0.5.1)

Sign up, verify your email and log in inside the app (Sign in button on the NexSat panel). After log in the app asks
the NexSat server for your own access key and stores it encrypted for your Windows user; you never type or paste it.
The account panel shows your plan and a masked key, with Copy key (cleared from the clipboard after a minute) and Sign
out. Forgot password and the licence acceptance step work as on the web platform. Pasting a key remains as an advanced
option under Log in.

## NexSat look and the layer browser (0.5.0)

The app opens on a map called NexSat, with NexSat's name, logo and colours. Open the NexSat Files tool and its first
tab, **Add layers**, to choose what goes on the map, in the way a desktop GIS data source browser works: NASA basemaps,
NASA daily imagery and gases, NexSat feeds (India official mines, world mine atlas, fires, cyclones, ships), public
earthquake feeds, or any XYZ tile, WMS or GeoJSON address. Each one becomes a normal layer in the Layers list and is
saved in the map. Background maps are NASA GIBS only (public domain, about 500 m per pixel at best); street-level
background maps are not included yet. A feed that does not answer is shown as unavailable.

## Full MMGIS on the desktop (since 0.4.0)

NexSat Desktop runs the **complete MMGIS** on the PC: the real MMGIS server, a private PostgreSQL with PostGIS, and the
Configure page. Missions, layers, tools, Draw, geodatasets, users and websockets work as they do on an MMGIS server, and
are managed the same way (MMGIS > Configure). The NexSat features are MMGIS tools that can be switched on or off per
mission. MMGIS > Connect to an MMGIS server opens a remote MMGIS (default mmgis.rurtech.ai) in the same window, and a
mission's configuration can be imported from it. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Build order: `npm install` and `npm run build` in the MMGIS root; `npm ci` and `npm run build` in `configure/`; copy
`desktop/mmgis-plugin/nexsat` to `plugins/nexsat` before the root build; unpack PostgreSQL and the PostGIS bundle into
`desktop/vendor-bin/pgsql`; then `npm run dist` in `desktop/`. `npm run check:stack` starts the stack without Electron.

Installer size: 483 MB, 1.66 GB installed; installation takes about 10 minutes because of the many small server files.
Self test on the installed build: 24 of 24 with the local MMGIS (includes Configure, creating a mission, adding a layer,
seeing it on the map, opening a NexSat tool from the MMGIS toolbar, websocket), 17 of 17 against the remote server.

## What it does

| Area | Features |
|---|---|
| GeoTIFF / COG | File > Open, drag and drop, or double-click .tif (file association). Placed on the map in its own CRS (any EPSG code, reprojected offline). Any 3 bands as RGB, presets (natural, colour infrared, SWIR), stretch (percentile 2-98, 1-99, min-max), histogram, opacity, pixel inspector with full-resolution values and reflectance, NDVI / NDWI / EVI / NDMI, custom band formula (b1..bN), statistics and class shares, export of the index as GeoTIFF or the view as PNG. Info: CRS, size, pixel size, bands, data type, nodata, date (GDAL metadata, TIFF date tag or file name), overviews. Large COGs are read by overview and window, never loaded whole; "Read current view at full detail" re-reads what is on screen. |
| Catalogues | Earth Search (Sentinel-2 L2A, Landsat C2 L2), Microsoft Planetary Computer (Sentinel-2, Landsat, Sentinel-1 RTC; assets signed automatically), NexSat (`/api/search`, XYZ tiles with every NexSat render, clipped GeoTIFF downloads via `/api/clip`). Search by drawn box or map view, dates and cloud cover; footprints on the map; Preview opens the scene's COG straight from the cloud for the searched area; Open bands loads blue, green, red, NIR and SWIR for analysis. |
| Reports and outputs | PDF reports (own window, Chromium viewer), GeoJSON (mine checks, field analyses), CSV with lat/lon or WKT columns (ship detections and similar), GPX, KML and RTZ routes. Each shows on the map with a sortable, filterable attribute table (click a row to zoom) and Save CSV. |
| Access key | Optional: paste the access key from the platform. It is checked with `/api/account`, stored encrypted for the Windows user (DPAPI via Electron safeStorage), added to NexSat requests by the main process (the web page never holds it), and masked in logs. |
| NexSat account | Sign in with the same email and password as the NexSat web platform (Amazon Cognito). The password goes only to the sign-in service and is never stored; the refresh token is stored encrypted (DPAPI). The server then hands the app the user's personal access key, so nothing is pasted. An access key alone still works for search, tiles and downloads. |
| Server and GPU tools (Tools tab) | Run on the NexSat server, not on the PC. Link status (server, GPU model, ocean forecast, ship feed, plan usage); Segment Anything outline of a mine or field by clicking the map; 5 m field analysis (passes, true colour, NDVI, zones, NDWI, EVI, downloads); ship detection from Sentinel-1 radar; NASA EMIT methane and CO2 plumes; NDVI change map; time-lapse GIF; cloud-free mosaic. Results are drawn on the map exactly on the server's grid, listed as layers, and their GeoTIFFs open in the Raster tab. |
| Agent (Agent tab) | Chat with the NexSat agent on the server. It sees the map view, the drawn area and the scene list, and can move the map, set the area, search imagery, outline a site, detect ships and search plumes in the app. Actions that only exist on the web platform are named as such. |
| MMGIS tools | Hosted map: the tools and layers configured on mmgis.rurtech.ai. Offline map: Layers, Legend, Info, Measure and Identifier, Esri basemaps (online) and Natural Earth country borders (offline). |

Satellite-derived values (indices, statistics, class shares, areas) are labelled as estimates. When a catalogue or
NexSat is unreachable the app says it is unavailable and shows no numbers in its place.

## Build

This folder lives on the `nexsat-desktop` branch of a fork of NASA-AMMOS/MMGIS. The MMGIS source it builds is the
fork itself (the folder above this one), left unmodified. Needs Node.js 22+ (tested with 24), Git, and about 4 GB of
free disk space for the MMGIS build.

```powershell
git clone -b nexsat-desktop https://github.com/saddamhussain-hash/MMGIS.git
cd MMGIS\desktop
.\build.ps1 -Test
```

Steps it runs (each can be run alone):

1. `npm install`, which installs Electron, electron-builder, geotiff.js, proj4, Papa Parse, togeojson and the EPSG table.
2. `node scripts/build-mmgis.js [--rebuild]`: uses the fork root as the MMGIS source (outside the fork it clones MMGIS into `vendor/MMGIS`), runs `npm ci --ignore-scripts` and its
   webpack build, renders MMGIS's `index.pug` with single-mission globals (`FORCE_CONFIG_PATH`), and copies the result to `app/mmgis`.
3. `npm run dist`: copies libraries and licences into `app/`, then builds the NSIS installer with electron-builder.

Development: `npm start` runs the app from source. `npm run smoke` (or `electron . --smoke-test=<folder>`) runs the
self test: sample GeoTIFF, pixel inspector, NDVI, formula, GeoTIFF export, GeoJSON, CSV, RTZ, PDF, invalid-key check,
Earth Search search and cloud scene, NexSat collections, server link status, overlay placement, refused sign-in and the
server's sign-in check. It never signs in or spends analyses. It writes `results.json` and screenshots, then exits (code 0 = all passed).
The installed app accepts the same flag.

`scripts/make-sample.py` (rasterio) re-creates the bundled Sentinel-2 sample COG from Earth Search.
The other files in `app/samples` are synthetic test data and are labelled as such.

## Layout

```
app/main.js        Electron main: window, menus, file dialogs, access key storage, self-test hooks
app/server.js      local 127.0.0.1 server: MMGIS build, mission config, local files (Range), allowlisted proxy, NexSat API with key
app/preload.js     the narrow bridge the page may use
app/auth.js        NexSat account sign-in (Cognito), token refresh, encrypted storage
app/ext/           NexSat panel: core.js (shell, tables, sign-in, About), raster.js, stac.js, vector.js, tools.js (server and GPU tools, agent), smoke.js, nexsat.css
app/mission/       MMGIS mission config (Earth, Web Mercator) and offline country borders
app/mmgis/         generated: MMGIS production build (do not edit)
app/licences/      MMGIS LICENSE / NOTICE / ATTRIBUTIONS and third-party licences
..                 MMGIS source (this fork's root, unmodified; not shipped except its build)
```

## Licences and credits

NexSat Desktop is distributed under the Apache License 2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)). It includes MMGIS
(Copyright California Institute of Technology, Apache 2.0); the MMGIS LICENSE, NOTICE and ATTRIBUTIONS ship in
`app/licences` and are credited in Help > About. The NASA logo is not used, and the app is not endorsed by NASA or JPL.
Other libraries: geotiff.js (MIT), proj4js (MIT), proj4js-definitions (CC0), Papa Parse (MIT), togeojson (BSD-2), Leaflet (BSD-2, via MMGIS), Electron (MIT).
