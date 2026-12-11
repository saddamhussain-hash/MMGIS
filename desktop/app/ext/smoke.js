// NexSat Desktop - self test, run only with --smoke-test[=folder]. Exercises the main features and writes results.json
// plus screenshots, then quits. Used to check an installed build without clicking.
(function () {
  "use strict";
  const NX = window.NX;
  NX.smoke = {
    // --account-test: a person has signed in already; check what the app did with that sign-in, then sign out.
    async account(cfg) {
      const D = NX.desktop, out = { started: new Date().toISOString(), kind: "account", steps: [] };
      const step = async (name, fn) => {
        try { out.steps.push({ name, ok: true, detail: await fn() }); } catch (e) { out.steps.push({ name, ok: false, error: String(e && e.message || e) }); }
        await D.smoke.write("account-results.json", JSON.stringify(out, null, 2));
      };
      let st = null;
      for (let i = 0; i < 40 && !(st && st.user && st.signedIn); i++) { await NX.sleep(1000); st = await D.keyStatus(); }
      await step("signed in with an account, key received", async () => {
        if (!st.user) throw new Error("no account is signed in on this profile");
        if (!st.signedIn) throw new Error("signed in, but no access key was received");
        if (!/^.{0,6}[*.\u2022]+.{0,6}$/.test(st.masked) && st.masked.length > 16) throw new Error("the key shown is not masked");
        return { email: st.user.email.replace(/^(.).*(@.*)$/, "$1***$2"), plan: st.plan, masked: st.masked, verified: st.verified };
      });
      await step("key stored encrypted, sign-in stored", async () => {
        const f = await D.smoke.accountFacts();
        if (!f.keyFile || f.keyFilePlain) throw new Error("the key file is missing or holds the key in plain text");
        if (!f.keyMatchesStored) throw new Error("the stored key does not decrypt to the key in use");
        return f;
      });
      await step("account panel shows plan and masked key", async () => {
        NX.accountDialog();
        await NX.sleep(800);
        const m = document.querySelector(".nx-modal");
        if (!m) throw new Error("the account panel did not open");
        const t = m.innerText, rows = [...m.querySelectorAll(".nx-acc-row")].map((r) => r.innerText.replace(/\s+/g, " ").trim());
        if (!/Plan/.test(t) || !m.querySelector("[data-copy]") || !/Sign out/.test(t)) throw new Error("plan, Copy key or Sign out is missing");
        await D.smoke.shot("account-panel.png");
        [...m.querySelectorAll("button")].find((b) => b.textContent === "Close").click();
        return { rows };
      });
      await step("keyed NexSat request succeeds", async () => {
        const r = await NX.fetchJson(NX.u("nexsat-api/api/collections"));
        const a = await NX.fetchJson(NX.u("nexsat-api/api/account"));
        if (!st.plan || (a.plan_name || a.plan) !== st.plan) throw new Error("the account answer does not match the signed-in plan");
        return { collections: r.length, plan: a.plan_name || a.plan };
      });
      await step("licence status accepted", async () => {
        const t = await D.account.terms();
        if (!t) throw new Error("the server did not answer the licence status");
        if (!t.accepted) throw new Error("licence version " + t.version + " is not recorded as accepted for this account");
        return t;
      });
      await step("nothing secret in the logs", async () => {
        const f = await D.smoke.accountFacts();
        if (f.keyInLogs || f.tokenInLogs) throw new Error("a key or token was found in a log file");
        return { keyInLogs: f.keyInLogs, tokenInLogs: f.tokenInLogs };
      });
      await step("sign out clears the key", async () => {
        const after = await D.clearKey();
        const f = await D.smoke.accountFacts();
        if (after.user || after.signedIn || f.keyInMemory || f.keyFile || f.signInFile) throw new Error("something was left after sign out: " + JSON.stringify(f));
        let status = 0;
        try { await NX.fetchJson(NX.u("nexsat-api/api/sar/ships"), { method: "POST", body: JSON.stringify({ bbox: [74.86, 24.46, 74.88, 24.48] }) }); } catch (e) { status = e.status || 0; }
        if (status !== 401) throw new Error("a server tool answered HTTP " + status + " after sign out");
        return { signedOut: true, serverToolAfter: status };
      });
      out.ok = out.steps.every((s) => s.ok);
      await D.smoke.write("account-results.json", JSON.stringify(out, null, 2));
      D.smoke.done(out.ok ? 0 : 1);
    },
    async run(cfg) {
      if (cfg && cfg.account) return NX.smoke.account(cfg);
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
      await step("server link status", async () => {
        NX.showTab("server");
        await NX.server.refreshStatus();
        const st = NX.server.status;
        if (!st.health || !st.health.ok) throw new Error("NexSat server health check failed: " + JSON.stringify(st.health));
        return { server: "connected", sam: st.sam && { model: st.sam.model, weights: st.sam.weights, loaded: st.sam.loaded, device: st.sam.device, error: st.sam._error },
          ocean: st.ocean && (st.ocean._error || st.ocean.available), ships: st.ships && (st.ships._error || st.ships.live_ais) };
      });
      await shot("09-server-tools.png");
      await step("server picture placed by its four corners", async () => {
        const c = document.createElement("canvas"); c.width = 40; c.height = 20;
        const g = c.getContext("2d"); g.fillStyle = "#e11d48"; g.fillRect(0, 0, 40, 20);
        const corners = [[74.86, 24.48], [74.88, 24.481], [74.881, 24.47], [74.861, 24.469]]; // slightly rotated, as a UTM grid is
        const it = await NX.server._quadOverlay(c.toDataURL(), corners, "self test overlay", { fit: false });
        const b = it.layer.getBounds();
        const ok = Math.abs(b.getWest() - 74.86) < 1e-6 && Math.abs(b.getEast() - 74.881) < 1e-6 && Math.abs(b.getNorth() - 24.481) < 1e-5 && Math.abs(b.getSouth() - 24.469) < 1e-5;
        NX.files.removeLayer(it.layer);
        if (!ok) throw new Error("overlay bounds are wrong: " + b.toBBoxString());
        return { bounds: b.toBBoxString() };
      });
      await step("account: wrong sign-in is refused", async () => {
        const before = await D.keyStatus();
        const r = await D.login("selftest@nexsat-desktop.invalid", "Not-a-real-password-0");
        const after = await D.keyStatus();
        if (r.ok) throw new Error("a made-up account was accepted");
        if (!!before.user !== !!after.user) throw new Error("a refused sign-in changed the signed-in state");
        return { refused: true, reason: r.reason };
      });
      await step("account dialog: sign up, verify, log in, forgot password", async () => {
        if (NX.account && (NX.account.user || NX.account.signedIn)) return { skipped: "an account or key is signed in on this PC" };
        await NX.accountDialog("signup");
        const m = document.querySelector("#nx-acc");
        if (!m) throw new Error("the account dialog did not open");
        const tabs = [...m.querySelectorAll(".nx-acc-tabs [data-go]")].map((b) => b.textContent.trim());
        if (tabs.join("|") !== "Sign up|Log in|Forgot password") throw new Error("tabs are " + tabs.join("|"));
        const f = m.querySelector('[data-f="signup"]');
        if (!f || !f.terms || !f.org || !f.pw) throw new Error("the sign-up form is incomplete");
        await new Promise((r) => setTimeout(r, 600));
        const go = f.querySelector(".nx-acc-go").getBoundingClientRect(), box = m.querySelector(".nx-modal-b");
        const fits = go.bottom <= innerHeight && box.scrollHeight <= box.clientHeight + 1;
        if (!fits && innerHeight >= 700) throw new Error("the Create account button is not visible without scrolling");
        await shot("15-account-signup.png");
        // Nothing below creates an account: each request is one the app or the sign-in service must refuse.
        const noTerms = await D.account.signup({ name: "Self Test", email: "selftest@nexsat-desktop.invalid", org: "", password: "Abcdef12", accepted: false });
        if (noTerms.ok) throw new Error("sign-up went ahead without the licence being accepted");
        const badCode = await D.account.confirm("selftest@nexsat-desktop.invalid", "000000");
        if (badCode.ok) throw new Error("a wrong verification code was accepted");
        if (/unavailable/i.test(badCode.reason || "")) throw new Error("the sign-in service was not reached: " + badCode.reason);
        const noKey = await D.account.copyKey();
        if (noKey.ok) throw new Error("Copy key worked with no key");
        if ((await D.account.terms()) !== null) throw new Error("licence status was answered while signed out");
        m.querySelector('.nx-acc-tabs [data-go="forgot"]').click();
        if (!m.querySelector('[data-f="forgot"]')) throw new Error("the forgot password view did not open");
        m.querySelector('.nx-acc-tabs [data-go="login"]').click();
        if (!m.querySelector('[data-f="login"]') || !m.querySelector('[data-f="key"]')) throw new Error("the log in view is incomplete");
        await shot("16-account-login.png");
        m.remove();
        return { tabs, fits, window: innerWidth + "x" + innerHeight, withoutTerms: noTerms.reason, wrongCode: badCode.code };
      });
      await step("server tools refuse when signed out", async () => {
        if (NX.account && NX.account.user) return { skipped: "an account is signed in on this PC" };
        let status = 0, detail = "";
        try { await NX.fetchJson(NX.u("nexsat-api/api/sar/ships"), { method: "POST", body: JSON.stringify({ bbox: [74.86, 24.46, 74.88, 24.48] }) }); }
        catch (e) { status = e.status || 0; detail = e.message; }
        if (status !== 401) throw new Error("expected the server to ask for a login, got HTTP " + status + " " + detail);
        return { status, detail };
      });
      NX.showTab("agent");
      await shot("10-agent.png");
      out.finished = new Date().toISOString();
      out.ok = out.steps.every((s) => s.ok);
      await D.smoke.write("results.json", JSON.stringify(out, null, 2));
      D.smoke.done(out.ok ? 0 : 1);
    },
  };
})();
