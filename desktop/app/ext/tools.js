// NexSat Desktop - server tools. Links the app to the NexSat server and its GPU: Segment Anything outlines, 5 m field
// analysis, radar ship detection, methane / CO2 plumes, change maps, time-lapses, mosaics, and the NexSat agent.
// Every number shown here comes from the server; when the server or a source does not answer, the panel says
// "unavailable" and shows nothing in its place. Satellite-derived values are estimates.
(function () {
  "use strict";
  const NX = window.NX, $ = NX.$, $$ = NX.$$, esc = NX.esc;
  const T = (NX.server = { status: {}, passes: [], scenes: [], chat: [], busy: false });
  const api = (p) => NX.u("nexsat-api/" + String(p).replace(/^\/+/, ""));
  const iso = (d) => d.toISOString().slice(0, 10);
  const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d); };
  const num = (v, d = 1) => (v == null || Number.isNaN(+v) ? "-" : (+v).toFixed(d));

  // ---------------------------------------------------------------------------------------------- calling the server
  const signedIn = () => !!(NX.account && NX.account.user);
  function needAccount() {
    if (signedIn()) return true;
    NX.toast("Sign in with your NexSat account to use the server tools.", "warn", 6000);
    NX.accountDialog();
    return false;
  }
  // POST/GET JSON; turns the server's own message into the error, and "unavailable" when nothing answers.
  async function call(path, body) {
    try {
      return await NX.fetchJson(api(path), body ? { method: "POST", body: JSON.stringify(body) } : {});
    } catch (e) {
      if (e.status === 401) { e.message = "Your sign-in has expired. Please sign in again."; NX.renderAccount({ ...NX.account, user: null }); }
      else if (e.status === 402) e.plan = true;
      else if (!e.status) e.message = "The NexSat server is unavailable (no connection).";
      throw e;
    }
  }
  // Runs one tool with a busy message; errors go to the tool's result box, never replaced by made-up output.
  async function run(box, label, fn) {
    if (T.busy) { NX.toast("Another server job is still running.", "info"); return; }
    T.busy = true;
    const el = typeof box === "string" ? $(box) : box;
    if (el) el.innerHTML = `<div class="nx-muted">${esc(label)}</div>`;
    NX.busy(true, label);
    try { await fn(el); }
    catch (e) { if (el) el.innerHTML = `<div class="nx-warn">${esc(e.message || "Unavailable")}${e.plan ? " Open the NexSat web platform to see plans." : ""}</div>`; }
    finally { T.busy = false; NX.busy(false); }
  }

  // ---------------------------------------------------------------------------------------------- area helpers
  const aoi = () => (NX.stac && NX.stac.aoi) || null;
  const bounds = () => aoi() || NX.map.getBounds();
  const bboxOf = (b) => [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => +v.toFixed(6));
  const polyOf = (b) => { const [w, s, e, n] = bboxOf(b); return { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }; };
  function sizeKm(b) {
    const lat = (b.getNorth() + b.getSouth()) / 2;
    return [(b.getEast() - b.getWest()) * 111.32 * Math.cos((lat * Math.PI) / 180), (b.getNorth() - b.getSouth()) * 110.57];
  }
  function needBox(maxKm, what) {
    const b = aoi();
    if (!b) { NX.toast(`Draw an area first (Draw area button). ${what} works on a drawn box.`, "warn", 6000); return null; }
    const [w, h] = sizeKm(b);
    if (maxKm && Math.max(w, h) > maxKm) { NX.toast(`The box is ${w.toFixed(1)} x ${h.toFixed(1)} km. ${what} works up to about ${maxKm} km across.`, "warn", 7000); return null; }
    return b;
  }
  function drawAoiLine() {
    const el = $("#nx-t-aoi"); if (!el) return;
    const b = aoi();
    if (!b) { el.textContent = "No area drawn. Tools that need an area will ask for one."; return; }
    const [w, h] = sizeKm(b);
    el.textContent = `Area: drawn box, about ${w.toFixed(1)} x ${h.toFixed(1)} km.`;
  }

  // ---------------------------------------------------------------------------------------------- image overlays
  // The server returns pictures with four lon/lat corners (top-left, top-right, bottom-right, bottom-left) of a UTM
  // grid, which is slightly rotated against north. The picture is resampled onto a north-up Web Mercator canvas so it
  // sits exactly where the server computed it.
  const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (!/^data:/.test(url)) img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("The picture is unavailable."));
      img.src = url;
    });
  }
  async function quadOverlay(url, corners, name, extra = {}) {
    const img = await loadImage(url);
    const [tl, tr, br, bl] = corners.map(([x, y]) => [x, mercY(y)]);
    const xs = [tl, tr, br, bl].map((c) => c[0]), ys = [tl, tr, br, bl].map((c) => c[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const sw = img.naturalWidth, sh = img.naturalHeight;
    const scale = Math.min(1, 2200 / Math.max(sw, sh));
    // Output size keeps the Mercator aspect: x is in degrees and y in Mercator radians, so x is converted to radians.
    const W = Math.max(2, Math.round(sw * scale * 1.05));
    const Hpx = Math.max(2, Math.round(W * ((y1 - y0) / (((x1 - x0) * Math.PI) / 180))));
    const src = document.createElement("canvas"); src.width = sw; src.height = sh;
    const sctx = src.getContext("2d"); sctx.drawImage(img, 0, 0);
    const sdata = sctx.getImageData(0, 0, sw, sh).data;
    const out = document.createElement("canvas"); out.width = W; out.height = Hpx;
    const octx = out.getContext("2d"), oimg = octx.createImageData(W, Hpx), od = oimg.data;
    // Affine map from (lon, mercY) to image fractions (u, v), from the three corners TL, TR, BL.
    const ax = tr[0] - tl[0], ay = tr[1] - tl[1], bx = bl[0] - tl[0], by = bl[1] - tl[1];
    const det = ax * by - ay * bx;
    for (let j = 0; j < Hpx; j++) {
      const y = y1 - ((j + 0.5) / Hpx) * (y1 - y0);
      for (let i = 0; i < W; i++) {
        const x = x0 + ((i + 0.5) / W) * (x1 - x0);
        const dx = x - tl[0], dy = y - tl[1];
        const u = (dx * by - dy * bx) / det, v = (ax * dy - ay * dx) / det;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        const s = ((v * sh) | 0) * sw * 4 + ((u * sw) | 0) * 4, o = (j * W + i) * 4;
        od[o] = sdata[s]; od[o + 1] = sdata[s + 1]; od[o + 2] = sdata[s + 2]; od[o + 3] = sdata[s + 3];
      }
    }
    octx.putImageData(oimg, 0, 0);
    const blob = await new Promise((r) => out.toBlob(r, "image/png"));
    const lat = (m) => (Math.atan(Math.exp(m)) * 360) / Math.PI - 90;
    const llb = NX.L.latLngBounds([lat(y0), x0], [lat(y1), x1]);
    const layer = NX.L.imageOverlay(URL.createObjectURL(blob), llb, { opacity: extra.opacity == null ? 0.9 : extra.opacity, interactive: false }).addTo(NX.map);
    const it = NX.files.add({ kind: "tiles", name, layer });
    if (extra.fit !== false) NX.map.fitBounds(llb, { padding: [30, 30] });
    return it;
  }
  const bboxCorners = ([w, s, e, n]) => [[w, n], [e, n], [e, s], [w, s]];

  async function download(url, name, open) {
    const r = await fetch(api(url));
    if (!r.ok) throw new Error(r.status === 404 ? "This file has expired on the server. Run the tool again." : `The file is unavailable (HTTP ${r.status}).`);
    const saved = await NX.saveBytes(name, await r.arrayBuffer(), !!open);
    if (saved && saved.url && open) await NX.raster.openUrl(saved.url, saved.name, { local: true });
    else if (saved) NX.toast("Saved " + (saved.saved || name), "ok");
  }
  const fileName = (url) => String(url).split("/").pop().replace(/^[a-f0-9]{12}_/, "");
  function downloadButtons(list) {
    return (list || []).map((d, i) => `<button class="nx-btn" data-dl="${i}">${esc(d.label || "Download")}</button>`).join(" ");
  }
  function wireDownloads(el, list) {
    $$("[data-dl]", el).forEach((b) => (b.onclick = () => {
      const d = list[+b.dataset.dl], name = fileName(d.url);
      download(d.url, name, /\.tif$/i.test(name)).catch((e) => NX.toast(e.message, "err", 7000));
    }));
  }

  // ---------------------------------------------------------------------------------------------- link status
  T.refreshStatus = async () => {
    const el = $("#nx-t-status"); if (!el) return;
    el.innerHTML = `<div class="nx-muted">Checking the NexSat server...</div>`;
    const ask = async (p) => { try { return await NX.fetchJson(api(p)); } catch (e) { return { _error: e.message || "unavailable" }; } };
    const [health, sam, ocean, ships, acct] = await Promise.all([ask("api/health"), ask("api/sam/status"), ask("api/ocean/status"), ask("api/live/ships/status"), ask("api/account")]);
    T.status = { health, sam, ocean, ships, acct };
    const row = (name, ok, text) => `<tr><td>${esc(name)}</td><td class="${ok ? "nx-good" : "nx-bad"}">${ok ? "Connected" : "Unavailable"}</td><td class="nx-muted">${esc(text || "")}</td></tr>`;
    const samOk = !sam._error && sam.weights;
    const gpu = sam._error ? sam._error : !sam.weights ? "model not installed on the server"
      : `${sam.model}${sam.mine_decoder ? ", mine decoder" : ""}; ${sam.loaded ? "loaded on " + (sam.device === "cuda" ? "the GPU" : sam.device || "the server") : "loads on first use"}`;
    const u = NX.account && NX.account.user, use = acct && acct.usage;
    el.innerHTML = `<table class="nx-kv nx-status">
      ${row("NexSat server", !health._error && health.ok, health._error || "aibhoomi.rurtech.ai")}
      ${row("GPU model (SAM)", samOk, gpu)}
      ${row("Ocean forecast", !ocean._error && ocean.available, ocean._error || (ocean.available ? "run " + (ocean.run || "") : ocean.building ? "being prepared on the server" : "not available right now"))}
      ${row("Live ship feed", !ships._error && ships.live_ais, ships._error || ships.coverage || "")}
      <tr><td>Account</td><td class="${u ? "nx-good" : "nx-bad"}">${u ? "Signed in" : "Not signed in"}</td>
        <td class="nx-muted">${u ? esc(u.email) + (acct && acct.plan_name ? ", " + esc(acct.plan_name) : "") : "Sign in to run the tools below"}</td></tr>
      ${use ? `<tr><td>This month</td><td colspan="2" class="nx-muted">${esc(String(use.analyses ?? "-"))} of ${esc(String(use.analyses_month ?? "unlimited"))} analyses, ${esc(num(use.km2, 1))} of ${esc(String(use.km2_month ?? "unlimited"))} km2 downloaded</td></tr>` : ""}
    </table>`;
  };

  // ---------------------------------------------------------------------------------------------- GPU outline (SAM)
  T.outline = (mode) => {
    if (!needAccount()) return;
    const map = NX.map, c = map.getContainer();
    NX.toast(`Click the ${mode === "field" ? "field" : "mine or site"} on the map to outline it.`, "info", 6000);
    c.classList.add("nx-drawing");
    map.once("click", (e) => {
      c.classList.remove("nx-drawing");
      T.outlineAt(e.latlng.lng, e.latlng.lat, mode);
    });
  };
  T.outlineAt = (lon, lat, mode = "mine") => run("#nx-t-out-res", "Outlining on the NexSat GPU (up to a minute)...", async (el) => {
    const r = await call("api/sam/outline", { lon: +lon.toFixed(6), lat: +lat.toFixed(6), mode });
    const props = { tool: "SAM outline", mode: r.mode, area_ha_estimate: r.area_ha, model_score: r.score, scene: r.scene && r.scene.id, scene_date: r.scene && r.scene.date, decoder: r.decoder, note: r.note };
    NX.vector.addGeojson({ type: "FeatureCollection", features: [{ type: "Feature", geometry: r.geometry, properties: props }] }, `Outline ${r.mode} ${r.scene ? r.scene.date : ""}`.trim());
    const v = r.vs_mapped_footprint;
    el.innerHTML = `<table class="nx-kv">
      <tr><td>Area (estimate)</td><td>${esc(num(r.area_ha, 2))} ha</td></tr>
      <tr><td>Model score</td><td>${esc(num(r.score, 2))}</td></tr>
      <tr><td>Picture used</td><td>${esc(r.scene ? `${r.scene.date}, cloud ${num(r.scene.cloud, 0)}%` : "-")}</td></tr>
      <tr><td>Model</td><td>${esc(r.decoder || "")}</td></tr>
      ${v && !v.error ? `<tr><td>Mapped footprint in view</td><td>${esc(num(v.mapped_ha_in_view, 1))} ha, overlap ${esc(num(v.overlap_ha, 1))} ha, outside ${esc(num(v.outside_mapped_ha, 1))} ha</td></tr>` : ""}
    </table><p class="nx-muted">${esc(r.note || "A model's outline, not a survey.")}</p>`;
  });

  // ---------------------------------------------------------------------------------------------- field analysis (5 m)
  T.findPasses = () => {
    const b = needBox(5, "Field analysis"); if (!b) return;
    run("#nx-t-field-res", "Looking for clear satellite passes over the field...", async (el) => {
      const r = await call("api/passes", { geometry: polyOf(b), end: $("#nx-t-field-end").value || undefined });
      T.passes = [...(r.passes || []), ...(r.finest || [])];
      if (!T.passes.length) { el.innerHTML = `<div class="nx-muted">No pass covers this field between ${esc(r.from)} and ${esc(r.to)}.</div>`; return; }
      el.innerHTML = `<p class="nx-muted">${esc(num(r.acres, 2))} acres. ${T.passes.length} pass${T.passes.length > 1 ? "es" : ""} from ${esc(r.from)} to ${esc(r.to)}.</p>
        <select id="nx-t-pass" class="nx-input">${T.passes.map((p, i) => `<option value="${i}">${esc(p.date)} ${esc(p.satellite || "")} - field cloud ${esc(num(p.field_cloud_pct, 0))}%${p.ndvi != null ? ", NDVI " + esc(num(p.ndvi, 2)) : ""}</option>`).join("")}</select>
        <div class="nx-row"><button class="nx-btn nx-primary" id="nx-t-enhance">Run 5 m analysis (uses one analysis)</button></div><div id="nx-t-enh-res"></div>`;
      $("#nx-t-enhance").onclick = () => T.enhance(b, T.passes[+$("#nx-t-pass").value]);
    });
  };
  T.enhance = (b, pass) => {
    if (!pass) return;
    run("#nx-t-enh-res", "Running the field analysis on the NexSat GPU...", async (el) => {
      const r = await call("api/enhance", { geometry: polyOf(b), item: pass.item });
      T.field = r;
      const layers = Object.keys(r.layers || {});
      const side = (s) => (r.stats && r.stats[s]) || {};
      const nd = (s) => (side(s).ndvi ? num(side(s).ndvi.mean, 3) : "-");
      el.innerHTML = `<table class="nx-kv">
        <tr><td>Scene</td><td>${esc(r.scene ? `${r.scene.date} ${r.scene.satellite || ""}` : "")}</td></tr>
        <tr><td>Field</td><td>${esc(num(r.field && r.field.hectares, 2))} ha (${esc(num(r.field && r.field.acres, 2))} acres)</td></tr>
        <tr><td>NDVI mean (estimate)</td><td>${esc(r.sides ? r.sides.before : "before")}: ${esc(nd("before"))}; ${esc(r.sides ? r.sides.after : "after")}: ${esc(nd("after"))}</td></tr>
        ${r.expected_error_median != null ? `<tr><td>Expected error (median)</td><td>${esc(String(r.expected_error_median))}</td></tr>` : ""}
      </table>
      <p class="nx-muted">${r.is_model_prediction ? "The 5 m view is a model estimate from 10 m Sentinel-2, not a measurement." : "Aerial image, not a model prediction."} ${esc(r.attribution || "")}</p>
      <div class="nx-row"><select id="nx-t-enh-layer" class="nx-input">${layers.map((k) => `<option value="${k}">${esc({ true: "True colour", false: "False colour", ndvi: "NDVI", zones: "NDVI zones", ndvi_area: "NDVI (area)", ndwi: "NDWI", evi: "EVI", ndvival: "NDVI values" }[k] || k)}</option>`).join("")}</select>
        <select id="nx-t-enh-side" class="nx-input"><option value="after">${esc(r.sides ? r.sides.after : "after")}</option><option value="before">${esc(r.sides ? r.sides.before : "before")}</option></select>
        <button class="nx-btn" id="nx-t-enh-show">Show on map</button></div>
      <div class="nx-row">${Object.entries(r.downloads || {}).map(([k, d]) => `<button class="nx-btn" data-edl="${esc(k)}">${esc(d.label || k)}</button>`).join(" ")}</div>`;
      const show = () => {
        const k = $("#nx-t-enh-layer").value, s = $("#nx-t-enh-side").value, url = r.layers[k] && r.layers[k][s];
        if (!url) return;
        quadOverlay(api(url), r.corners, `Field ${r.scene ? r.scene.date : ""} ${k} ${s}`).catch((e) => NX.toast(e.message, "err"));
      };
      $("#nx-t-enh-show").onclick = show;
      $$("[data-edl]", el).forEach((bt) => (bt.onclick = () => {
        const d = r.downloads[bt.dataset.edl], name = `${r.id}_${String(d.url).split("/").pop()}`;
        download(d.url, name, /\.tif$/i.test(name)).catch((e) => NX.toast(e.message, "err", 7000));
      }));
      show();
    });
  };

  // ---------------------------------------------------------------------------------------------- radar ships
  T.ships = (bbox, day) => {
    if (!needAccount()) return;
    const b = bbox || (needBox(50, "Ship detection") && bboxOf(aoi()));
    if (!b) return;
    return run("#nx-t-ships-res", "Detecting ships in the newest Sentinel-1 radar pass (about a minute the first time)...", async (el) => {
      const r = await call("api/sar/ships", { bbox: b, day: day || $("#nx-t-ships-day").value || undefined });
      await quadOverlay(api(r.image), bboxCorners(r.bbox), `Radar ${r.pass ? r.pass.day : ""}`, { opacity: 0.85 });
      const feat = (s, kind) => ({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { kind, size_m_estimate: s.size_m, peak_db: s.peak_db, vh_vv: s.vh_vv, ...(s.p_ship != null ? { p_ship: s.p_ship } : {}), lon: s.lon, lat: s.lat } });
      const fc = { type: "FeatureCollection", features: [...(r.ships || []).map((s) => feat(s, "ship")), ...(r.fixed_structures || []).map((s) => feat(s, "fixed structure"))] };
      if (fc.features.length) NX.vector.addGeojson(fc, `Ship detections ${r.pass ? r.pass.day : ""}`);
      const g = r.size_groups || {};
      el.innerHTML = `<table class="nx-kv">
        <tr><td>Radar pass</td><td>${esc(r.pass ? `${r.pass.time} ${r.pass.platform || ""}` : "-")}</td></tr>
        <tr><td>Ships detected (estimate)</td><td>${esc(String(r.ship_count))}${Object.keys(g).length ? " (" + Object.entries(g).map(([k, v]) => `${esc(k)}: ${esc(String(v))}`).join(", ") + ")" : ""}</td></tr>
        <tr><td>Fixed structures</td><td>${esc(String(r.fixed_count))}</td></tr>
        <tr><td>Sea in the area</td><td>${esc(num(r.sea_pct, 0))}%</td></tr>
        <tr><td>Detector</td><td>${esc(r.detector ? r.detector.kind : "")}</td></tr>
      </table><p class="nx-muted">${esc(r.note || "Radar detections are estimates.")} ${esc(r.source || "")}</p>
      ${(r.recent_passes || []).length > 1 ? `<div class="nx-row"><select id="nx-t-ships-pass" class="nx-input">${r.recent_passes.map((p) => `<option value="${esc(p.time)}">${esc(p.time)} ${esc(p.platform || "")}</option>`).join("")}</select><button class="nx-btn" id="nx-t-ships-other">Use this pass</button></div>` : ""}`;
      const ob = $("#nx-t-ships-other");
      if (ob) ob.onclick = () => T.ships(r.bbox, $("#nx-t-ships-pass").value);
    });
  };

  // ---------------------------------------------------------------------------------------------- gas plumes (EMIT)
  T.plumes = (o = {}) => {
    if (!needAccount()) return;
    const b = o.bbox || bboxOf(bounds());
    return run("#nx-t-gas-res", "Searching NASA EMIT plume records (up to a minute)...", async (el) => {
      const gases = o.gases || $$("#nx-t-gas-gases input:checked").map((i) => i.value);
      const r = await call("api/emit/search", { bbox: b, start: o.start || $("#nx-t-gas-start").value || undefined, end: o.end || $("#nx-t-gas-end").value || undefined, gases: gases.length ? gases : ["ch4", "co2"] });
      T.plumeList = r.plumes || [];
      const errs = Object.entries(r.errors || {});
      const head = `${errs.length ? `<div class="nx-warn">${errs.map(([g, e]) => `${esc(g.toUpperCase())} records are unavailable (${esc(String(e))}).`).join(" ")} No results are shown for them.</div>` : ""}
        ${r.connected === false ? `<div class="nx-warn">Plume outlines only: NASA data access is not connected on the server, so no emission estimates are shown.</div>` : ""}`;
      if (!T.plumeList.length) { el.innerHTML = head + `<div class="nx-muted">No confirmed plume in this area between ${esc(r.start)} and ${esc(r.end)}.</div>`; return; }
      const fc = { type: "FeatureCollection", features: T.plumeList.filter((p) => p.outline || p.geometry).map((p) => ({ type: "Feature", geometry: p.outline || p.geometry,
        properties: { id: p.id, gas: p.gas_name || p.gas, time: p.time, max_ppm_m: p.max_ppm_m ?? null, emission_kg_hr_estimate: p.emission_kg_hr ?? null, uncertainty_kg_hr: p.emission_uncertainty_kg_hr ?? null, wind_m_s: p.wind_m_s ?? null } })) };
      if (fc.features.length) NX.vector.addGeojson(fc, `Gas plumes ${r.start} to ${r.end}`);
      el.innerHTML = head + `<p class="nx-muted">${r.count} plume${r.count > 1 ? "s" : ""}, ${esc(r.start)} to ${esc(r.end)}. Emission rates are NASA estimates with the stated uncertainty.</p>` +
        T.plumeList.slice(0, 40).map((p, i) => `<div class="nx-card"><div class="nx-card-b"><b>${esc(String(p.time).slice(0, 10))}</b> <span class="nx-muted">${esc(p.gas_name || p.gas)}</span><br/>
          <small>${p.emission_kg_hr != null ? `${esc(num(p.emission_kg_hr, 0))} kg/h (+/- ${esc(num(p.emission_uncertainty_kg_hr, 0))}), estimate` : "no emission estimate"}${p.max_ppm_m != null ? `; peak ${esc(num(p.max_ppm_m, 0))} ppm m` : ""}</small><br/>
          <button class="nx-btn" data-plume="${i}">Show plume</button></div></div>`).join("");
      $$("[data-plume]", el).forEach((bt) => (bt.onclick = () => T.showPlume(T.plumeList[+bt.dataset.plume])));
      if (o.focus) { const p = T.plumeList.find((x) => x.id === o.focus); if (p) T.showPlume(p); }
    });
  };
  T.showPlume = async (p) => {
    NX.busy(true, "Loading the plume picture from NASA (about 10 seconds the first time)...");
    try {
      const d = await call(`api/emit/${encodeURIComponent(p.gas)}/${encodeURIComponent(p.id)}.json`);
      await quadOverlay(api(d.image), bboxCorners(d.bounds), `Plume ${p.gas} ${String(p.time).slice(0, 10)}`);
      NX.toast(`${d.gas_name || p.gas} plume, scale to ${num(d.scale_top_ppm_m, 0)} ppm m.${d.emission_kg_hr != null ? ` Emission estimate ${num(d.emission_kg_hr, 0)} kg/h.` : " No emission estimate."}`, "info", 9000);
    } catch (e) { NX.toast(e.status === 502 || !e.status ? "NASA's plume data is unavailable right now. " + (e.message || "") : e.message, "err", 8000); }
    finally { NX.busy(false); }
  };

  // ---------------------------------------------------------------------------------------------- change, time-lapse, mosaic
  T.fxScenes = () => {
    if (!needAccount()) return;
    const b = needBox(10, "The change map"); if (!b) return;
    run("#nx-t-chg-res", "Listing Sentinel-2 scenes of the area...", async (el) => {
      const r = await call("api/fx/scenes", { geometry: polyOf(b), start: $("#nx-t-chg-start").value || daysAgo(365), end: $("#nx-t-chg-end").value || iso(new Date()), max_cloud: 60 });
      T.scenes = r.scenes || [];
      if (T.scenes.length < 2) { el.innerHTML = `<div class="nx-muted">Fewer than two scenes of this area in that period. Widen the dates.</div>`; return; }
      const opt = (s) => `<option value="${esc(s.id)}">${esc(s.date)} - clear ${esc(num(s.clear_pct_of_area, 0))}% of the area</option>`;
      el.innerHTML = `<p class="nx-muted">${T.scenes.length} scenes (${esc(num(r.area_km2, 1))} km2). Pick the earlier and the later picture.</p>
        <label class="nx-muted">Before</label><select id="nx-t-chg-a" class="nx-input">${T.scenes.slice().reverse().map(opt).join("")}</select>
        <label class="nx-muted">After</label><select id="nx-t-chg-b" class="nx-input">${T.scenes.map(opt).join("")}</select>
        <div class="nx-row"><button class="nx-btn nx-primary" id="nx-t-chg-run">Make change map (uses one analysis)</button></div><div id="nx-t-chg-out"></div>`;
      $("#nx-t-chg-run").onclick = () => T.change(b, $("#nx-t-chg-a").value, $("#nx-t-chg-b").value);
    });
  };
  T.change = (b, before, after) => run("#nx-t-chg-out", "Computing the NDVI change map on the server...", async (el) => {
    const r = await call("api/fx/change", { geometry: polyOf(b), before, after, threshold: 0.1 });
    await quadOverlay(r.image, r.corners, `NDVI change ${r.before.date} to ${r.after.date}`);
    el.innerHTML = `<table class="nx-kv">
      <tr><td>Period</td><td>${esc(r.before.date)} to ${esc(r.after.date)}</td></tr>
      <tr><td>Vegetation loss (estimate)</td><td>${esc(num(r.loss_ha, 1))} ha</td></tr>
      <tr><td>Vegetation gain (estimate)</td><td>${esc(num(r.gain_ha, 1))} ha</td></tr>
      <tr><td>Stable</td><td>${esc(num(r.stable_ha, 1))} ha</td></tr>
      <tr><td>NDVI mean</td><td>${esc(num(r.ndvi_before_mean, 3))} to ${esc(num(r.ndvi_after_mean, 3))}</td></tr>
      <tr><td>Clear in both pictures</td><td>${esc(num(r.clear_both_pct, 0))}% of the area</td></tr>
    </table><p class="nx-muted">Hectares are pixel counts at 10 m (0.01 ha each), an estimate, not a survey. ${esc(r.rule || "")}</p>
    <div class="nx-row">${downloadButtons(r.downloads)}</div>`;
    wireDownloads(el, r.downloads || []);
  });
  T.timelapse = () => {
    if (!needAccount()) return;
    const b = needBox(10, "The time-lapse"); if (!b) return;
    run("#nx-t-tl-res", "Building the time-lapse on the server (can take a minute)...", async (el) => {
      const r = await call("api/fx/timelapse", { geometry: polyOf(b), start: $("#nx-t-chg-start").value || daysAgo(180), end: $("#nx-t-chg-end").value || iso(new Date()), vis: $("#nx-t-tl-vis").value, size: 512 });
      el.innerHTML = `<img src="${esc(api(r.url))}" alt="Time-lapse" style="width:100%;border-radius:6px;margin-top:6px"/>
        <p class="nx-muted">${r.frames} frames${r.skipped_cloudy ? `, ${r.skipped_cloudy} cloudy dates skipped` : ""}. ${esc(r.note || "")}</p>
        <div class="nx-row"><button class="nx-btn" id="nx-t-tl-save">Save GIF</button></div>`;
      $("#nx-t-tl-save").onclick = () => download(r.url, fileName(r.url), false).catch((e) => NX.toast(e.message, "err", 7000));
    });
  };
  T.mosaic = () => {
    if (!needAccount()) return;
    const b = needBox(10, "The mosaic"); if (!b) return;
    run("#nx-t-mos-res", "Building a cloud-free mosaic on the server (can take a few minutes)...", async (el) => {
      const r = await call("api/fx/mosaic", { geometry: polyOf(b), start: $("#nx-t-chg-start").value || daysAgo(30), end: $("#nx-t-chg-end").value || iso(new Date()) });
      await quadOverlay(r.images.true, r.corners, `Mosaic ${r.period.start} to ${r.period.end}`);
      el.innerHTML = `<table class="nx-kv">
        <tr><td>Period</td><td>${esc(r.period.start)} to ${esc(r.period.end)}</td></tr>
        <tr><td>Scenes used</td><td>${(r.scenes || []).length}</td></tr>
        <tr><td>Area with a clear view</td><td>${esc(num(r.coverage && r.coverage.pct_covered, 0))}%</td></tr>
        <tr><td>NDVI in the area (estimate)</td><td>mean ${esc(num(r.ndvi_in_area && r.ndvi_in_area.mean, 3))}</td></tr>
      </table><p class="nx-muted">${esc(r.product || "")}</p>
      <div class="nx-row"><button class="nx-btn" data-mv="false">False colour</button><button class="nx-btn" data-mv="ndvi">NDVI</button>${downloadButtons(r.downloads)}</div>`;
      $$("[data-mv]", el).forEach((bt) => (bt.onclick = () => quadOverlay(r.images[bt.dataset.mv], r.corners, `Mosaic ${bt.dataset.mv} ${r.period.end}`, { fit: false }).catch((e) => NX.toast(e.message, "err"))));
      wireDownloads(el, r.downloads || []);
    });
  };

  // ---------------------------------------------------------------------------------------------- the Tools tab
  T.drawPanel = () => {
    const tab = $("#nx-tab-server"); if (!tab) return;
    const today = iso(new Date());
    tab.innerHTML = `
      <div class="nx-box"><div class="nx-row" style="margin-top:0"><b style="flex:1">Link to the NexSat server</b><button class="nx-btn" id="nx-t-refresh">Refresh</button></div>
        <div id="nx-t-status"></div></div>
      <div class="nx-box"><b>Area</b><p class="nx-muted" id="nx-t-aoi"></p>
        <div class="nx-row"><button class="nx-btn" id="nx-t-draw">Draw area</button><button class="nx-btn" id="nx-t-clear">Clear area</button></div></div>
      <details class="nx-box" open><summary><b>Outline with the GPU (Segment Anything)</b></summary>
        <p class="nx-muted">Click a mine, quarry or field; the server outlines it on the newest clear Sentinel-2 picture. Uses one analysis.</p>
        <div class="nx-row"><button class="nx-btn nx-primary" data-out="mine">Outline a mine or site</button><button class="nx-btn" data-out="field">Outline a field</button></div>
        <div id="nx-t-out-res"></div></details>
      <details class="nx-box"><summary><b>Field analysis (5 m)</b></summary>
        <p class="nx-muted">Draw a box around one field (up to 5 km across). The server finds clear passes and makes true colour, NDVI, zones, NDWI and EVI layers.</p>
        <label class="nx-muted">Passes up to</label><input type="date" id="nx-t-field-end" class="nx-input" value="${today}" max="${today}"/>
        <div class="nx-row"><button class="nx-btn nx-primary" id="nx-t-passes">Find passes</button></div><div id="nx-t-field-res"></div></details>
      <details class="nx-box"><summary><b>Ships from radar (Sentinel-1)</b></summary>
        <p class="nx-muted">Draw a sea area up to about 50 km across. Detections come from radar and are estimates.</p>
        <label class="nx-muted">Day (optional)</label><input type="date" id="nx-t-ships-day" class="nx-input" max="${today}"/>
        <div class="nx-row"><button class="nx-btn nx-primary" id="nx-t-ships">Detect ships</button></div><div id="nx-t-ships-res"></div></details>
      <details class="nx-box"><summary><b>Methane and CO2 plumes (NASA EMIT)</b></summary>
        <p class="nx-muted">Confirmed plume records for the drawn area, or the map view if none is drawn.</p>
        <div class="nx-row" id="nx-t-gas-gases"><label><input type="checkbox" value="ch4" checked/> Methane</label><label><input type="checkbox" value="co2" checked/> CO2</label></div>
        <div class="nx-row"><label class="nx-muted">From<input type="date" id="nx-t-gas-start" class="nx-input" value="${daysAgo(365)}"/></label><label class="nx-muted">To<input type="date" id="nx-t-gas-end" class="nx-input" value="${today}" max="${today}"/></label></div>
        <div class="nx-row"><button class="nx-btn nx-primary" id="nx-t-gas">Search plumes</button></div><div id="nx-t-gas-res"></div></details>
      <details class="nx-box"><summary><b>Change map, time-lapse and mosaic</b></summary>
        <p class="nx-muted">Draw an area up to about 10 km across. Each result uses one analysis.</p>
        <div class="nx-row"><label class="nx-muted">From<input type="date" id="nx-t-chg-start" class="nx-input" value="${daysAgo(365)}"/></label><label class="nx-muted">To<input type="date" id="nx-t-chg-end" class="nx-input" value="${today}" max="${today}"/></label></div>
        <div class="nx-row"><button class="nx-btn nx-primary" id="nx-t-chg">Change map: list scenes</button></div><div id="nx-t-chg-res"></div>
        <div class="nx-row"><select id="nx-t-tl-vis" class="nx-input" style="flex:1"><option value="true">True colour</option><option value="false">False colour</option><option value="ndvi">NDVI</option></select><button class="nx-btn" id="nx-t-tl">Make time-lapse</button></div><div id="nx-t-tl-res"></div>
        <div class="nx-row"><button class="nx-btn" id="nx-t-mos">Make cloud-free mosaic</button></div><div id="nx-t-mos-res"></div></details>
      <div class="nx-box nx-muted">These tools run on the NexSat server and its GPU, not on this PC. Results are estimates from satellite data. Mine checks, sea routes, NISAR and the live layers are on the NexSat web platform.</div>`;
    $("#nx-t-refresh").onclick = T.refreshStatus;
    $("#nx-t-draw").onclick = async () => { await NX.stac.drawBox(); drawAoiLine(); };
    $("#nx-t-clear").onclick = () => { const S = NX.stac; if (S.aoiLayer) NX.map.removeLayer(S.aoiLayer); S.aoi = null; S.aoiLayer = null; drawAoiLine(); };
    $$("[data-out]", tab).forEach((b) => (b.onclick = () => T.outline(b.dataset.out)));
    $("#nx-t-passes").onclick = T.findPasses;
    $("#nx-t-ships").onclick = () => T.ships();
    $("#nx-t-gas").onclick = () => T.plumes();
    $("#nx-t-chg").onclick = T.fxScenes;
    $("#nx-t-tl").onclick = T.timelapse;
    $("#nx-t-mos").onclick = T.mosaic;
    drawAoiLine();
    T.refreshStatus();
  };

  // ---------------------------------------------------------------------------------------------- the agent
  const ACTION_TEXT = {
    show_ocean: "the ocean forecast", show_sea_route: "the sea route", live_layers: "the live layers", show_mines: "the mine atlas", show_nisar: "NISAR",
    show_cryo: "the snow and ice layers", set_basemap: "the basemap", compare_scenes: "the scene comparison", show_gas_scene: "the near-real-time gas pass", open_panel: "that panel",
  };
  function agentContext() {
    const v = NX.map.getBounds(), c = NX.map.getCenter(), a = aoi();
    const ctx = { view_bbox: bboxOf(v), zoom: NX.map.getZoom(), center: [+c.lng.toFixed(5), +c.lat.toFixed(5)], dates: { start: daysAgo(60), end: iso(new Date()) },
      basemap: "esri", layers_on: [], plan: (NX.account && NX.account.plan) || "", client: "NexSat Desktop" };
    if (a) { ctx.aoi_bbox = bboxOf(a); ctx.aoi = polyOf(a); }
    const res = (NX.stac && NX.stac.results) || [];
    if (res.length) ctx.scenes_in_list = res.slice(0, 12).map((r) => ({ id: r.id, collection: r.collection, date: r.date, cloud: r.cloud }));
    return ctx;
  }
  async function applyAction(a) {
    const L = NX.L, S = NX.stac;
    try {
      if (a.type === "fly_to") {
        if (a.bbox) NX.map.fitBounds([[a.bbox[1], a.bbox[0]], [a.bbox[3], a.bbox[2]]], { maxZoom: a.zoom || 16 });
        else if (a.lon != null) NX.map.setView([a.lat, a.lon], a.zoom || 12);
      } else if (a.type === "set_area" && a.bbox) {
        const b = L.latLngBounds([a.bbox[1], a.bbox[0]], [a.bbox[3], a.bbox[2]]);
        S.setAoi(b); NX.map.fitBounds(b, { padding: [30, 30] }); drawAoiLine();
      } else if (a.type === "clear_area") { if (S.aoiLayer) NX.map.removeLayer(S.aoiLayer); S.aoi = null; S.aoiLayer = null; drawAoiLine(); }
      else if (a.type === "show_outline") { NX.showTab("server"); await T.outlineAt(a.lon, a.lat, a.mode || "mine"); }
      else if (a.type === "show_sar_ships") { NX.showTab("server"); await T.ships(a.bbox, a.day); }
      else if (a.type === "show_plumes") { NX.showTab("server"); await T.plumes({ bbox: a.bbox, start: a.start, end: a.end, gases: a.gases, focus: a.focus_plume_id }); }
      else if (a.type === "show_imagery") {
        NX.showTab("stac");
        const col = (a.collections && a.collections[0]) || "sentinel-2-l2a";
        const items = await S.search({ source: "nexsat", collection: col, start: a.start || daysAgo(60), end: a.end || iso(new Date()), cloud: a.max_cloud == null ? 30 : a.max_cloud });
        const pick = (a.scene_id && S.results.find((r) => r.id === a.scene_id)) || S.results[0];
        if (items && pick) S.showNexsatTiles(pick, a.render);
      } else return `Not shown here: ${ACTION_TEXT[a.type] || a.type} is on the NexSat web platform.`;
    } catch (e) { return `Could not complete "${a.type}": ${e.message}`; }
    return null;
  }
  function drawChat() {
    const log = $("#nx-a-log"); if (!log) return;
    log.innerHTML = T.chat.length ? T.chat.map((m) => `<div class="nx-msg nx-msg-${m.role}">${esc(m.text).replace(/\n/g, "<br/>")}${m.meta ? `<div class="nx-muted">${esc(m.meta)}</div>` : ""}</div>`).join("")
      : `<p class="nx-muted">Ask about what is on the map, for example "outline the mine at the centre of the map", "any methane plumes here in the last year?" or "show ships in my area". The agent runs on the NexSat server and can move the map and run the tools for you.</p>`;
    log.scrollTop = log.scrollHeight;
  }
  T.ask = async (text) => {
    text = String(text || "").trim();
    if (!text || T.asking || !needAccount()) return;
    T.asking = true;
    T.chat.push({ role: "user", text });
    T.chat.push({ role: "wait", text: "The agent is working (up to a minute)..." });
    drawChat();
    try {
      const messages = T.chat.filter((m) => m.role === "user" || m.role === "model").map((m) => ({ role: m.role, text: m.text }));
      const r = await call("api/agent", { messages, context: agentContext() });
      T.chat.pop();
      const tools = (r.steps || []).map((s) => s.tool).filter(Boolean);
      T.chat.push({ role: "model", text: r.reply || "(no reply)", meta: [tools.length ? "Used: " + tools.join(", ") : "", r.seconds ? `${num(r.seconds, 0)} s` : ""].filter(Boolean).join(" - ") });
      drawChat();
      for (const a of r.actions || []) {
        const note = await applyAction(a);
        if (note) { T.chat.push({ role: "note", text: note }); drawChat(); }
      }
    } catch (e) {
      T.chat.pop();
      T.chat.push({ role: "note", text: e.status === 502 || !e.status ? "The agent is unavailable right now. " + (e.message || "") : e.message });
      drawChat();
    } finally { T.asking = false; }
  };
  T.drawAgent = () => {
    const tab = $("#nx-tab-agent"); if (!tab) return;
    tab.innerHTML = `<div class="nx-box nx-chat"><div id="nx-a-log"></div>
      <textarea id="nx-a-in" class="nx-input" rows="3" placeholder="Ask the NexSat agent..."></textarea>
      <div class="nx-row"><button class="nx-btn nx-primary" id="nx-a-send">Ask</button><button class="nx-btn" id="nx-a-new">New conversation</button></div>
      <p class="nx-muted">Answers come from an AI model using NexSat's tools and satellite data. Numbers are estimates; check them before relying on them.</p></div>`;
    const send = () => { const i = $("#nx-a-in"); const v = i.value; i.value = ""; T.ask(v); };
    $("#nx-a-send").onclick = send;
    $("#nx-a-in").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
    $("#nx-a-new").onclick = () => { T.chat = []; drawChat(); };
    drawChat();
  };

  T.onAccount = () => { if ($("#nx-t-status")) T.refreshStatus(); };
  T.init = () => { T.drawPanel(); T.drawAgent(); };
  T._quadOverlay = quadOverlay; // used by the self test
})();
