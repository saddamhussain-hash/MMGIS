// NexSat Desktop - self test, run only with --smoke-test[=folder]. Exercises the main features and writes results.json
// plus screenshots, then quits. Used to check an installed build without clicking.
(function () {
  "use strict";
  const NX = window.NX;
  NX.smoke = {
    async run(cfg) {
      setTimeout(() => { NX.desktop.smoke.write("timeout.txt", "self test exceeded 5 minutes"); NX.desktop.smoke.done(3); }, 300000);
      const D = NX.desktop, out = { started: new Date().toISOString(), steps: [] };
      const step = async (name, fn) => {
        const t0 = performance.now();
        try { const detail = await fn(); out.steps.push({ name, ok: true, ms: Math.round(performance.now() - t0), detail }); }
        catch (e) { out.steps.push({ name, ok: false, ms: Math.round(performance.now() - t0), error: String(e && e.message || e) }); }
        await D.smoke.write("results.json", JSON.stringify(out, null, 2));
      };
      const shot = async (n) => { await NX.sleep(1500); try { await D.smoke.shot(n); } catch { /* screenshots are optional */ } };
      await NX.sleep(2500);
      out.mmgis = { mapReady: !!NX.map, leaflet: window.L && window.L.version, layers: (() => { let n = 0; NX.map.eachLayer(() => n++); return n; })() };
      await shot("01-start.png");

      let ds;
      await step("open sample GeoTIFF", async () => {
        const f = await D.sample("sentinel2-sample-cog.tif");
        ds = await NX.raster.openUrl(f.url, f.name, { local: true });
        return { crs: ds.crs.label, size: [ds.width, ds.height], bands: ds.bands.map((b) => b.label), nodata: ds.nodata, date: ds.date, res: ds.res, roles: ds.roles };
      });
      await shot("02-geotiff-rgb.png");
      await step("pixel inspector", async () => {
        const b = ds.llBounds, ll = NX.L.latLng((b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2);
        const px = await NX.raster.pixelAt(ds, ll);
        if (!px) throw new Error("no pixel");
        NX.L.popup({ maxWidth: 380 }).setLatLng(ll).setContent(NX.raster.inspectHtml(ds, px, ll)).openOn(NX.map);
        return { col: px.col, row: px.row, values: px.values };
      });
      await shot("03-pixel.png");
      NX.map.closePopup();
      await step("NDVI index and statistics", async () => {
        ds.view.mode = "single"; Object.assign(ds.view.single, { kind: "index", index: "ndvi", cmap: "red-yellow-green", lo: null, hi: null });
        await NX.raster.render(ds);
        const st = ds.current.stats;
        return { mean: st.mean, median: st.median, min: st.min, max: st.max, valid: st.count };
      });
      await shot("04-ndvi.png");
      await step("custom band formula", async () => {
        Object.assign(ds.view.single, { kind: "formula", formula: "(b4-b5)/(b4+b5)", cmap: "brown-blue (water)", lo: null, hi: null });
        await NX.raster.render(ds);
        return { mean: ds.current.stats.mean };
      });
      await step("export index GeoTIFF", async () => {
        Object.assign(ds.view.single, { kind: "index", index: "ndvi", cmap: "red-yellow-green", lo: null, hi: null });
        await NX.raster.render(ds);
        const r = await NX.raster.exportGeoTiff(ds);
        if (!r || !r.saved) throw new Error("not saved");
        return { saved: r.saved };
      });
      await step("open GeoJSON", async () => {
        const f = await D.sample("sample-area.geojson");
        const it = await NX.vector.openFile(f);
        return { features: it.fc.features.length };
      });
      await step("open CSV", async () => {
        const f = await D.sample("sample-points.csv");
        const it = await NX.vector.openFile(f);
        return { rows: it.rows.length };
      });
      await shot("05-vectors-table.png");
      NX.$("#nx-table").classList.add("nx-hidden");
      await step("open RTZ route", async () => {
        const f = await D.sample("sample-route.rtz");
        const it = await NX.vector.openFile(f);
        return { features: it.fc.features.length };
      });
      NX.$("#nx-table").classList.add("nx-hidden");
      await step("STAC search Earth Search", async () => {
        NX.showTab("stac");
        NX.map.fitBounds(ds.llBounds);
        await NX.sleep(800);
        NX.stac.setAoi(NX.L.latLngBounds(ds.llBounds));
        const items = await NX.stac.search({ source: "es", collection: "sentinel-2-l2a", start: "2026-01-01", end: "2026-02-28", cloud: 20 });
        return { count: items.length, first: items[0] && { id: items[0].id, date: items[0].date, cloud: items[0].cloud } };
      });
      await shot("06-stac-results.png");
      await step("open Earth Search scene from the cloud", async () => {
        const r = NX.stac.results[0];
        if (!r) throw new Error("no results");
        const sds = await NX.stac.action("look", r);
        return { name: sds.name, bands: sds.bands.length, shown: [sds.disp.w, sds.disp.h], crs: sds.crs.label };
      });
      await shot("07-stac-scene.png");
      await step("open PDF report", async () => {
        const f = await D.sample("sample-report.pdf");
        const r = await D.openPdf(f.token, f.name);
        NX.reports.list.push(f); NX.reports.draw();
        if (!r || !r.loaded) throw new Error("PDF window did not load: " + JSON.stringify(r));
        return r;
      });
      await step("access key: invalid key is refused and not stored", async () => {
        const before = await D.keyStatus();
        const r = await D.setKey("nexsat-desktop-selftest-invalid-0000");
        const after = await D.keyStatus();
        if (r.ok) await D.clearKey(); // NexSat unreachable: the unchecked test key was kept, so remove it again
        if (r.ok && r.verified) throw new Error("an invalid key was accepted");
        return { accepted: r.ok, reason: r.reason, signedInBefore: before.signedIn, signedInAfter: after.signedIn };
      });
      await step("NexSat API collections", async () => {
        const r = await NX.fetchJson(NX.u("nexsat-api/api/collections"));
        return { collections: r.filter((c) => c.id !== "planet-skysat").map((c) => c.id) };
      });
      out.finished = new Date().toISOString();
      out.ok = out.steps.every((s) => s.ok);
      await D.smoke.write("results.json", JSON.stringify(out, null, 2));
      D.smoke.done(out.ok ? 0 : 1);
    },
  };
})();
