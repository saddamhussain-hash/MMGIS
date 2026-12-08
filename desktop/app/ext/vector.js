// NexSat Desktop - open layers list, vector files (GeoJSON, CSV, GPX, KML, RTZ) and NexSat reports (PDF).
(function () {
  "use strict";
  const NX = window.NX;
  const { $, $$, esc, fmt } = NX;

  // ---------------------------------------------------------------------------------------------- open layers list
  const F = (NX.files = { items: [] });
  let fseq = 0;
  F.add = (it) => { it.id = ++fseq; it.visible = true; F.items.push(it); F.draw(); return it; };
  F.removeRaster = (ds) => { F.items = F.items.filter((x) => x.ds !== ds); F.draw(); };
  F.removeLayer = (layer) => {
    const it = F.items.find((x) => x.layer === layer);
    if (layer && NX.map.hasLayer(layer)) NX.map.removeLayer(layer);
    if (it) { F.items = F.items.filter((x) => x !== it); F.draw(); }
  };
  F.init = () => F.draw();
  F.draw = () => {
    const tab = $("#nx-tab-files");
    if (!tab) return;
    tab.innerHTML = `
      <div class="nx-box">
        <div class="nx-row"><button class="nx-btn nx-primary" id="nx-f-open">Open files...</button><button class="nx-btn" id="nx-f-sample">Open sample GeoTIFF</button></div>
        <p class="nx-muted">GeoTIFF / COG, GeoJSON, CSV with coordinates, GPX, KML, RTZ routes and PDF reports. You can also drag files onto the map. Local files work offline.</p>
      </div>
      <div class="nx-box"><b>Open layers</b>
        ${F.items.length ? F.items.map((it) => `
          <div class="nx-layer" data-id="${it.id}">
            <input type="checkbox" ${it.visible ? "checked" : ""} title="Show or hide"/>
            <span class="nx-kind nx-k-${it.kind}">${{ raster: "raster", vector: "vector", tiles: "tiles", pdf: "report" }[it.kind] || it.kind}</span>
            <span class="nx-lname" title="${esc(it.name)}">${esc(it.name)}</span>
            ${it.kind !== "pdf" ? `<button class="nx-link" data-a="zoom">zoom</button>` : `<button class="nx-link" data-a="openpdf">open</button>`}
            ${it.kind === "vector" ? `<button class="nx-link" data-a="table">table</button>` : ""}
            ${it.kind === "raster" ? `<button class="nx-link" data-a="tools">tools</button>` : ""}
            <button class="nx-link nx-danger" data-a="remove">remove</button>
          </div>`).join("") : `<p class="nx-muted">Nothing open yet.</p>`}
      </div>
      <div class="nx-box nx-muted">Map tools from MMGIS (layers, legend, measure, identify) are on the left toolbar.</div>`;
    $("#nx-f-open").onclick = NX.openDialog;
    $("#nx-f-sample").onclick = () => NX.openSample();
    $$(".nx-layer", tab).forEach((row) => {
      const it = F.items.find((x) => x.id === +row.dataset.id);
      const lyr = () => (it.ds ? it.ds.overlay : it.layer);
      $("input", row).onchange = (e) => {
        it.visible = e.target.checked;
        const l = lyr();
        if (!l) return;
        if (it.visible) l.addTo(NX.map); else NX.map.removeLayer(l);
      };
      $$("button", row).forEach((b) => (b.onclick = () => {
        const a = b.dataset.a;
        if (a === "zoom") {
          if (it.ds) NX.map.fitBounds(it.ds.llBounds);
          else if (it.layer && it.layer.getBounds) { const bb = it.layer.getBounds(); if (bb.isValid()) NX.map.fitBounds(bb, { padding: [30, 30], maxZoom: 16 }); }
        } else if (a === "table") V.table(it);
        else if (a === "tools") { NX.raster.setActive(it.ds); NX.showTab("raster"); }
        else if (a === "openpdf") NX.reports.open(it.file);
        else if (a === "remove") {
          if (it.ds) NX.raster.remove(it.ds);
          else if (it.layer) NX.map.removeLayer(it.layer);
          if (it.kind === "pdf") NX.reports.list = NX.reports.list.filter((f) => f !== it.file);
          F.items = F.items.filter((x) => x !== it);
          F.draw(); NX.reports.draw();
        }
      }));
    });
  };

  // ---------------------------------------------------------------------------------------------- vector loading
  const V = (NX.vector = {});
  const PALETTE = ["#f97316", "#22d3ee", "#a3e635", "#f472b6", "#facc15", "#818cf8", "#34d399"];
  let vcount = 0;

  async function fetchText(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  }

  // Small WKT reader for CSV geometry columns (POINT, LINESTRING, POLYGON and MULTI forms).
  function parseWkt(s) {
    const m = /^\s*(MULTI)?(POINT|LINESTRING|POLYGON)\s*(Z|M|ZM)?\s*(\(.*\))\s*$/i.exec(s || "");
    if (!m) return null;
    const txt = m[4].replace(/([-\d.eE+]+)\s+([-\d.eE+]+)(\s+[-\d.eE+]+)*/g, "[$1,$2]").replace(/\(/g, "[").replace(/\)/g, "]");
    let c;
    try { c = JSON.parse(txt); } catch { return null; }
    const type = (m[1] ? "Multi" : "") + { POINT: "Point", LINESTRING: "LineString", POLYGON: "Polygon" }[m[2].toUpperCase()];
    if (type === "Point") c = c[0];
    if (type === "MultiPoint") c = c.map((p) => (Array.isArray(p[0]) ? p[0] : p));
    return { type, coordinates: c };
  }

  function csvToGeojson(text) {
    const res = window.Papa.parse(text.replace(/^﻿/, ""), { header: true, dynamicTyping: true, skipEmptyLines: true });
    const rows = res.data;
    const fields = res.meta.fields || [];
    const find = (re) => fields.find((f) => re.test(String(f).trim()));
    const lat = find(/^(lat|latitude|y|lat_dd|lat_deg|centroid_lat|center_lat)$/i);
    const lon = find(/^(lon|lng|long|longitude|x|lon_dd|lon_deg|centroid_lon|center_lon)$/i);
    const wkt = find(/^(wkt|geometry|geom|the_geom|footprint)$/i);
    const feats = [];
    rows.forEach((r, i) => {
      let g = null;
      if (lat && lon && Number.isFinite(+r[lat]) && Number.isFinite(+r[lon]) && r[lat] !== null && r[lon] !== null) g = { type: "Point", coordinates: [+r[lon], +r[lat]] };
      else if (wkt && typeof r[wkt] === "string") g = parseWkt(r[wkt]);
      feats.push({ type: "Feature", properties: { ...r }, geometry: g });
    });
    const located = feats.filter((f) => f.geometry).length;
    return { fc: { type: "FeatureCollection", features: feats }, rows, fields, located, how: lat && lon ? `${lat} / ${lon}` : wkt ? `${wkt} (WKT)` : null };
  }

  function rtzToGeojson(text) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("The RTZ file is not valid XML.");
    const info = doc.getElementsByTagNameNS("*", "routeInfo")[0];
    const routeName = info ? info.getAttribute("routeName") || "" : "";
    const wps = Array.from(doc.getElementsByTagNameNS("*", "waypoint"));
    const feats = [], line = [];
    wps.forEach((w, i) => {
      const p = w.getElementsByTagNameNS("*", "position")[0];
      if (!p) return;
      const c = [parseFloat(p.getAttribute("lon")), parseFloat(p.getAttribute("lat"))];
      if (!c.every(Number.isFinite)) return;
      line.push(c);
      const leg = w.getElementsByTagNameNS("*", "leg")[0];
      feats.push({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: {
        seq: i + 1, id: w.getAttribute("id"), name: w.getAttribute("name") || "", radius_nm: w.getAttribute("radius") || "",
        ...(leg ? { leg_geometry: leg.getAttribute("geometryType") || "", speed_min_kn: leg.getAttribute("speedMin") || "", speed_max_kn: leg.getAttribute("speedMax") || "" } : {}),
      } });
    });
    if (line.length > 1) feats.unshift({ type: "Feature", geometry: { type: "LineString", coordinates: line }, properties: { name: routeName || "Route", waypoints: line.length } });
    return { type: "FeatureCollection", features: feats };
  }

  function popupHtml(name, props) {
    const rows = Object.entries(props || {}).filter(([k]) => !k.startsWith("_")).slice(0, 40)
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(typeof v === "object" && v !== null ? JSON.stringify(v) : v)}</td></tr>`).join("");
    return `<div class="nx-pop"><b>${esc(name)}</b><table>${rows || "<tr><td>No attributes</td></tr>"}</table></div>`;
  }

  V.addGeojson = (fc, name, extra = {}) => {
    const color = PALETTE[vcount++ % PALETTE.length];
    const valid = { ...fc, features: (fc.features || []).filter((f) => f && f.geometry) };
    const layer = NX.L.geoJSON(valid, {
      style: (f) => ({ color: f.properties && f.properties.stroke || color, weight: 2, fillOpacity: 0.15, fillColor: color }),
      pointToLayer: (f, ll) => NX.L.circleMarker(ll, { radius: 5, color: "#0b1220", weight: 1, fillColor: color, fillOpacity: 0.9 }),
      onEachFeature: (f, l) => l.bindPopup(() => popupHtml(name, f.properties), { maxWidth: 360 }),
    }).addTo(NX.map);
    const rows = (fc.features || []).map((f) => ({ ...(f.properties || {}) }));
    const it = NX.files.add({ kind: "vector", name, layer, rows, fc, ...extra });
    const b = layer.getBounds();
    if (b.isValid()) NX.map.fitBounds(b, { padding: [30, 30], maxZoom: 16 });
    return it;
  };

  V.table = (it) => {
    const featLayers = [];
    it.layer.eachLayer((l) => featLayers.push(l));
    const byFeature = new Map(featLayers.map((l) => [l.feature, l]));
    const feats = it.fc.features;
    NX.showTable(it.name, it.rows, {
      onRow: (i) => {
        const l = byFeature.get(feats[i]);
        if (!l) { NX.toast("This row has no location.", "info"); return; }
        if (l.getLatLng) NX.map.setView(l.getLatLng(), Math.max(NX.map.getZoom(), 14)); else NX.map.fitBounds(l.getBounds(), { maxZoom: 16 });
        l.openPopup();
      },
    });
  };

  V.openFile = async (f) => {
    const name = f.name;
    if (f.ext === "txt") { NX.reports.addText(f, await fetchText(f.url)); return null; }
    NX.busy(true, "Reading " + name);
    try {
      const text = await fetchText(f.url);
      let fc, note = null;
      if (f.ext === "geojson" || f.ext === "json") {
        let j;
        try { j = JSON.parse(text); } catch { throw new Error("This is not valid JSON."); }
        if (j.type === "Feature") fc = { type: "FeatureCollection", features: [j] };
        else if (j.type === "FeatureCollection") fc = j;
        else if (j.type && j.coordinates) fc = { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: j }] };
        else if (Array.isArray(j.scenes) || Array.isArray(j.features)) fc = { type: "FeatureCollection", features: (j.features || j.scenes).filter((x) => x.geometry).map((x) => ({ type: "Feature", properties: Object.fromEntries(Object.entries(x).filter(([k]) => !["geometry", "renders", "bands"].includes(k))), geometry: x.geometry })) };
        else throw new Error("No GeoJSON features found in this file.");
      } else if (f.ext === "csv") {
        const r = csvToGeojson(text);
        fc = r.fc;
        if (!r.located) {
          NX.files.add({ kind: "vector", name: name + " (table only)", layer: NX.L.layerGroup(), rows: r.rows, fc });
          NX.showTable(name, r.rows);
          NX.toast("No coordinate columns (lat/lon or WKT) found; the CSV is shown as a table only.", "warn", 8000);
          return null;
        }
        note = `${r.located} of ${r.rows.length} rows placed using ${r.how}.`;
      } else if (f.ext === "gpx" || f.ext === "kml") {
        const xml = new DOMParser().parseFromString(text, "text/xml");
        if (xml.querySelector("parsererror")) throw new Error("The file is not valid XML.");
        fc = f.ext === "gpx" ? window.toGeoJSON.gpx(xml) : window.toGeoJSON.kml(xml);
      } else if (f.ext === "rtz") {
        fc = rtzToGeojson(text);
      } else {
        throw new Error("This file type is not supported.");
      }
      if (!fc.features.some((x) => x.geometry)) throw new Error("The file has no features with a location.");
      const it = V.addGeojson(fc, name);
      if (note) NX.toast(note, "info", 6000);
      NX.showTab("files");
      if (f.ext === "csv" || it.rows.length <= 5000) V.table(it);
      return it;
    } finally {
      NX.busy(false);
    }
  };

  // ---------------------------------------------------------------------------------------------- reports
  const RP = (NX.reports = { list: [], texts: [] });
  RP.addPdf = (f) => {
    RP.list.push(f);
    NX.files.add({ kind: "pdf", name: f.name, file: f });
    RP.draw();
    NX.showTab("reports");
    RP.open(f);
  };
  RP.addText = (f, text) => { RP.texts.push({ f, text }); RP.draw(); NX.showTab("reports"); };
  RP.open = (f) => { if (NX.desktop) NX.desktop.openPdf(f.token, f.name); else window.open(f.url); };
  RP.init = () => RP.draw();
  RP.draw = () => {
    const tab = $("#nx-tab-reports");
    if (!tab) return;
    tab.innerHTML = `
      <div class="nx-box">
        <p>Open NexSat reports and outputs: PDF reports, mine-check and field-analysis GeoJSON, ship-detection CSV, route GPX and RTZ files.</p>
        <button class="nx-btn nx-primary" id="nx-rp-open">Open report or output...</button>
        <p class="nx-warn">Figures in NexSat reports that come from satellite data are estimates, not field measurements.</p>
      </div>
      <div class="nx-box"><b>PDF reports</b>
        ${RP.list.length ? RP.list.map((f, i) => `<div class="nx-layer"><span class="nx-lname">${esc(f.name)}</span><span class="nx-muted">${NX.bytes(f.size || 0)}</span><button class="nx-link" data-i="${i}">open</button></div>`).join("") : `<p class="nx-muted">No reports open. PDFs open in their own window.</p>`}
      </div>
      ${RP.texts.map((t) => `<details class="nx-box"><summary>${esc(t.f.name)}</summary><pre class="nx-pre">${esc(t.text.slice(0, 20000))}</pre></details>`).join("")}`;
    $("#nx-rp-open").onclick = NX.openDialog;
    $$("button[data-i]", tab).forEach((b) => (b.onclick = () => RP.open(RP.list[+b.dataset.i])));
  };

  V.csvToGeojson = csvToGeojson;
  V.rtzToGeojson = rtzToGeojson;
  V.parseWkt = parseWkt;
})();
