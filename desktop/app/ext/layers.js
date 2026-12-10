// NexSat Desktop - "Add layers": a data source browser in the manner of a desktop GIS. The user picks the feeds they
// want; each becomes an ordinary MMGIS layer (shown in the Layers tool, with visibility and opacity) and, when the
// window is signed in to the local MMGIS, is saved into the mission so it is there next time.
(function () {
  "use strict";
  const NX = window.NX;
  const $ = NX.$, esc = NX.esc;
  const LY = (NX.layers = {});
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "nx-" + Date.now() + "-" + Math.random().toString(16).slice(2));

  const tile = (name, url, opt = {}) => ({ name, type: "tile", url, tileformat: opt.format || "wmts", visibility: true, initialOpacity: opt.opacity || 1,
    minZoom: 0, maxNativeZoom: opt.maxNative || 18, maxZoom: 22, controlled: false, description: opt.note || "", uuid: uuid(),
    style: { brightness: 1, contrast: 1, saturation: 1, blend: "none" } });
  const vector = (name, url, color, opt = {}) => ({ name, type: "vector", url, visibility: true, initialOpacity: 1, controlled: false,
    description: opt.note || "", uuid: uuid(), variables: opt.search ? { search: opt.search } : {},
    style: { className: name.toLowerCase().replace(/[^a-z0-9]/g, ""), strokeColor: "#0b1220", strokeWeight: 1, fillColor: color, fillOpacity: 0.85, radius: opt.radius || 6 } });
  const api = (p) => NX.u("nexsat-api/" + p); // NexSat server, through the app (adds the sign-in; the page never sees it)
  // Layers saved into a map need an ordinary web address; the app serves the feeds on one for the local MMGIS.
  let feedBase = "";
  const feed = (p) => (feedBase || NX.u("nexsat-api/")) + p;

  // ---------------------------------------------------------------------------------------------- catalogue
  const CATALOGUE = [
    // Background maps must be free of licence problems for commercial use: NASA GIBS only here (public domain).
    { group: "Basemaps", note: "NASA GIBS, public domain. Detail stops at about 500 m per pixel; open a scene or a GeoTIFF for close work.", items: [
      { name: "Blue Marble with relief (NASA)", note: "Cloud-free picture of the Earth with shaded relief and sea floor.", make: () => tile("Blue Marble with relief (NASA)", "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg", { maxNative: 8 }) },
      { name: "Blue Marble (NASA)", note: "Cloud-free picture of the Earth, 500 m.", make: () => tile("Blue Marble (NASA)", "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_NextGeneration/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg", { maxNative: 8 }) },
      { name: "Earth at night (NASA)", note: "City lights, 2012 composite.", make: () => tile("Earth at night (NASA)", "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_CityLights_2012/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg", { maxNative: 8 }) },
    ] },
    { group: "NASA daily imagery and gases", id: "worldview", note: "Daily global layers from NASA GIBS, listed by the NexSat server.", items: [] },
    { group: "NexSat feeds", items: [
      { name: "India official mines", note: "Mine locations from Indian official records, matched by NexSat. Positions are estimates.",
        make: () => vector("India official mines", feed("api/mines/india/points"), "#f59e0b", { search: "(name)" }) },
      { name: "World mine atlas", note: "About 17,000 mapped mine sites. Large layer: allow a few seconds.",
        make: () => vector("World mine atlas", feed("api/mines/points"), "#fb7185", { radius: 4, search: "(n) (c)" }) },
      { name: "Active fires in this view", note: "Satellite fire detections (MODIS/VIIRS) for the area on screen now. Detections are estimates.",
        make: () => { const b = NX.map.getBounds(); const box = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => v.toFixed(3)).join(",");
          return vector("Active fires " + new Date().toISOString().slice(0, 10), feed("api/live/fires?bbox=" + box), "#ef4444", { radius: 5 }); } },
      { name: "Tropical cyclones", note: "Current storms from GDACS. Empty when there are none.", make: () => vector("Tropical cyclones", feed("api/ocean/cyclones"), "#a78bfa", { radius: 9 }) },
      { name: "Live ships (Baltic Sea)", note: "Live AIS from Fintraffic Digitraffic (CC BY 4.0). Covers the Baltic only.",
        make: () => vector("Live ships (Baltic Sea)", feed("api/live/ships?bbox=17,56,33,66"), "#22d3ee", { radius: 4 }) },
    ] },
    { group: "Public feeds", items: [
      { name: "Earthquakes, past week (M2.5+)", note: "U.S. Geological Survey.", make: () => vector("Earthquakes past week", "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson", "#facc15", { radius: 6, search: "(title)" }) },
      { name: "Earthquakes, past day (all)", note: "U.S. Geological Survey.", make: () => vector("Earthquakes past day", "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson", "#fde047", { radius: 5, search: "(title)" }) },
    ] },
  ];

  async function loadWorldview() {
    const g = CATALOGUE.find((c) => c.id === "worldview");
    try {
      const r = await fetch(api("api/live/worldview"));
      if (!r.ok) throw new Error("status " + r.status);
      const j = await r.json();
      g.items = (j.layers || []).map((l) => ({ name: l.label, note: `${l.info || ""} Latest day: ${l.latest}.`.trim(),
        make: () => tile(`${l.label} ${l.latest}`, String(l.tiles).replace("{date}", l.latest), { maxNative: l.maxzoom || 9, opacity: /TrueColor/.test(l.id) ? 1 : 0.75 }) }));
      g.state = "";
    } catch (e) { g.items = []; g.state = "unavailable (the NexSat server did not answer)"; }
    LY.draw();
  }

  // ---------------------------------------------------------------------------------------------- adding and removing
  function mission() {
    return new URLSearchParams(location.search).get("mission") || (window.mmgisglobal && window.mmgisglobal.MAIN_MISSION) || "";
  }
  async function save(route, body) {
    if (!NX.embed) return false; // a remote server's missions are managed on that server
    try {
      const r = await fetch((window.mmgisglobal && window.mmgisglobal.ROOT_PATH || "") + "/api/configure/" + route,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return r.ok && (await r.json()).status === "success";
    } catch (e) { return false; }
  }

  LY.add = async (layer) => {
    const m = window.mmgisAPI;
    if (!m || !m.addLayer) { NX.toast("This MMGIS version cannot add layers while running.", "err"); return false; }
    if ((m.getLayerConfigs && Object.values(m.getLayerConfigs() || {}).some((l) => l && l.name === layer.name))) {
      NX.toast(`"${layer.name}" is already in the layer list.`, "info"); return false;
    }
    NX.busy(true, "Adding " + layer.name);
    try {
      const saved = await save("addLayer", { mission: mission(), layer });
      try { await m.addLayer(layer); } catch (e) { if (!/already in use/.test(String(e))) throw e; }
      NX.toast(saved ? `"${layer.name}" added and saved in this mission.` : `"${layer.name}" added for this session.`, "ok");
      LY.draw();
      return true;
    } catch (e) {
      NX.toast(`"${layer.name}" could not be added: ${String(e.message || e).slice(0, 160)}`, "err", 9000);
      return false;
    } finally { NX.busy(false); }
  };

  LY.remove = async (name, id) => {
    const m = window.mmgisAPI;
    const saved = await save("removeLayer", { mission: mission(), layerUUID: id });
    try { if (m && m.removeLayer) await m.removeLayer(id || name); } catch (e) { /* already gone */ }
    NX.toast(saved ? `"${name}" removed from this mission.` : `"${name}" removed for this session.`, "ok");
    LY.draw();
  };

  function current() {
    const m = window.mmgisAPI;
    try { return Object.values((m && m.getLayerConfigs && m.getLayerConfigs()) || {}).filter((l) => l && l.type !== "header"); } catch (e) { return []; }
  }

  // ---------------------------------------------------------------------------------------------- panel
  LY.draw = () => {
    const tab = $("#nx-tab-layers");
    if (!tab) return;
    const open = new Set(NX.$$("details[open]", tab).map((d) => d.dataset.g));
    const first = !tab.dataset.drawn;
    tab.dataset.drawn = "1";
    const groups = CATALOGUE.map((g, gi) => `
      <details class="nx-box" data-g="${gi}" ${first ? (gi < 3 ? "open" : "") : open.has(String(gi)) ? "open" : ""}>
        <summary><b>${esc(g.group)}</b></summary>
        ${g.note ? `<p class="nx-mut">${esc(g.note)}</p>` : ""}
        ${g.state ? `<p class="nx-bad">${esc(g.state)}</p>` : ""}
        ${g.items.map((it, ii) => `<div class="nx-src"><div><b>${esc(it.name)}</b><small>${esc(it.note || "")}</small></div>
          <button class="nx-btn nx-small" data-add="${gi}.${ii}">Add</button></div>`).join("") || (g.state ? "" : `<p class="nx-mut">Loading</p>`)}
      </details>`).join("");
    const cur = current();
    tab.innerHTML = `
      <p class="nx-mut">Choose the layers and feeds you want. Each one is added to the map and to the Layers list, where it can be
      shown, hidden and faded.${NX.embed ? " Added layers are saved in this mission." : ""}</p>
      ${groups}
      <details class="nx-box" data-g="custom" ${open.has("custom") ? "open" : ""}>
        <summary><b>From an address</b></summary>
        <label class="nx-lbl">Type</label>
        <select id="nx-ly-type" class="nx-in"><option value="wmts">Map tiles (XYZ: .../{z}/{x}/{y}.png)</option><option value="wms">WMS service</option><option value="vector">GeoJSON</option></select>
        <label class="nx-lbl">Name</label><input id="nx-ly-name" class="nx-in" style="width:100%" placeholder="Layer name" />
        <label class="nx-lbl">Address</label><input id="nx-ly-url" class="nx-in" style="width:100%" placeholder="https://" spellcheck="false" />
        <p class="nx-mut">WMS: give the service address with its layers, for example https://example.org/wms?layers=name</p>
        <button class="nx-btn nx-primary" id="nx-ly-add">Add layer</button>
      </details>
      <details class="nx-box" data-g="mine" ${first || open.has("mine") ? "open" : ""}>
        <summary><b>Layers in this map (${cur.length})</b></summary>
        ${cur.map((l) => `<div class="nx-src"><div><b>${esc(l.name)}</b><small>${esc(l.type)}</small></div>
          <button class="nx-btn nx-small" data-del="${esc(l.name)}" data-id="${esc(l.uuid || "")}">Remove</button></div>`).join("") || `<p class="nx-mut">No layers yet.</p>`}
      </details>
      <p class="nx-mut">Local files (GeoTIFF, GeoJSON, CSV, GPX, KML) open from File &gt; Open or by dropping them on the map.</p>`;
    NX.$$("[data-add]", tab).forEach((b) => (b.onclick = () => {
      const [gi, ii] = b.dataset.add.split(".").map(Number);
      LY.add(CATALOGUE[gi].items[ii].make());
    }));
    NX.$$("[data-del]", tab).forEach((b) => (b.onclick = () => LY.remove(b.dataset.del, b.dataset.id)));
    $("#nx-ly-add", tab).onclick = () => {
      const type = $("#nx-ly-type", tab).value, name = $("#nx-ly-name", tab).value.trim(), url = $("#nx-ly-url", tab).value.trim();
      if (!name) return NX.toast("Give the layer a name.", "err");
      if (!/^https?:\/\//i.test(url)) return NX.toast("The address must start with http:// or https://", "err");
      LY.add(type === "vector" ? vector(name, url, "#38bdf8") : tile(name, url, { format: type }));
    };
  };

  LY.init = async () => { LY.draw(); loadWorldview(); try { if (NX.embed && window.nexsatDesktop && window.nexsatDesktop.mmgis) feedBase = (await window.nexsatDesktop.mmgis.info()).feedBase || ""; } catch (e) { /* keep the app channel */ } };
  LY._catalogue = CATALOGUE;
})();
