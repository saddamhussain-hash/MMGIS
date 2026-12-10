// NexSat Desktop - shared helpers and the panel shell. Attaches to MMGIS's Leaflet map via window.mmgisAPI.
(function () {
  "use strict";
  const NX = (window.NX = window.NX || {});
  const D = window.nexsatDesktop || null; // preload bridge (absent when opened in a plain browser)
  NX.desktop = D;

  // ---------------------------------------------------------------------------------------------- small helpers
  NX.$ = (sel, root = document) => root.querySelector(sel);
  NX.$$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  NX.esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  NX.el = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  NX.fmt = (v, d = 4) => {
    if (v == null || Number.isNaN(v)) return "-";
    if (typeof v !== "number") return String(v);
    if (Number.isInteger(v)) return v.toLocaleString("en-US");
    const a = Math.abs(v);
    return a !== 0 && (a < 1e-3 || a >= 1e7) ? v.toExponential(3) : (+v.toFixed(d)).toString();
  };
  NX.bytes = (n) => (n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(2) + " GB");
  NX.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Local NexSat services (files, proxy, NexSat API with the key). On the hosted MMGIS page they are reached through the
  // app's private nexsat:// channel; in the offline map they sit on the same local server as the page.
  NX.base = window.NEXSAT_BASE || "/";
  NX.hosted = NX.base !== "/";
  NX.u = (p) => NX.base + String(p).replace(/^\/+/, "");
  NX.proxied = (url) => (/^https?:\/\//.test(url) ? NX.u("proxy?url=" + encodeURIComponent(url)) : url);

  // Fetch JSON with a clear "unavailable" error instead of made-up content.
  NX.fetchJson = async (url, opts = {}) => {
    let r;
    try {
      r = await fetch(url, { ...opts, headers: { Accept: "application/json", ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) } });
    } catch (e) {
      throw new Error("unavailable (no connection)");
    }
    let body = null;
    try { body = await r.json(); } catch { /* not json */ }
    if (!r.ok) {
      const msg = (body && (body.detail || body.description || body.error || body.message)) || `HTTP ${r.status}`;
      const err = new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
      err.status = r.status;
      throw err;
    }
    return body;
  };

  // ---------------------------------------------------------------------------------------------- status / toast
  NX.toast = (msg, kind = "info", ms = 4500) => {
    const box = NX.$("#nx-toasts");
    if (!box) return;
    const t = NX.el(`<div class="nx-toast nx-${kind}">${NX.esc(msg)}</div>`);
    box.appendChild(t);
    setTimeout(() => t.remove(), ms);
    if (kind === "err") console.warn("NexSat:", msg);
  };
  NX.busy = (on, msg) => {
    const b = NX.$("#nx-busy");
    if (!b) return;
    b.style.display = on ? "flex" : "none";
    if (msg) NX.$("#nx-busy-msg").textContent = msg;
  };

  // ---------------------------------------------------------------------------------------------- modal
  NX.modal = (title, html, buttons = [{ label: "Close" }]) => new Promise((resolve) => {
    const m = NX.el(`<div class="nx-modal-back"><div class="nx-modal" role="dialog" aria-label="${NX.esc(title)}">
      <div class="nx-modal-h">${NX.esc(title)}</div><div class="nx-modal-b">${html}</div><div class="nx-modal-f"></div></div></div>`);
    const f = NX.$(".nx-modal-f", m);
    buttons.forEach((b, i) => {
      const btn = NX.el(`<button class="nx-btn ${b.primary ? "nx-primary" : ""}">${NX.esc(b.label)}</button>`);
      btn.onclick = async () => {
        if (b.onClick) { const keep = await b.onClick(m); if (keep === false) return; }
        m.remove(); resolve(i);
      };
      f.appendChild(btn);
    });
    m.addEventListener("keydown", (e) => { if (e.key === "Escape") { m.remove(); resolve(-1); } });
    document.body.appendChild(m);
    const inp = NX.$("input,select", m) || NX.$("button", m);
    if (inp) inp.focus();
  });

  // ---------------------------------------------------------------------------------------------- the panel
  const TABS = [["layers", "Add layers"], ["files", "Files"], ["raster", "Raster"], ["stac", "Catalogue"], ["server", "Tools"], ["agent", "Agent"], ["reports", "Reports"]];

  function buildShell() {
    const shell = NX.el(`<div id="nx-root">
      <button id="nx-toggle" title="NexSat panel (Ctrl+B)">NexSat</button>
      <aside id="nx-panel" class="open">
        <header id="nx-head">
          <div class="nx-brand"><span class="nx-logo"></span><div><b>NexSat</b><small>Satellite intelligence on your desktop</small></div></div>
          <button id="nx-account" class="nx-chip" title="NexSat access key">Sign in</button>
        </header>
        <nav id="nx-tabs">${TABS.map(([k, l]) => `<button data-tab="${k}">${l}</button>`).join("")}</nav>
        <div id="nx-body">${TABS.map(([k]) => `<section class="nx-tab" id="nx-tab-${k}"></section>`).join("")}</div>
        <footer id="nx-foot">Satellite-derived values are estimates. <a href="#" id="nx-about-link">About</a></footer>
      </aside>
      <div id="nx-table" class="nx-hidden">
        <div id="nx-table-h"><b id="nx-table-title"></b><input id="nx-table-filter" placeholder="Filter rows" />
          <span id="nx-table-count"></span><button class="nx-btn nx-small" id="nx-table-csv">Save CSV</button>
          <button class="nx-btn nx-small" id="nx-table-close">Close</button></div>
        <div id="nx-table-b"></div>
        <div id="nx-table-note">Values from satellite analyses are estimates.</div>
      </div>
      <div id="nx-drop"><div>Drop GeoTIFF, GeoJSON, CSV, GPX, KML, RTZ or PDF files</div></div>
      <div id="nx-busy"><div class="nx-spin"></div><span id="nx-busy-msg">Working</span></div>
      <div id="nx-toasts"></div>
    </div>`);
    document.body.appendChild(shell);
    NX.$$("#nx-tabs button").forEach((b) => (b.onclick = () => NX.showTab(b.dataset.tab)));
    NX.$("#nx-toggle").onclick = () => NX.togglePanel();
    NX.$("#nx-account").onclick = () => NX.accountDialog();
    NX.$("#nx-about-link").onclick = (e) => { e.preventDefault(); NX.about(); };
    NX.$("#nx-table-close").onclick = () => NX.$("#nx-table").classList.add("nx-hidden");
  }

  NX.embed = !!window.NEXSAT_EMBED; // true when the panel is shown inside MMGIS's own tool panel (native tools)
  NX.showTab = (k) => {
    NX.$$("#nx-tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === k));
    NX.$$(".nx-tab").forEach((s) => s.classList.toggle("active", s.id === "nx-tab-" + k));
    NX.activeTab = k;
    if (NX.embed) { if (!NX.mounted || !NX.mounted.includes(k)) NX.requestTool(k); return; }
    NX.$("#nx-panel").classList.add("open");
    document.body.classList.add("nx-panel-open");
  };
  // Native-tool mode: an MMGIS tool mounts the panel into #toolPanel and names the tabs it owns.
  const TOOL_OF = { layers: "NexSatFiles", files: "NexSatFiles", reports: "NexSatFiles", raster: "NexSatRaster", stac: "NexSatCatalogue", server: "NexSatServer", agent: "NexSatServer" };
  NX.mount = (host, tabs) => {
    // The compiled Files tool names two tabs; Add layers belongs with them and comes first.
    if (tabs.includes("files") && !tabs.includes("layers")) tabs = ["layers", ...tabs];
    const p = NX.$("#nx-panel");
    host.appendChild(p);
    p.classList.add("open");
    NX.mounted = tabs;
    NX.$$("#nx-tabs button").forEach((b) => (b.style.display = tabs.includes(b.dataset.tab) ? "" : "none"));
    NX.$("#nx-tabs").style.display = tabs.length > 1 ? "" : "none";
    NX.showTab(tabs.includes(NX.activeTab) ? NX.activeTab : tabs[0]);
  };
  NX.unmount = () => { NX.mounted = null; NX.$("#nx-root").appendChild(NX.$("#nx-panel")); NX.$("#nx-panel").classList.remove("open"); };
  NX.requestTool = (tab) => {
    const tc = window.ToolController_, name = TOOL_OF[tab];
    try { if (tc && tc.openTool && name) tc.openTool(name); } catch (e) { /* tool not enabled for this mission */ }
    setTimeout(() => { if (!NX.mounted || !NX.mounted.includes(tab)) NX.toast("Turn on the NexSat tools for this mission in Configure > Tools to see this panel.", "info", 9000); }, 1500);
  };
  NX.togglePanel = () => {
    if (NX.embed) return NX.requestTool(NX.activeTab || "files");
    const p = NX.$("#nx-panel");
    p.classList.toggle("open");
    document.body.classList.toggle("nx-panel-open", p.classList.contains("open"));
    setTimeout(() => NX.map && NX.map.invalidateSize(), 250);
  };

  // ---------------------------------------------------------------------------------------------- attribute table
  NX.showTable = (title, rows, opts = {}) => {
    const box = NX.$("#nx-table");
    box.classList.remove("nx-hidden");
    NX.$("#nx-table-title").textContent = title;
    const cols = opts.columns || Array.from(rows.slice(0, 200).reduce((s, r) => { Object.keys(r).forEach((k) => s.add(k)); return s; }, new Set()));
    let sortCol = null, sortDir = 1;
    const filter = NX.$("#nx-table-filter");
    filter.value = "";
    const cell = (v) => (typeof v === "object" && v !== null ? JSON.stringify(v) : v);
    const draw = () => {
      const q = filter.value.trim().toLowerCase();
      let list = rows.map((r, i) => ({ r, i }));
      if (q) list = list.filter(({ r }) => cols.some((c) => String(r[c] ?? "").toLowerCase().includes(q)));
      if (sortCol) {
        list.sort((a, b) => {
          const x = a.r[sortCol], y = b.r[sortCol];
          const nx = parseFloat(x), ny = parseFloat(y);
          if (!Number.isNaN(nx) && !Number.isNaN(ny)) return (nx - ny) * sortDir;
          return String(x ?? "").localeCompare(String(y ?? "")) * sortDir;
        });
      }
      const shown = list.slice(0, 3000);
      NX.$("#nx-table-count").textContent = `${list.length.toLocaleString()} of ${rows.length.toLocaleString()} rows` + (list.length > shown.length ? " (first 3,000 shown)" : "");
      NX.$("#nx-table-b").innerHTML = `<table><thead><tr>${cols.map((c) => `<th data-c="${NX.esc(c)}">${NX.esc(c)}${sortCol === c ? (sortDir > 0 ? " (asc)" : " (desc)") : ""}</th>`).join("")}</tr></thead>
        <tbody>${shown.map(({ r, i }) => `<tr data-i="${i}">${cols.map((c) => `<td>${NX.esc(cell(r[c]))}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      NX.$$("#nx-table-b th").forEach((th) => (th.onclick = () => { const c = th.dataset.c; sortDir = sortCol === c ? -sortDir : 1; sortCol = c; draw(); }));
      NX.$$("#nx-table-b tbody tr").forEach((tr) => (tr.onclick = () => {
        NX.$$("#nx-table-b tr.sel").forEach((x) => x.classList.remove("sel"));
        tr.classList.add("sel");
        if (opts.onRow) opts.onRow(+tr.dataset.i);
      }));
    };
    filter.oninput = draw;
    NX.$("#nx-table-csv").onclick = () => {
      const csv = window.Papa.unparse(rows.map((r) => Object.fromEntries(cols.map((c) => [c, cell(r[c])]))));
      NX.saveBytes((title.replace(/[^\w.-]+/g, "_") || "table") + ".csv", new TextEncoder().encode(csv));
    };
    draw();
  };

  NX.saveBytes = async (name, bytes, open = false) => {
    const ab = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    if (D) return D.save(name, ab, open);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([ab]));
    a.download = name;
    a.click();
    return null;
  };

  // ---------------------------------------------------------------------------------------------- account / key
  NX.account = { signedIn: false };
  NX.renderAccount = (st) => {
    NX.account = st || { signedIn: false };
    const b = NX.$("#nx-account");
    if (!b) return;
    const u = st && st.user;
    if (u) { b.textContent = (u.name || u.email || "Account") + (st.plan ? " - " + st.plan : ""); b.classList.add("nx-on"); }
    else if (st && st.signedIn) { b.textContent = "Key " + st.masked + (st.plan ? " - " + st.plan : ""); b.classList.add("nx-on"); }
    else { b.textContent = "Sign in"; b.classList.remove("nx-on"); }
    b.title = u ? "Signed in to NexSat as " + u.email : st && st.signedIn ? "Access key only: sign in with your account to use the server tools" : "Sign in to NexSat";
    if (NX.stac && NX.stac.onAccount) NX.stac.onAccount();
    if (NX.server && NX.server.onAccount) NX.server.onAccount();
  };
  NX.accountDialog = async () => {
    const st = D ? await D.keyStatus() : { signedIn: false };
    if (st.signedIn || st.user) {
      const u = st.user;
      const i = await NX.modal("NexSat account",
        `${u ? `<p>Signed in as <b>${NX.esc(u.name || u.email)}</b>${u.name ? ` (${NX.esc(u.email)})` : ""}.</p>` : "<p>Signed in with an access key only. The server tools (outlines, agent, ships, gas) need your NexSat account: sign out, then sign in with email and password.</p>"}
         ${st.signedIn ? `<p>Access key <b>${NX.esc(st.masked)}</b>${st.plan ? `, plan <b>${NX.esc(st.plan)}</b>` : ""}.</p>` : "<p class='nx-warn'>NexSat has not sent your access key yet because it was unavailable. It is asked for again on the next start.</p>"}
         ${st.signedIn && !st.verified ? "<p class='nx-warn'>The key has not been checked yet because NexSat was unavailable.</p>" : ""}
         <p class="nx-muted">Your sign-in and key are stored encrypted for this Windows user (DPAPI). Your password is never stored, and nothing secret is written to logs.</p>`,
        [{ label: "Sign out" }, { label: "Close", primary: true }]);
      if (i === 0) { NX.renderAccount(await D.clearKey()); NX.toast("Signed out. The stored sign-in and key were removed."); }
      return;
    }
    await NX.modal("Sign in to NexSat",
      `<p>Use the same email and password as on the NexSat web platform. This links the app to the NexSat server and its GPU tools.</p>
       <input type="email" id="nx-login-email" class="nx-input" autocomplete="username" spellcheck="false" placeholder="Email" />
       <input type="password" id="nx-login-pass" class="nx-input" autocomplete="current-password" placeholder="Password" style="margin-top:8px" />
       <details style="margin-top:10px"><summary class="nx-muted">Use an access key instead (search, tiles and downloads only)</summary>
         <input type="password" id="nx-key-input" class="nx-input" autocomplete="off" spellcheck="false" placeholder="Access key" style="margin-top:8px" />
       </details>
       <p class="nx-muted">Your password goes only to the NexSat sign-in service and is never stored. No account yet? Create one on the
         <a href="#" data-ext="https://aibhoomi.rurtech.ai/nexsat/">NexSat web platform</a>.</p>
       <p id="nx-key-msg" class="nx-warn"></p>`,
      [{ label: "Cancel" }, {
        label: "Sign in", primary: true, onClick: async (m) => {
          const msg = NX.$("#nx-key-msg", m);
          const email = NX.$("#nx-login-email", m).value.trim(), pass = NX.$("#nx-login-pass", m).value, key = NX.$("#nx-key-input", m).value.trim();
          if (!D) { msg.textContent = "Only available in the desktop app."; return false; }
          if (email || pass) {
            if (!email || !pass) { msg.textContent = "Enter both your email and your password."; return false; }
            msg.textContent = "Signing in...";
            const r = await D.login(email, pass);
            NX.$("#nx-login-pass", m).value = "";
            if (!r.ok) { msg.textContent = r.reason || "Sign-in was refused."; return false; }
            NX.renderAccount(r.status);
            NX.toast(r.note || "Signed in to NexSat. Server tools are ready.", r.note ? "warn" : "ok", 7000);
            return true;
          }
          if (!key) { msg.textContent = "Enter your email and password."; return false; }
          msg.textContent = "Checking the key with NexSat...";
          const r = await D.setKey(key);
          if (!r.ok) { msg.textContent = r.reason || "The key was not accepted."; return false; }
          NX.renderAccount(r.status);
          NX.toast(r.verified ? "Access key accepted. Sign in with your account to use the server tools." : "Key saved but not yet checked. " + (r.reason || ""), r.verified ? "ok" : "warn", 7000);
          if (!r.stored && r.note) NX.toast(r.note, "warn", 8000);
          return true;
        },
      }]);
  };

  // ---------------------------------------------------------------------------------------------- about
  NX.about = async () => {
    const info = D ? await D.info() : {};
    await NX.modal("About NexSat Desktop", `
      <p><b>NexSat Desktop</b> ${NX.esc(info.version || "")}: the complete MMGIS on this PC, with tools to open, view and analyse satellite GeoTIFFs, STAC catalogues and NexSat reports, and a link to the NexSat server.</p>
      <p><b>Map framework:</b> MMGIS (Multi-Mission Geographic Information System) ${NX.esc(NX.hosted ? ((window.mmgisglobal && window.mmgisglobal.version) || "") + ", served by " + location.host : info.mmgis || "")}, developed by NASA-AMMOS
      (Advanced Multi-Mission Operations System) at the Jet Propulsion Laboratory, California Institute of Technology.
      Used under the Apache License 2.0. Source: <a href="#" data-ext="https://github.com/NASA-AMMOS/MMGIS">github.com/NASA-AMMOS/MMGIS</a>.
      The MMGIS LICENSE and NOTICE files ship with this app (Help &gt; Open licences folder). NexSat Desktop is not endorsed by NASA or JPL.</p>
      <p><b>Database:</b> the local MMGIS keeps its missions in a private PostgreSQL (PostgreSQL Licence) with PostGIS (GPL-2.0-or-later), shipped unmodified as separate programs and reachable only from this PC.</p>
      <p><b>Libraries:</b> geotiff.js (MIT), proj4js (MIT), EPSG definitions (CC0), Papa Parse (MIT), togeojson (BSD-2), Leaflet (BSD-2, via MMGIS), Electron (MIT).</p>
      <p><b>Data:</b> Sentinel-2 and Sentinel-1: contains modified Copernicus Sentinel data. Landsat: courtesy of the U.S. Geological Survey.
      Catalogues: Earth Search by Element 84, Microsoft Planetary Computer, NexSat. Basemaps: Esri. Country borders: Natural Earth.</p>
      <p class="nx-warn">Indices, statistics and areas computed from satellite data are estimates, not field measurements.</p>
      <p class="nx-muted">Electron ${NX.esc(info.electron || "")}, Chromium ${NX.esc(info.chrome || "")}. This build is not code-signed.</p>`);
  };
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest("a[data-ext]");
    if (a) { e.preventDefault(); if (D) D.openExternal(a.dataset.ext); else window.open(a.dataset.ext); }
  });

  // ---------------------------------------------------------------------------------------------- drag and drop
  function setupDrop() {
    let depth = 0;
    const drop = NX.$("#nx-drop");
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    window.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; drop.style.display = "flex"; e.preventDefault(); } }, true);
    window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); }, true);
    window.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) drop.style.display = "none"; }, true);
    window.addEventListener("drop", async (e) => {
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault(); e.stopPropagation();
      depth = 0; drop.style.display = "none";
      const described = [];
      for (const f of Array.from(e.dataTransfer.files)) {
        if (D) { const d = await D.registerDropped(f); if (d && !d.error) described.push(d); }
      }
      NX.openDescribed(described);
    }, true);
  }

  // Route opened files by type.
  NX.openDescribed = async (list) => {
    for (const f of list || []) {
      try {
        if (["tif", "tiff"].includes(f.ext)) await NX.raster.openUrl(f.url, f.name, { local: true, size: f.size });
        else if (f.ext === "pdf") NX.reports.addPdf(f);
        else await NX.vector.openFile(f);
      } catch (e) {
        console.error(e);
        NX.busy(false);
        NX.toast(`Could not open ${f.name}: ${e.message}`, "err", 9000);
      }
    }
  };

  NX.openDialog = async () => { if (D) NX.openDescribed(await D.openDialog()); };
  NX.openSample = async (name) => { if (D) NX.openDescribed([await D.sample(name)].filter(Boolean)); };

  // Connect to an MMGIS server: opens a remote MMGIS in this window so the missions managed there can be used here.
  NX.connectDialog = async () => {
    if (!D || !D.mmgis) return;
    const info = await D.mmgis.info();
    await NX.modal("Connect to an MMGIS server", `
      <p>Opens a remote MMGIS in this window, with the NexSat panel beside it. The local MMGIS on this PC stays as it is;
      View &gt; Map source switches back.</p>
      <label class="nx-lbl">Server address</label>
      <input id="nx-remote-url" class="nx-in" style="width:100%" value="${NX.esc(info.remoteUrl)}" spellcheck="false" />
      <p id="nx-remote-note" class="nx-mut"></p>`,
    [{ label: "Cancel" }, { label: "Connect", primary: true, onClick: async (m) => {
      const r = await D.mmgis.connect(NX.$("#nx-remote-url", m).value.trim());
      if (!r.ok) { NX.$("#nx-remote-note", m).textContent = r.note; return false; }
    } }]);
  };

  // ---------------------------------------------------------------------------------------------- boot
  async function waitForMap() {
    for (let i = 0; i < 600; i++) {
      const m = window.mmgisAPI && window.mmgisAPI.map;
      if (m && m.getContainer && window.L) return m;
      await NX.sleep(150);
    }
    return null;
  }

  async function boot() {
    if (NX.embed) document.body.classList.add("nx-embed");
    else if (NX.hosted) document.body.classList.add("nx-hosted");
    buildShell();
    if (NX.embed) NX.$("#nx-panel").classList.remove("open");
    else document.body.classList.add("nx-panel-open");
    setupDrop();
    NX.map = await waitForMap();
    if (!NX.map && NX.embed) return; // a page without a map (mission list); nothing to attach to
    if (!NX.map) {
      NX.toast("The MMGIS map did not start. See Help > Open log folder.", "err", 60000);
      if (D && (await D.smoke.config())) { await D.smoke.write("results.json", JSON.stringify({ ok: false, error: "map did not start" })); D.smoke.done(2); }
      return;
    }
    NX.L = window.L;
    NX.files.init(); NX.raster.init(); NX.stac.init(); NX.reports.init();
    if (NX.server) NX.server.init();
    if (NX.layers) NX.layers.init();
    if (NX.embed) NX.activeTab = "layers"; else NX.showTab("layers");
    setTimeout(() => NX.map.invalidateSize(), 300);
    if (D) {
      NX.renderAccount(await D.keyStatus());
      D.on("key:changed", NX.renderAccount);
      D.on("files:opened", (l) => NX.openDescribed(l));
      D.on("menu", async (cmd) => {
        if (cmd === "open") NX.openDialog();
        else if (cmd === "sample") NX.openSample();
        else if (cmd === "signin") NX.accountDialog();
        else if (cmd === "signout") NX.renderAccount(await D.clearKey());
        else if (cmd === "about") NX.about();
        else if (cmd === "toggle-panel") NX.togglePanel();
        else if (cmd === "connect") NX.connectDialog();
      });
      NX.openDescribed(await D.pendingFiles());
      const notice = await D.notice();
      if (notice) NX.toast(notice, "info", 15000);
    }
    NX.ready = true;
    console.log("NexSat Desktop panel ready");
    const smoke = D && (await D.smoke.config());
    if (smoke && NX.smoke) NX.smoke.run(smoke);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
