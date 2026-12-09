// NexSat Desktop - STAC catalogue browser: Earth Search, Microsoft Planetary Computer and the NexSat API.
(function () {
  "use strict";
  const NX = window.NX;
  const { $, $$, esc, fmt } = NX;

  const ES = "https://earth-search.aws.element84.com/v1";
  const PC = "https://planetarycomputer.microsoft.com/api/stac/v1";
  const PC_SAS = "https://planetarycomputer.microsoft.com/api/sas/v1/token/";

  // Asset recipes per catalogue and collection: what to open for a quick look and for band analysis.
  const RECIPES = {
    "es:sentinel-2-l2a": { look: ["visual"], bands: [["blue", "B02 Blue"], ["green", "B03 Green"], ["red", "B04 Red"], ["nir", "B08 NIR"], ["swir16", "B11 SWIR 1"]], scale: 1e-4,
      offset: (it) => (it.properties["earthsearch:boa_offset_applied"] === false ? -0.1 : 0), cloud: true },
    "es:landsat-c2-l2": { look: ["red", "green", "blue"], bands: [["blue", "B2 Blue"], ["green", "B3 Green"], ["red", "B4 Red"], ["nir08", "B5 NIR"], ["swir16", "B6 SWIR 1"]], scale: 0.0000275, offset: () => -0.2, cloud: true },
    "pc:sentinel-2-l2a": { look: ["visual"], bands: [["B02", "B02 Blue"], ["B03", "B03 Green"], ["B04", "B04 Red"], ["B08", "B08 NIR"], ["B11", "B11 SWIR 1"]], scale: 1e-4,
      offset: (it) => (parseFloat(it.properties["s2:processing_baseline"] || "0") >= 4 ? -0.1 : 0), cloud: true },
    "pc:landsat-c2-l2": { look: ["red", "green", "blue"], bands: [["blue", "B2 Blue"], ["green", "B3 Green"], ["red", "B4 Red"], ["nir08", "B5 NIR"], ["swir16", "B6 SWIR 1"]], scale: 0.0000275, offset: () => -0.2, cloud: true },
    "pc:sentinel-1-rtc": { look: ["vv"], bands: [["vv", "VV (linear)"], ["vh", "VH (linear)"]], scale: 1, offset: () => 0, cloud: false },
  };

  const SOURCES = {
    es: { label: "Earth Search (Element 84)", collections: [["sentinel-2-l2a", "Sentinel-2 L2A"], ["landsat-c2-l2", "Landsat 8/9 C2 L2"]] },
    pc: { label: "Microsoft Planetary Computer", collections: [["sentinel-2-l2a", "Sentinel-2 L2A"], ["landsat-c2-l2", "Landsat 8/9 C2 L2"], ["sentinel-1-rtc", "Sentinel-1 RTC (radar)"]] },
    nexsat: { label: "NexSat", collections: null },
  };

  const S = (NX.stac = { source: "es", results: [], aoi: null, aoiLayer: null, footLayer: null, tileLayer: null, drawing: false });
  const iso = (d) => d.toISOString().slice(0, 10);

  // ---------------------------------------------------------------------------------------------- PC signing
  const sas = {};
  async function pcSign(href, collection) {
    if (!/blob\.core\.windows\.net/.test(href) || /[?&]sig=/.test(href)) return href;
    const c = sas[collection];
    if (!c || c.exp < Date.now() + 120000) {
      const t = await NX.fetchJson(NX.proxied(PC_SAS + collection));
      sas[collection] = { token: t.token, exp: Date.parse(t["msft:expiry"]) || Date.now() + 30 * 60000 };
    }
    return href + (href.includes("?") ? "&" : "?") + sas[collection].token;
  }

  function hrefOf(asset) {
    if (!asset) return null;
    let h = asset.href;
    if (/^s3:\/\//.test(h)) {
      const alt = asset.alternate && (asset.alternate.https || Object.values(asset.alternate).find((a) => /^https:/.test(a.href)));
      h = alt ? alt.href : null;
    }
    return h;
  }

  // ---------------------------------------------------------------------------------------------- area of interest
  function setAoi(bounds) {
    S.aoi = bounds;
    if (S.aoiLayer) NX.map.removeLayer(S.aoiLayer);
    S.aoiLayer = NX.L.rectangle(bounds, { color: "#f59e0b", weight: 2, fill: false, dashArray: "6 4", interactive: false }).addTo(NX.map);
    drawAoiInfo();
  }
  function drawAoiInfo() {
    const el = $("#nx-s-aoi");
    if (!el) return;
    if (!S.aoi) { el.textContent = "Area: the current map view. Draw a box to limit it."; return; }
    const b = S.aoi, lat = (b.getNorth() + b.getSouth()) / 2;
    const wkm = (b.getEast() - b.getWest()) * 111.32 * Math.cos((lat * Math.PI) / 180), hkm = (b.getNorth() - b.getSouth()) * 110.57;
    el.textContent = `Area: drawn box, about ${wkm.toFixed(1)} x ${hkm.toFixed(1)} km.`;
  }
  S.drawBox = () => new Promise((resolve) => {
    const map = NX.map, c = map.getContainer();
    NX.toast("Drag on the map to draw the area.", "info", 4000);
    S.drawing = true;
    map.dragging.disable(); c.classList.add("nx-drawing");
    let start = null, rect = null;
    const down = (e) => { start = e.latlng; rect = NX.L.rectangle([start, start], { color: "#f59e0b", weight: 2, fillOpacity: 0.08 }).addTo(map); };
    const move = (e) => { if (start && rect) rect.setBounds(NX.L.latLngBounds(start, e.latlng)); };
    const up = (e) => {
      map.off("mousedown", down); map.off("mousemove", move); map.off("mouseup", up);
      map.dragging.enable(); c.classList.remove("nx-drawing");
      setTimeout(() => { S.drawing = false; }, 50);
      if (rect) map.removeLayer(rect);
      if (start && !start.equals(e.latlng)) { setAoi(NX.L.latLngBounds(start, e.latlng)); resolve(S.aoi); } else resolve(null);
    };
    map.on("mousedown", down); map.on("mousemove", move); map.on("mouseup", up);
  });
  const searchBounds = () => S.aoi || NX.map.getBounds();
  const bboxArr = (b) => [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => +v.toFixed(6));
  function bboxGeom(b) {
    const [w, s, e, n] = bboxArr(b);
    return { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
  }

  // ---------------------------------------------------------------------------------------------- search
  S.search = async (o = {}) => {
    const src = o.source || S.source;
    const col = o.collection || $("#nx-s-col").value;
    const d0 = o.start || $("#nx-s-d0").value, d1 = o.end || $("#nx-s-d1").value;
    const cloud = o.cloud != null ? o.cloud : +$("#nx-s-cloud").value;
    const b = searchBounds();
    const bbox = bboxArr(b);
    if ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) > 25) { NX.toast("The area is very large. Zoom in or draw a smaller box (about 500 km across at most).", "warn", 7000); return []; }
    const list = $("#nx-s-list");
    list.innerHTML = `<div class="nx-muted">Searching ${esc(SOURCES[src].label)}...</div>`;
    S.clearFootprints();
    try {
      let items;
      if (src === "nexsat") {
        const r = await NX.fetchJson(NX.u("nexsat-api/api/search"), { method: "POST", body: JSON.stringify({ bbox, geometry: S.aoi ? bboxGeom(b) : undefined, start: d0, end: d1, collections: [col], max_cloud: cloud }) });
        items = (r.scenes || []).filter((s) => s.collection !== "planet-skysat").map((s) => ({ kind: "nexsat", scene: s, id: s.id, collection: s.collection, date: s.date, datetime: s.datetime, cloud: s.cloud, geometry: s.geometry, thumb: s.thumbnail, platform: s.platform, cover: s.cover }));
        const errs = Object.keys(r.errors || {});
        if (errs.length) NX.toast("Unavailable right now on NexSat: " + errs.join(", ") + ". No results are shown for them.", "warn", 8000);
      } else {
        const rec = RECIPES[src + ":" + col];
        const body = { collections: [col], bbox, datetime: `${d0}T00:00:00Z/${d1}T23:59:59Z`, limit: 60, sortby: [{ field: "properties.datetime", direction: "desc" }] };
        if (rec && rec.cloud && cloud < 100) body.query = { "eo:cloud_cover": { lte: cloud } };
        const r = await NX.fetchJson(NX.proxied((src === "es" ? ES : PC) + "/search"), { method: "POST", body: JSON.stringify(body) });
        items = (r.features || []).map((f) => ({
          kind: src, item: f, id: f.id, collection: col, date: (f.properties.datetime || "").slice(0, 10), datetime: f.properties.datetime,
          cloud: f.properties["eo:cloud_cover"], geometry: f.geometry, platform: f.properties.platform || f.properties.constellation || col,
          thumb: hrefOf(f.assets.thumbnail) || hrefOf(f.assets.rendered_preview),
        }));
      }
      S.results = items;
      S.drawResults();
      S.drawFootprints();
      return items;
    } catch (e) {
      S.results = [];
      list.innerHTML = `<div class="nx-warn">${esc(SOURCES[src].label)} is unavailable: ${esc(e.message)}. No results are shown.</div>`;
      throw e;
    }
  };

  S.clearFootprints = () => { if (S.footLayer) { NX.map.removeLayer(S.footLayer); S.footLayer = null; } };
  S.drawFootprints = () => {
    S.clearFootprints();
    S.footLayer = NX.L.geoJSON({ type: "FeatureCollection", features: S.results.map((r, i) => ({ type: "Feature", properties: { i }, geometry: r.geometry })) },
      { style: { color: "#38bdf8", weight: 1, fillOpacity: 0.03 }, interactive: false }).addTo(NX.map);
  };
  function highlight(i) {
    if (!S.footLayer) return;
    S.footLayer.eachLayer((l) => l.setStyle(l.feature.properties.i === i ? { color: "#f472b6", weight: 3, fillOpacity: 0.1 } : { color: "#38bdf8", weight: 1, fillOpacity: 0.03 }));
  }

  S.drawResults = () => {
    const list = $("#nx-s-list");
    if (!S.results.length) { list.innerHTML = `<div class="nx-muted">No scenes found for this area and dates.</div>`; return; }
    list.innerHTML = `<div class="nx-muted">${S.results.length} scene${S.results.length > 1 ? "s" : ""}, newest first. Hover to see the footprint.</div>` + S.results.map((r, i) => `
      <div class="nx-card" data-i="${i}">
        ${r.thumb ? `<img loading="lazy" src="${esc(r.thumb)}" alt="" onerror="this.style.visibility='hidden'"/>` : `<div class="nx-noimg">no preview</div>`}
        <div class="nx-card-b">
          <b>${esc(r.date)}</b> <span class="nx-muted">${esc(r.platform || "")}</span><br/>
          <small>${r.cloud != null ? "Cloud " + fmt(r.cloud, 1) + "% | " : ""}${r.cover != null ? "Covers " + fmt(r.cover, 0) + "% | " : ""}${esc(r.id)}</small>
          <div class="nx-row">
            <button class="nx-btn nx-small nx-primary" data-a="look">Preview</button>
            <button class="nx-btn nx-small" data-a="bands">Open bands</button>
            ${r.kind === "nexsat" ? `<button class="nx-btn nx-small" data-a="clip">Download clip</button>` : ""}
          </div>
        </div>
      </div>`).join("");
    $$(".nx-card", list).forEach((card) => {
      const i = +card.dataset.i;
      card.onmouseenter = () => highlight(i);
      $$("button", card).forEach((b) => (b.onclick = () => S.action(b.dataset.a, S.results[i]).catch((e) => { NX.busy(false); NX.toast(e.message, "err", 9000); })));
    });
  };

  // ---------------------------------------------------------------------------------------------- scene actions
  async function itemFor(r) {
    if (r.item) return { item: r.item, cat: r.kind };
    const s = r.scene;
    if (!s.url) throw new Error("This scene has no item link.");
    const item = await NX.fetchJson(NX.proxied(s.url));
    return { item, cat: /element84/.test(s.url) ? "es" : "pc" };
  }

  async function openAssets(r, which) {
    const { item, cat } = await itemFor(r);
    const rec = RECIPES[cat + ":" + r.collection];
    if (!rec) throw new Error("Opening bands is not set up for " + r.collection + ".");
    const keys = which === "look" ? rec.look.map((k) => [k, k]) : rec.bands;
    const sources = [];
    for (const [k, label] of keys) {
      let h = hrefOf(item.assets[k]);
      if (!h) throw new Error(`Asset "${k}" has no https link in this catalogue.`);
      if (cat === "pc") h = await pcSign(h, r.collection);
      sources.push({ url: NX.proxied(h), label });
    }
    const visual = which === "look" && keys.length === 1 && keys[0][0] === "visual";
    const roles = which === "bands" ? (rec.bands.length >= 5 ? { blue: 0, green: 1, red: 2, nir: 3, swir1: 4 } : {}) : keys.length >= 3 || visual ? { red: 0, green: 1, blue: 2 } : {};
    const sb = searchBounds();
    const name = `${r.collection} ${r.date} ${which === "look" ? "preview" : "bands"}`;
    const ds = await NX.raster.open(sources, name, {
      date: r.datetime, roles, scale: visual ? 1 / 255 : rec.scale, offset: visual ? 0 : rec.offset(item),
      meta: { "STAC item": item.id, Catalogue: SOURCES[cat].label, Collection: r.collection, ...(r.cloud != null ? { "Cloud cover %": fmt(r.cloud, 1) } : {}) },
      clipLL: [sb.getWest(), sb.getSouth(), sb.getEast(), sb.getNorth()], fit: false,
    });
    if (r.collection === "sentinel-1-rtc") {
      Object.assign(ds.view, { mode: "single" });
      Object.assign(ds.view.single, { kind: "formula", formula: "10*log10(b1)", cmap: "greys", lo: -25, hi: 0 });
      await NX.raster.render(ds);
    }
    NX.map.fitBounds(ds.llBounds, { padding: [20, 20] });
    return ds;
  }

  function tileUrl(s, rk) {
    const r = { ...(s.renders[rk] || s.renders[Object.keys(s.renders)[0]]) };
    const q = new URLSearchParams();
    q.set("url", r.url || s.url);
    for (const [k, v] of Object.entries(r)) { if (k === "index" || k === "url" || k === "label") continue; (Array.isArray(v) ? v : [v]).forEach((x) => q.append(k, x)); }
    q.set("tilesize", "512");
    return NX.base + `nexsat-api/${s.tiler}/tiles/WebMercatorQuad/{z}/{x}/{y}.png?` + q.toString().replace(/%7B/g, "{").replace(/%7D/g, "}");
  }

  S.showNexsatTiles = (r, rk) => {
    if (S.tileLayer) { NX.files.removeLayer(S.tileLayer); S.tileLayer = null; }
    const s = r.scene;
    const lyr = NX.L.tileLayer(tileUrl(s, rk), { tileSize: 512, zoomOffset: -1, maxZoom: 21, maxNativeZoom: s.gsd < 1 ? 20 : s.gsd < 15 ? 17 : 15, attribution: esc(s.licence || ""), className: "nx-tiles" });
    let errs = 0;
    lyr.on("tileerror", () => { if (++errs === 3) NX.toast("NexSat tiles are unavailable for this scene right now.", "warn", 7000); });
    lyr.addTo(NX.map);
    S.tileLayer = lyr;
    NX.files.add({ kind: "tiles", name: `NexSat ${s.label || s.collection} ${s.date} (${rk}${/nd/.test(rk) ? ", estimate" : ""})`, layer: lyr });
    NX.map.fitBounds(S.aoi || NX.L.geoJSON(s.geometry).getBounds(), { padding: [20, 20] });
  };

  S.action = async (a, r) => {
    if (a === "look") {
      if (r.kind === "nexsat") {
        const keys = Object.keys(r.scene.renders || {});
        const rk = keys.includes("natural") ? "natural" : keys[0];
        S.showNexsatTiles(r, rk);
        const box = $("#nx-s-render");
        box.innerHTML = `<div class="nx-box"><label>NexSat render for ${esc(r.date)} <select class="nx-input" id="nx-s-rk">${keys.map((k) => `<option ${k === rk ? "selected" : ""}>${esc(k)}</option>`).join("")}</select></label>
          <p class="nx-muted">Index renders (ndvi, ndwi, ndmi) are estimates.</p></div>`;
        $("#nx-s-rk").onchange = (e) => S.showNexsatTiles(r, e.target.value);
        return null;
      }
      return openAssets(r, "look");
    }
    if (a === "bands") return openAssets(r, "bands");
    if (a === "clip") return S.clip(r);
    return null;
  };

  S.clip = async (r) => {
    if (!S.aoi) { NX.toast("Draw the area to download first (Draw box).", "warn", 6000); return; }
    if (!NX.account.signedIn) NX.toast("Not signed in: downloads use the anonymous allowance. Sign in with your access key to use your plan.", "warn", 7000);
    let product = null;
    await NX.modal("Download clip from NexSat", `<p>Scene ${esc(r.date)} (${esc(r.collection)}), drawn area.</p>
      <label>Product <select class="nx-input" id="nx-clip-p"><option value="analytic">All bands (analytic)</option><option value="visual">Natural colour</option><option value="ndvi">NDVI (estimate)</option></select></label>`,
    [{ label: "Cancel" }, { label: "Download", primary: true, onClick: (m) => { product = NX.$("#nx-clip-p", m).value; } }]);
    if (!product) return;
    NX.busy(true, "NexSat is clipping the scene");
    let resp;
    try {
      resp = await fetch(NX.u("nexsat-api/api/clip"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scene: r.scene, product, geometry: bboxGeom(S.aoi) }) });
    } catch { NX.busy(false); throw new Error("NexSat is unavailable (no connection)."); }
    if (!resp.ok) {
      NX.busy(false);
      let msg = `HTTP ${resp.status}`;
      try { const j = await resp.json(); msg = j.detail || j.error || msg; } catch { /* keep */ }
      throw new Error("NexSat did not return the clip: " + msg);
    }
    const buf = await resp.arrayBuffer();
    NX.busy(false);
    const name = (/filename="([^"]+)"/.exec(resp.headers.get("content-disposition") || "") || [])[1] || `${r.collection}_${r.date}_${product}.tif`;
    const saved = await NX.saveBytes(name, buf, true);
    if (saved && saved.url) await NX.raster.openUrl(saved.url, saved.name, { local: true });
  };

  // ---------------------------------------------------------------------------------------------- panel
  S.drawPanel = async () => {
    const tab = $("#nx-tab-stac");
    const today = new Date();
    tab.innerHTML = `
      <div class="nx-box">
        <label>Catalogue <select class="nx-input" id="nx-s-src">${Object.entries(SOURCES).map(([k, s]) => `<option value="${k}" ${k === S.source ? "selected" : ""}>${esc(s.label)}</option>`).join("")}</select></label>
        <label>Collection <select class="nx-input" id="nx-s-col"></select></label>
        <div class="nx-row nx-dates"><label>From <input type="date" class="nx-input" id="nx-s-d0" value="${iso(new Date(today.getTime() - 60 * 86400000))}"/></label><label>To <input type="date" class="nx-input" id="nx-s-d1" value="${iso(today)}"/></label></div>
        <label>Maximum cloud <span id="nx-s-cloudv">30%</span> <input type="range" id="nx-s-cloud" min="0" max="100" step="5" value="30"/></label>
        <div id="nx-s-aoi" class="nx-muted"></div>
        <div class="nx-row"><button class="nx-btn" id="nx-s-draw">Draw box</button><button class="nx-btn" id="nx-s-clear">Use map view</button><button class="nx-btn nx-primary" id="nx-s-go">Search</button></div>
        <div id="nx-s-note" class="nx-muted"></div>
      </div>
      <div id="nx-s-render"></div>
      <div id="nx-s-list"></div>`;
    $("#nx-s-src").onchange = (e) => { S.source = e.target.value; S.fillCollections(); };
    $("#nx-s-cloud").oninput = (e) => { $("#nx-s-cloudv").textContent = e.target.value + "%"; };
    $("#nx-s-draw").onclick = () => S.drawBox();
    $("#nx-s-clear").onclick = () => { S.aoi = null; if (S.aoiLayer) NX.map.removeLayer(S.aoiLayer); S.aoiLayer = null; drawAoiInfo(); };
    $("#nx-s-go").onclick = () => S.search().catch(() => {});
    drawAoiInfo();
    await S.fillCollections();
  };

  S.fillCollections = async () => {
    const sel = $("#nx-s-col"), note = $("#nx-s-note");
    let cols = SOURCES[S.source].collections;
    if (S.source === "nexsat") {
      sel.innerHTML = `<option>Loading...</option>`;
      try {
        const r = await NX.fetchJson(NX.u("nexsat-api/api/collections"));
        cols = r.filter((c) => c.id !== "planet-skysat").map((c) => [c.id, c.label]);
        note.textContent = NX.account.signedIn ? "Signed in: tiles and downloads use your NexSat key." : "Not signed in: search and tiles work; downloads use the anonymous allowance.";
      } catch (e) {
        sel.innerHTML = "";
        note.innerHTML = `<span class="nx-warn">NexSat is unavailable right now (${esc(e.message)}). Earth Search and Planetary Computer may still work.</span>`;
        return;
      }
    } else note.textContent = "Scenes open straight from the cloud as Cloud-Optimised GeoTIFFs.";
    sel.innerHTML = cols.map(([id, l]) => `<option value="${esc(id)}">${esc(l)}</option>`).join("");
  };

  S.onAccount = () => { if (S.source === "nexsat" && $("#nx-s-note")) S.fillCollections(); };
  S.init = () => S.drawPanel();
  S.setAoi = setAoi;
})();
