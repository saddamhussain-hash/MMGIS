// NexSat Desktop - GeoTIFF / COG viewer and analysis (geotiff.js + proj4, no GDAL needed).
(function () {
  "use strict";
  const NX = window.NX;
  const { $, $$, esc, fmt } = NX;

  // ---------------------------------------------------------------------------------------------- projections
  const MERC = "EPSG:3857";
  function projDef(code) {
    const k = "EPSG:" + code;
    if (code === 4326 || code === 3857) return k;
    if (!window.proj4.defs(k)) {
      const d = (window.NEXSAT_EPSG || {})[k];
      if (!d) return null;
      window.proj4.defs(k, d);
    }
    return k;
  }

  function crsOf(image) {
    const gk = (image.getGeoKeys && image.getGeoKeys()) || {};
    let code = null;
    if (gk.ProjectedCSTypeGeoKey && gk.ProjectedCSTypeGeoKey !== 32767) code = gk.ProjectedCSTypeGeoKey;
    else if (gk.GeographicTypeGeoKey && gk.GeographicTypeGeoKey !== 32767 && (!gk.GTModelTypeGeoKey || gk.GTModelTypeGeoKey === 2)) code = gk.GeographicTypeGeoKey;
    if (code) {
      const def = projDef(code);
      const cit = gk.GTCitationGeoKey || gk.PCSCitationGeoKey || gk.GeogCitationGeoKey;
      if (def) return { code, def, label: "EPSG:" + code + (cit ? " (" + cit + ")" : "") };
      return { code, def: null, label: "EPSG:" + code + " (definition not in the bundled table)" };
    }
    try {
      const bb = image.getBoundingBox();
      if (bb[0] >= -180.5 && bb[2] <= 180.5 && bb[1] >= -90.5 && bb[3] <= 90.5) return { code: 4326, def: "EPSG:4326", label: "Assumed WGS 84 (no CRS in file)", assumed: true };
    } catch { /* not georeferenced */ }
    return { code: null, def: null, label: "Unknown (no CRS in file)" };
  }

  // ---------------------------------------------------------------------------------------------- colour maps
  const CMAPS = {
    "red-yellow-green": ["#a50026", "#d73027", "#f46d43", "#fdae61", "#fee08b", "#d9ef8b", "#a6d96a", "#66bd63", "#1a9850", "#006837"],
    "brown-blue (water)": ["#8c510a", "#bf812d", "#dfc27d", "#f6e8c3", "#c7eae5", "#80cdc1", "#35978f", "#01665e", "#08306b"],
    viridis: ["#440154", "#482878", "#3e4989", "#31688e", "#26828e", "#1f9e89", "#35b779", "#6ece58", "#b5de2b", "#fde725"],
    magma: ["#000004", "#1c1044", "#4f127b", "#812581", "#b5367a", "#e55064", "#fb8761", "#fec287", "#fcfdbf"],
    greys: ["#000000", "#ffffff"],
    "blue-white-red": ["#2166ac", "#67a9cf", "#d1e5f0", "#f7f7f7", "#fddbc7", "#ef8a62", "#b2182b"],
  };
  const lutCache = {};
  function lut(name) {
    if (lutCache[name]) return lutCache[name];
    const stops = (CMAPS[name] || CMAPS.viridis).map((h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]);
    const out = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = (i / 255) * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(t)), f = t - k;
      for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(stops[k][c] * (1 - f) + stops[k + 1][c] * f);
    }
    return (lutCache[name] = out);
  }
  const rampCss = (name) => `linear-gradient(90deg, ${(CMAPS[name] || CMAPS.viridis).join(",")})`;

  // ---------------------------------------------------------------------------------------------- band formula
  // Safe expression compiler: only numbers, b1..bN, + - * / ^ ( ) , and a few math functions are accepted.
  const FUNCS = { sqrt: "Math.sqrt", abs: "Math.abs", log: "Math.log", log10: "Math.log10", exp: "Math.exp", min: "Math.min", max: "Math.max", pow: "Math.pow" };
  function compileFormula(src, nb) {
    const clean = String(src || "").replace(/\s+/g, "");
    if (!clean) throw new Error("Type a formula, for example (b4-b3)/(b4+b3).");
    const toks = clean.match(/\d+\.?\d*(?:e[-+]?\d+)?|\.\d+|b\d+|[a-z]+\d*|\*\*|[-+*/^(),]/gi);
    if (!toks || toks.join("") !== clean) throw new Error("Use b1..b" + nb + ", numbers, + - * / ^ ( ) and sqrt abs log log10 exp min max pow.");
    const out = [], used = new Set();
    for (const t of toks) {
      if (/^b\d+$/i.test(t)) {
        const i = +t.slice(1);
        if (i < 1 || i > nb) throw new Error(`Band ${t} does not exist (this image has ${nb}).`);
        used.add(i - 1); out.push(`v[${i - 1}]`);
      } else if (/^[a-z]/i.test(t)) {
        if (!FUNCS[t.toLowerCase()]) throw new Error(`Unknown name "${t}".`);
        out.push(FUNCS[t.toLowerCase()]);
      } else out.push(t === "^" ? "**" : t);
    }
    let fn;
    try {
      // eslint-disable-next-line no-new-func
      fn = new Function("v", `return (${out.join(" ")});`);
      fn(new Array(nb).fill(1));
    } catch { throw new Error("The formula is not complete (check brackets and operators)."); }
    return { fn, used: [...used] };
  }

  const INDICES = {
    ndvi: { label: "NDVI (vegetation)", need: ["nir", "red"], cmap: "red-yellow-green", range: [-0.2, 0.9], f: (b) => (b.nir - b.red) / (b.nir + b.red) },
    ndwi: { label: "NDWI (open water, McFeeters)", need: ["green", "nir"], cmap: "brown-blue (water)", range: [-0.6, 0.6], f: (b) => (b.green - b.nir) / (b.green + b.nir) },
    evi: { label: "EVI (enhanced vegetation)", need: ["nir", "red", "blue"], cmap: "red-yellow-green", range: [-0.2, 0.9],
      f: (b) => (2.5 * (b.nir - b.red)) / (b.nir + 6 * b.red - 7.5 * b.blue + 1) },
    ndmi: { label: "NDMI (moisture)", need: ["nir", "swir1"], cmap: "brown-blue (water)", range: [-0.5, 0.6], f: (b) => (b.nir - b.swir1) / (b.nir + b.swir1) },
  };
  const ROLES = ["blue", "green", "red", "nir", "swir1"];

  function guessRoles(labels, count) {
    const r = {};
    const rx = { blue: /(^|\W)(b0?2|blue)(\W|$)/i, green: /(^|\W)(b0?3|green)(\W|$)/i, red: /(^|\W)(b0?4|red)(\W|$)/i,
      nir: /(^|\W)(b0?8a?|nir|nir08|near.?infra)/i, swir1: /(^|\W)(b11|swir.?1|swir16)/i };
    labels.forEach((l, i) => { for (const k of ROLES) if (r[k] == null && rx[k].test(l || "") && !(k === "red" && /edge/i.test(l))) r[k] = i; });
    if (Object.keys(r).length < 2 && count >= 12) Object.assign(r, { blue: 1, green: 2, red: 3, nir: 7, swir1: count >= 13 ? 11 : 10 }); // B01..B12 stacks
    return r;
  }

  // ---------------------------------------------------------------------------------------------- state
  const R = (NX.raster = { list: [], active: null, inspectOn: true });
  let seq = 0;

  // ---------------------------------------------------------------------------------------------- opening
  R.openUrl = async (url, name, opts = {}) => R.open([{ url, label: name }], name, opts);

  // sources: [{url, label, samples?}] - one file with many bands, or one file per band (STAC assets).
  R.open = async (sources, name, opts = {}) => {
    NX.busy(true, "Reading " + name);
    try {
      const bands = [];
      let ref = null;
      for (const s of sources) {
        let tiff;
        try { tiff = await GeoTIFF.fromUrl(s.url, { allowFullFile: false, cacheSize: 400, blockSize: 65536 }); }
        catch (e) { throw new Error(`${s.label}: could not be read (${e.message}).`); }
        const image = await tiff.getImage(0);
        if (!ref) ref = { tiff, image };
        const n = image.getSamplesPerPixel();
        const gdal = await readGdalMeta(image);
        for (const si of s.samples || [...Array(n).keys()]) {
          const desc = gdal.bands[si] || (sources.length > 1 ? s.label : null);
          bands.push({ tiff, image, sample: si, label: desc || `Band ${bands.length + 1}` });
        }
      }
      const img = ref.image;
      const crs = crsOf(img);
      let bbox, res, origin;
      try { bbox = img.getBoundingBox(); res = img.getResolution(); origin = img.getOrigin(); }
      catch { throw new Error("This TIFF has no georeferencing, so it cannot be placed on the map."); }
      if (!crs.def) throw new Error(`Projection ${crs.label} is not supported.`);
      const fd = img.fileDirectory;
      const gdal = await readGdalMeta(img);
      const ds = {
        id: ++seq, name, opts, bands, crs, bbox, res, origin,
        width: img.getWidth(), height: img.getHeight(),
        nodata: img.getGDALNoData(),
        dtype: dtypeOf(fd), overviews: (await ref.tiff.getImageCount()) - 1,
        date: findDate(fd, gdal, name, opts.date),
        meta: { ...gdal.meta, ...(opts.meta || {}) },
        rotated: hasRotation(fd),
      };
      ds.roles = opts.roles || guessRoles(ds.bands.map((b) => b.label), ds.bands.length);
      ds.scale = opts.scale != null ? opts.scale : guessScale(ds);
      ds.offset = opts.offset || 0;
      const nb = ds.bands.length;
      const rgb = nb >= 3 ? (ds.roles.red != null && ds.roles.green != null && ds.roles.blue != null ? [ds.roles.red, ds.roles.green, ds.roles.blue] : [0, 1, 2]) : [0, 0, 0];
      ds.view = { mode: nb >= 3 ? "rgb" : "single", rgb, stretch: "p2", single: { kind: "band", band: 0, index: "ndvi", formula: "", cmap: nb === 1 ? "greys" : "viridis", lo: null, hi: null }, opacity: 1 };
      let readBb = null;
      if (opts.clipLL) readBb = intersect(llToSrc(ds, opts.clipLL), ds.bbox);
      await readDisplay(ds, readBb);
      R.list.push(ds);
      R.active = ds;
      await R.render(ds, { fit: opts.fit !== false });
      NX.files.add({ kind: "raster", name, ds });
      NX.showTab("raster");
      if (ds.rotated) NX.toast("This image has a rotated grid; it is shown without rotation.", "warn", 8000);
      return ds;
    } finally {
      NX.busy(false);
    }
  };

  // geotiff.js 3 reads tags lazily: fd.getValue(name); older versions expose plain properties.
  const tag = (fd, name) => { try { return fd && (typeof fd.getValue === "function" ? fd.getValue(name) : fd[name]); } catch { return undefined; } };

  async function readGdalMeta(image) {
    const out = { bands: [], meta: {} };
    try { out.meta = { ...((await image.getGDALMetadata()) || {}) }; } catch { /* none */ }
    const n = image.getSamplesPerPixel();
    for (let i = 0; i < n; i++) {
      try { const m = await image.getGDALMetadata(i); if (m && m.DESCRIPTION) out.bands[i] = m.DESCRIPTION; } catch { /* none */ }
    }
    return out;
  }
  function dtypeOf(fd) {
    const bits = (tag(fd, "BitsPerSample") || [8])[0], f = (tag(fd, "SampleFormat") || [1])[0];
    return (f === 3 ? "float" : f === 2 ? "int" : "uint") + bits;
  }
  function hasRotation(fd) {
    const t = tag(fd, "ModelTransformation");
    return !!(t && (Math.abs(t[1]) > 1e-12 || Math.abs(t[4]) > 1e-12));
  }
  function findDate(fd, gdal, name, given) {
    if (given) return given;
    const m = gdal.meta || {};
    for (const k of ["ACQUISITION_DATETIME", "ACQUISITIONDATETIME", "datetime", "DATETIME", "SENSING_TIME", "DATE_ACQUIRED", "TIFFTAG_DATETIME"]) if (m[k]) return m[k];
    const dt = tag(fd, "DateTime");
    if (dt) return String(dt).replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3") + " (file date tag)";
    const n = /(20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)/.exec(name || "");
    return n ? `${n[1]}-${n[2]}-${n[3]} (from file name)` : null;
  }
  function guessScale(ds) {
    const m = ds.meta || {};
    if (m.SCALE && /10000/.test(m.SCALE)) return 1e-4;
    if (/uint16|int16/.test(ds.dtype) && Object.keys(ds.roles).length >= 3) return 1e-4;
    if (/uint8/.test(ds.dtype)) return 1 / 255;
    return 1;
  }

  function llToSrc(ds, ll) { // ll = [w, s, e, n] in degrees
    const inv = window.proj4("EPSG:4326", ds.crs.def);
    const pts = [];
    for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) pts.push(inv.forward([ll[0] + ((ll[2] - ll[0]) * i) / 8, ll[1] + ((ll[3] - ll[1]) * j) / 8]));
    return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
  }
  function intersect(a, b) {
    const r = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
    return r[2] > r[0] && r[3] > r[1] ? r : null;
  }

  // Read every band at screen size for the given box (source CRS); geotiff.js picks the right overview.
  async function readDisplay(ds, bboxSrc) {
    const bb = bboxSrc || ds.bbox;
    const wFull = (bb[2] - bb[0]) / Math.abs(ds.res[0]);
    const hFull = (bb[3] - bb[1]) / Math.abs(ds.res[1]);
    const k = Math.min(1, 1400 / Math.max(wFull, hFull));
    const w = Math.max(1, Math.round(wFull * k)), h = Math.max(1, Math.round(hFull * k));
    const groups = new Map();
    ds.bands.forEach((b, i) => { if (!groups.has(b.tiff)) groups.set(b.tiff, []); groups.get(b.tiff).push([i, b.sample]); });
    const arrays = new Array(ds.bands.length);
    await Promise.all([...groups].map(async ([tiff, list]) => {
      const data = await tiff.readRasters({ bbox: bb, width: w, height: h, samples: list.map((x) => x[1]), resampleMethod: "nearest", fillValue: ds.nodata != null ? ds.nodata : 0 });
      list.forEach(([bi], j) => { arrays[bi] = data[j]; });
    }));
    ds.disp = { arrays, w, h, bbox: bb, full: !bboxSrc };
    ds.stats = arrays.map((a) => statsOf(a, ds.nodata, /uint/.test(ds.dtype) && ds.nodata == null));
  }

  function isValid(v, nodata) { return v === v && v !== nodata && Number.isFinite(v); }

  function statsOf(arr, nodata, zeroIsEmpty = false) {
    const n = arr.length, step = Math.max(1, Math.floor(n / 250000));
    const vals = [];
    let sum = 0, sum2 = 0, cnt = 0, mn = Infinity, mx = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = arr[i];
      if (!isValid(v, nodata) || (zeroIsEmpty && v === 0)) continue;
      cnt++; sum += v; sum2 += v * v; if (v < mn) mn = v; if (v > mx) mx = v;
      if (i % step === 0) vals.push(v);
    }
    if (!cnt) return { count: 0, total: n };
    const s = Float64Array.from(vals).sort();
    const q = (p) => s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
    const mean = sum / cnt;
    return { count: cnt, total: n, min: mn, max: mx, mean, std: Math.sqrt(Math.max(0, sum2 / cnt - mean * mean)), p2: q(0.02), p98: q(0.98), p1: q(0.01), p99: q(0.99), median: q(0.5) };
  }

  // ---------------------------------------------------------------------------------------------- channel math
  function emptyPix(ds, v) { return !isValid(v, ds.nodata) || (v === 0 && ds.nodata == null && /uint/.test(ds.dtype)); }
  const refl = (ds, v) => v * ds.scale + ds.offset;

  function indexArray(ds, key) {
    const ix = INDICES[key];
    const miss = ix.need.filter((r) => ds.roles[r] == null);
    if (miss.length) throw new Error(`${ix.label} needs the ${miss.join(", ")} band. Set band roles below.`);
    const n = ds.disp.w * ds.disp.h, out = new Float32Array(n);
    const src = Object.fromEntries(ix.need.map((r) => [r, ds.disp.arrays[ds.roles[r]]]));
    const b = {};
    for (let i = 0; i < n; i++) {
      let ok = true;
      for (const r of ix.need) { const v = src[r][i]; if (emptyPix(ds, v)) { ok = false; break; } b[r] = refl(ds, v); }
      out[i] = ok ? ix.f(b) : NaN;
    }
    return out;
  }

  function formulaArray(ds, srcText) {
    const { fn, used } = compileFormula(srcText, ds.bands.length);
    const n = ds.disp.w * ds.disp.h, out = new Float32Array(n), v = new Array(ds.bands.length).fill(0);
    for (let i = 0; i < n; i++) {
      let ok = true;
      for (const u of used) { const x = ds.disp.arrays[u][i]; if (emptyPix(ds, x)) { ok = false; break; } v[u] = x; }
      out[i] = ok ? fn(v) : NaN;
    }
    return out;
  }

  function singleArray(ds) {
    const s = ds.view.single;
    if (s.kind === "index") return indexArray(ds, s.index);
    if (s.kind === "formula") return formulaArray(ds, s.formula);
    return ds.disp.arrays[s.band];
  }

  function rangeFor(stats, how) {
    if (!stats || !stats.count) return [0, 1];
    if (how === "minmax") return [stats.min, stats.max];
    if (how === "p1") return [stats.p1, stats.p99];
    return [stats.p2, stats.p98];
  }

  // ---------------------------------------------------------------------------------------------- rendering
  function sourceRgba(ds) {
    const { w, h } = ds.disp, n = w * h;
    const rgba = new Uint8ClampedArray(n * 4);
    const v = ds.view;
    if (v.mode === "rgb") {
      const arrs = v.rgb.map((i) => ds.disp.arrays[i]);
      const rngs = v.rgb.map((i, c) => (v.ranges && v.ranges[c]) || rangeFor(ds.stats[i], v.stretch));
      v.ranges = rngs;
      for (let p = 0; p < n; p++) {
        let bad = false, allZero = true;
        for (let c = 0; c < 3; c++) {
          const x = arrs[c][p];
          if (!isValid(x, ds.nodata)) { bad = true; break; }
          if (x !== 0) allZero = false;
          const [lo, hi] = rngs[c];
          rgba[p * 4 + c] = hi > lo ? ((x - lo) / (hi - lo)) * 255 : 0;
        }
        rgba[p * 4 + 3] = bad || (allZero && ds.nodata == null) ? 0 : 255;
      }
      ds.current = null;
    } else {
      const arr = singleArray(ds);
      const st = statsOf(arr, ds.nodata, ds.view.single.kind === "band" && /uint/.test(ds.dtype) && ds.nodata == null);
      const s = v.single;
      if (s.lo == null || s.hi == null) {
        [s.lo, s.hi] = s.kind === "index" ? INDICES[s.index].range : rangeFor(st, v.stretch);
      }
      const L = lut(s.cmap), lo = s.lo, hi = s.hi;
      for (let p = 0; p < n; p++) {
        const x = arr[p];
        if (!isValid(x, ds.nodata) || (s.kind === "band" && emptyPix(ds, x))) { rgba[p * 4 + 3] = 0; continue; }
        const t = Math.max(0, Math.min(255, Math.round(((x - lo) / (hi - lo || 1)) * 255)));
        rgba[p * 4] = L[t * 3]; rgba[p * 4 + 1] = L[t * 3 + 1]; rgba[p * 4 + 2] = L[t * 3 + 2]; rgba[p * 4 + 3] = 255;
      }
      ds.current = { arr, stats: st };
    }
    return rgba;
  }

  // Reproject the display grid to Web Mercator (inverse mapping on a coarse grid, bilinear between nodes).
  function warpToMercator(ds, rgba) {
    const { w, h, bbox } = ds.disp;
    const fwd = window.proj4(ds.crs.def, MERC);
    const N = 24, LIM = 20037508.34;
    let mx0 = Infinity, my0 = Infinity, mx1 = -Infinity, my1 = -Infinity;
    for (let i = 0; i <= N; i++) {
      const fx = bbox[0] + ((bbox[2] - bbox[0]) * i) / N, fy = bbox[1] + ((bbox[3] - bbox[1]) * i) / N;
      for (const p of [[fx, bbox[1]], [fx, bbox[3]], [bbox[0], fy], [bbox[2], fy]]) {
        let q;
        try { q = fwd.forward(p); } catch { continue; }
        if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) continue;
        mx0 = Math.min(mx0, q[0]); mx1 = Math.max(mx1, q[0]); my0 = Math.min(my0, q[1]); my1 = Math.max(my1, q[1]);
      }
    }
    my0 = Math.max(my0, -LIM); my1 = Math.min(my1, LIM); mx0 = Math.max(mx0, -LIM); mx1 = Math.min(mx1, LIM);
    const aspect = (mx1 - mx0) / (my1 - my0);
    const px = w * h * 1.15;
    const ow = Math.max(1, Math.min(4096, Math.round(Math.sqrt(px * aspect)))), oh = Math.max(1, Math.min(4096, Math.round(ow / aspect)));
    const out = new Uint8ClampedArray(ow * oh * 4);
    const G = 8, gw = Math.ceil(ow / G) + 1, gh = Math.ceil(oh / G) + 1;
    const gx = new Float64Array(gw * gh), gy = new Float64Array(gw * gh);
    const sx = (bbox[2] - bbox[0]) / w, sy = (bbox[3] - bbox[1]) / h;
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        const X = mx0 + ((i * G + 0.5) / ow) * (mx1 - mx0);
        const Y = my1 - ((j * G + 0.5) / oh) * (my1 - my0);
        let s;
        try { s = fwd.inverse([X, Y]); } catch { s = [NaN, NaN]; }
        gx[j * gw + i] = (s[0] - bbox[0]) / sx;
        gy[j * gw + i] = (bbox[3] - s[1]) / sy;
      }
    }
    for (let y = 0; y < oh; y++) {
      const j = Math.floor(y / G), fy = (y - j * G) / G;
      for (let x = 0; x < ow; x++) {
        const i = Math.floor(x / G), fx = (x - i * G) / G;
        const a = j * gw + i, b = a + 1, c = a + gw, d = c + 1;
        const u = gx[a] * (1 - fx) * (1 - fy) + gx[b] * fx * (1 - fy) + gx[c] * (1 - fx) * fy + gx[d] * fx * fy;
        const v = gy[a] * (1 - fx) * (1 - fy) + gy[b] * fx * (1 - fy) + gy[c] * (1 - fx) * fy + gy[d] * fx * fy;
        if (!(u === u) || !(v === v)) continue;
        const ci = Math.floor(u), ri = Math.floor(v);
        if (ci < 0 || ri < 0 || ci >= w || ri >= h) continue;
        const s = (ri * w + ci) * 4, o = (y * ow + x) * 4;
        out[o] = rgba[s]; out[o + 1] = rgba[s + 1]; out[o + 2] = rgba[s + 2]; out[o + 3] = rgba[s + 3];
      }
    }
    const sw = window.proj4(MERC, "EPSG:4326", [mx0, my0]), ne = window.proj4(MERC, "EPSG:4326", [mx1, my1]);
    return { data: out, w: ow, h: oh, bounds: [[sw[1], sw[0]], [ne[1], ne[0]]] };
  }

  R.render = async (ds, { fit = false } = {}) => {
    const rgba = sourceRgba(ds);
    const wr = warpToMercator(ds, rgba);
    const cv = document.createElement("canvas");
    cv.width = wr.w; cv.height = wr.h;
    cv.getContext("2d").putImageData(new ImageData(wr.data, wr.w, wr.h), 0, 0);
    const url = await new Promise((res) => cv.toBlob((b) => res(URL.createObjectURL(b)), "image/png"));
    const L = NX.L;
    if (ds.overlay) {
      const old = ds.overlayUrl;
      ds.overlay.setUrl(url);
      ds.overlay.setBounds(L.latLngBounds(wr.bounds));
      if (old) setTimeout(() => URL.revokeObjectURL(old), 3000);
    } else {
      ds.overlay = L.imageOverlay(url, wr.bounds, { opacity: ds.view.opacity, interactive: false, className: "nx-raster" }).addTo(NX.map);
    }
    ds.overlayUrl = url;
    ds.canvas = cv;
    ds.llBounds = wr.bounds;
    if (fit) NX.map.fitBounds(wr.bounds, { padding: [20, 20] });
    if (R.active === ds) R.drawPanel();
    ds.renderedAt = Date.now();
  };

  R.setActive = (ds) => { R.active = ds; R.drawPanel(); };

  R.remove = (ds) => {
    if (ds.overlay) NX.map.removeLayer(ds.overlay);
    if (ds.overlayUrl) URL.revokeObjectURL(ds.overlayUrl);
    R.list = R.list.filter((x) => x !== ds);
    if (R.active === ds) R.active = R.list[R.list.length - 1] || null;
    R.drawPanel();
  };

  // Re-read at the current map view (full detail when zoomed in).
  R.readView = async (ds) => {
    const b = NX.map.getBounds();
    const bb = intersect(llToSrc(ds, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]), ds.bbox);
    if (!bb) { NX.toast("The image is not in the current view.", "warn"); return; }
    NX.busy(true, "Reading the view at full detail");
    try { ds.view.ranges = null; await readDisplay(ds, bb); await R.render(ds); } finally { NX.busy(false); }
  };
  R.readFull = async (ds) => {
    NX.busy(true, "Reading the whole image");
    try { ds.view.ranges = null; await readDisplay(ds, null); await R.render(ds); } finally { NX.busy(false); }
  };

  // ---------------------------------------------------------------------------------------------- pixel inspector
  R.pixelAt = async (ds, latlng) => {
    const [x, y] = window.proj4("EPSG:4326", ds.crs.def, [latlng.lng, latlng.lat]);
    const out = [];
    const byTiff = new Map();
    ds.bands.forEach((b, i) => { if (!byTiff.has(b.tiff)) byTiff.set(b.tiff, []); byTiff.get(b.tiff).push([i, b]); });
    let col0 = null, row0 = null;
    for (const [, list] of byTiff) {
      const img = list[0][1].image;
      const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution();
      const col = Math.floor((x - ox) / rx), row = Math.floor((y - oy) / ry);
      if (col0 == null) { col0 = col; row0 = row; }
      if (col < 0 || row < 0 || col >= img.getWidth() || row >= img.getHeight()) return null;
      const data = await img.readRasters({ window: [col, row, col + 1, row + 1], samples: list.map(([, b]) => b.sample) });
      list.forEach(([i], j) => { out[i] = data[j][0]; });
    }
    return { values: out, col: col0, row: row0, x, y };
  };

  R.inspectHtml = (ds, px, latlng) => {
    const v = px.values;
    const nd = (x) => emptyPix(ds, x);
    const showRefl = ds.scale !== 1 || ds.offset !== 0;
    const rows = ds.bands.map((b, i) => `<tr><td>${esc(b.label)}</td><td>${nd(v[i]) ? "no data" : fmt(v[i])}</td>${showRefl ? `<td>${nd(v[i]) ? "" : fmt(refl(ds, v[i]), 4)}</td>` : ""}</tr>`).join("");
    let idx = "";
    for (const [k, ix] of Object.entries(INDICES)) {
      if (ix.need.some((r) => ds.roles[r] == null || nd(v[ds.roles[r]]))) continue;
      const b = {};
      ix.need.forEach((r) => { b[r] = refl(ds, v[ds.roles[r]]); });
      const val = ix.f(b);
      if (Number.isFinite(val)) idx += `<tr><td>${k.toUpperCase()}</td><td colspan="2">${fmt(val, 3)} (estimate)</td></tr>`;
    }
    if (ds.view.mode === "single" && ds.view.single.kind === "formula") {
      try { const { fn } = compileFormula(ds.view.single.formula, v.length); idx += `<tr><td>Formula</td><td colspan="2">${fmt(fn(v), 4)}</td></tr>`; } catch { /* ignore */ }
    }
    return `<div class="nx-pop"><b>${esc(ds.name)}</b><br/>
      <small>Pixel column ${px.col}, row ${px.row} (full resolution)<br/>${latlng.lat.toFixed(6)}, ${latlng.lng.toFixed(6)}</small>
      <table><tr><th>Band</th><th>Value</th>${showRefl ? "<th>Reflectance</th>" : ""}</tr>${rows}${idx}</table></div>`;
  };

  async function inspect(e) {
    const ds = R.active;
    if (!ds || !R.inspectOn || NX.stac.drawing) return;
    if (!NX.L.latLngBounds(ds.llBounds).contains(e.latlng)) return;
    let px;
    try { px = await R.pixelAt(ds, e.latlng); } catch (err) { NX.toast("Pixel read failed: " + err.message, "err"); return; }
    if (!px) return;
    NX.L.popup({ maxWidth: 380 }).setLatLng(e.latlng).setContent(R.inspectHtml(ds, px, e.latlng)).openOn(NX.map);
  }

  // ---------------------------------------------------------------------------------------------- histogram
  function drawHistogram(cv, ds) {
    const ctx = cv.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const W = (cv.width = (cv.clientWidth || 340) * dpr), H = (cv.height = 120 * dpr);
    ctx.clearRect(0, 0, W, H);
    const series = [];
    if (ds.view.mode === "rgb") ds.view.rgb.forEach((bi, c) => series.push({ arr: ds.disp.arrays[bi], color: ["#ef4444", "#22c55e", "#3b82f6"][c], range: ds.view.ranges && ds.view.ranges[c] }));
    else if (ds.current) series.push({ arr: ds.current.arr, color: "#e5e7eb", range: [ds.view.single.lo, ds.view.single.hi] });
    if (!series.length) return;
    const zeroEmpty = /uint/.test(ds.dtype) && ds.nodata == null;
    let lo = Infinity, hi = -Infinity;
    for (const s of series) { const st = statsOf(s.arr, ds.nodata, zeroEmpty && ds.view.mode === "rgb"); if (st.count) { lo = Math.min(lo, st.p1); hi = Math.max(hi, st.p99); } }
    if (!(hi > lo)) return;
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const NB = 128, base = H - 12 * dpr;
    for (const s of series) {
      const bins = new Float64Array(NB);
      const a = s.arr, step = Math.max(1, Math.floor(a.length / 300000));
      for (let i = 0; i < a.length; i += step) {
        const x = a[i];
        if (!isValid(x, ds.nodata) || (zeroEmpty && x === 0 && ds.view.mode === "rgb")) continue;
        const k = Math.floor(((x - lo) / (hi - lo)) * NB);
        if (k >= 0 && k < NB) bins[k]++;
      }
      let mx = 0; for (const b of bins) if (b > mx) mx = b;
      ctx.globalAlpha = series.length > 1 ? 0.55 : 0.85;
      ctx.fillStyle = s.color;
      for (let k = 0; k < NB; k++) { const bh = (bins[k] / (mx || 1)) * (base - 2 * dpr); ctx.fillRect((k * W) / NB, base - bh, W / NB + 0.5, bh); }
      if (s.range) {
        ctx.globalAlpha = 1; ctx.strokeStyle = s.color; ctx.setLineDash([4, 3]);
        for (const r of s.range) { const x = ((r - lo) / (hi - lo)) * W; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, base); ctx.stroke(); }
        ctx.setLineDash([]);
      }
    }
    ctx.globalAlpha = 1; ctx.fillStyle = "#94a3b8"; ctx.font = `${10 * dpr}px system-ui`;
    ctx.fillText(fmt(lo, 3), 2, H - 1);
    const t = fmt(hi, 3); ctx.fillText(t, W - ctx.measureText(t).width - 2, H - 1);
  }

  // ---------------------------------------------------------------------------------------------- export
  function geoKeys(ds, meta) {
    if (ds.crs.code === 4326) { meta.GTModelTypeGeoKey = 2; meta.GeographicTypeGeoKey = 4326; }
    else { meta.GTModelTypeGeoKey = 1; meta.ProjectedCSTypeGeoKey = ds.crs.code; }
    meta.GTRasterTypeGeoKey = 1;
    return meta;
  }
  R.exportGeoTiff = async (ds) => {
    if (!ds.current) { NX.toast("Choose an index, formula or single band first.", "warn"); return null; }
    const { w, h, bbox } = ds.disp;
    const values = Float32Array.from(ds.current.arr, (x) => (Number.isFinite(x) ? x : -9999));
    const meta = geoKeys(ds, {
      width: w, height: h, BitsPerSample: [32], SampleFormat: [3], SamplesPerPixel: 1,
      ModelPixelScale: [(bbox[2] - bbox[0]) / w, (bbox[3] - bbox[1]) / h, 0], ModelTiepoint: [0, 0, 0, bbox[0], bbox[3], 0], GDAL_NODATA: "-9999",
    });
    const buf = await GeoTIFF.writeArrayBuffer(values, meta);
    const s = ds.view.single;
    const what = s.kind === "index" ? s.index : s.kind === "formula" ? "formula" : "band" + (s.band + 1);
    const r = await NX.saveBytes(`${ds.name.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_")}_${what}${s.kind === "band" ? "" : "_estimate"}.tif`, buf);
    if (r && r.saved) NX.toast("Saved " + r.saved, "ok");
    return r;
  };
  R.exportPng = async (ds) => {
    const blob = await new Promise((res) => ds.canvas.toBlob(res, "image/png"));
    const r = await NX.saveBytes(ds.name.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_") + "_view.png", new Uint8Array(await blob.arrayBuffer()));
    if (r && r.saved) NX.toast("Saved " + r.saved, "ok");
    return r;
  };

  // ---------------------------------------------------------------------------------------------- panel
  R.drawPanel = () => {
    const tab = $("#nx-tab-raster");
    if (!tab) return;
    const ds = R.active;
    if (!ds) {
      tab.innerHTML = `<div class="nx-empty"><p>No raster open.</p><p>Open a GeoTIFF or COG with File &gt; Open, drag a file onto the map, or open a scene from the Catalogue.</p>
        <button class="nx-btn nx-primary" id="nx-r-open">Open GeoTIFF...</button> <button class="nx-btn" id="nx-r-sample">Open sample</button></div>`;
      $("#nx-r-open").onclick = NX.openDialog;
      $("#nx-r-sample").onclick = () => NX.openSample();
      return;
    }
    const v = ds.view, nb = ds.bands.length, s = v.single;
    const unit = ds.crs.code === 4326 ? "deg" : "m";
    const opt = (sel) => ds.bands.map((b, i) => `<option value="${i}" ${i === sel ? "selected" : ""}>${i + 1}: ${esc(b.label)}</option>`).join("");
    const dispRes = Math.abs(ds.disp.bbox[2] - ds.disp.bbox[0]) / ds.disp.w;
    const st = ds.current && ds.current.stats;
    tab.innerHTML = `
      <div class="nx-row"><select id="nx-r-pick" class="nx-input">${R.list.map((d) => `<option value="${d.id}" ${d === ds ? "selected" : ""}>${esc(d.name)}</option>`).join("")}</select></div>
      <details class="nx-box" open><summary>Image information</summary>
        <table class="nx-kv">
          <tr><td>CRS</td><td>${esc(ds.crs.label)}</td></tr>
          <tr><td>Size</td><td>${ds.width.toLocaleString()} x ${ds.height.toLocaleString()} px, ${nb} band${nb > 1 ? "s" : ""}, ${esc(ds.dtype)}</td></tr>
          <tr><td>Pixel size</td><td>${fmt(Math.abs(ds.res[0]), 6)} x ${fmt(Math.abs(ds.res[1]), 6)} ${unit}</td></tr>
          <tr><td>No data</td><td>${ds.nodata == null ? "not set" : fmt(ds.nodata)}</td></tr>
          <tr><td>Date</td><td>${esc(ds.date || "not in file")}</td></tr>
          <tr><td>Overviews</td><td>${ds.overviews}</td></tr>
          <tr><td>Shown at</td><td>${fmt(dispRes, 3)} ${unit}/px (${ds.disp.w} x ${ds.disp.h}), ${ds.disp.full ? "whole image" : "part of the image"}</td></tr>
          ${Object.entries(ds.meta).filter(([k]) => !/^TIFFTAG_|AREA_OR_POINT/.test(k)).slice(0, 8).map(([k, x]) => `<tr><td>${esc(k)}</td><td>${esc(String(x).slice(0, 220))}</td></tr>`).join("")}
        </table>
        <div class="nx-row"><button class="nx-btn nx-small" id="nx-r-view">Read current view at full detail</button><button class="nx-btn nx-small" id="nx-r-full">Whole image</button><button class="nx-btn nx-small" id="nx-r-zoom">Zoom to</button></div>
      </details>
      <div class="nx-box">
        <div class="nx-seg"><button data-m="rgb" class="${v.mode === "rgb" ? "active" : ""}">RGB composite</button><button data-m="single" class="${v.mode === "single" ? "active" : ""}">Single band / index</button></div>
        ${v.mode === "rgb" ? `
          <label>Red <select class="nx-input nx-rgb" data-c="0">${opt(v.rgb[0])}</select></label>
          <label>Green <select class="nx-input nx-rgb" data-c="1">${opt(v.rgb[1])}</select></label>
          <label>Blue <select class="nx-input nx-rgb" data-c="2">${opt(v.rgb[2])}</select></label>
          <div class="nx-row nx-presets">${presetButtons(ds)}</div>` : `
          <label>Show <select class="nx-input" id="nx-r-kind">
            <option value="band" ${s.kind === "band" ? "selected" : ""}>A band</option>
            <option value="index" ${s.kind === "index" ? "selected" : ""}>An index</option>
            <option value="formula" ${s.kind === "formula" ? "selected" : ""}>Custom band formula</option></select></label>
          ${s.kind === "band" ? `<label>Band <select class="nx-input" id="nx-r-band">${opt(s.band)}</select></label>` : ""}
          ${s.kind === "index" ? `<label>Index <select class="nx-input" id="nx-r-index">${Object.entries(INDICES).map(([k, x]) => `<option value="${k}" ${k === s.index ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label>` : ""}
          ${s.kind === "formula" ? `<label>Formula <input class="nx-input" id="nx-r-formula" value="${esc(s.formula)}" placeholder="(b4-b3)/(b4+b3)" spellcheck="false"/></label>
            <div class="nx-muted">Bands b1 to b${nb} hold the stored values. Operators + - * / ^, functions sqrt abs log log10 exp min max pow.</div>
            <button class="nx-btn nx-small" id="nx-r-apply">Apply formula</button>` : ""}
          <label>Colours <select class="nx-input" id="nx-r-cmap">${Object.keys(CMAPS).map((k) => `<option ${k === s.cmap ? "selected" : ""}>${k}</option>`).join("")}</select></label>
          <div class="nx-ramp" style="background:${rampCss(s.cmap)}"></div>
          <div class="nx-row nx-range"><input class="nx-input" id="nx-r-lo" value="${s.lo == null ? "" : +(+s.lo).toPrecision(5)}"/><span>to</span><input class="nx-input" id="nx-r-hi" value="${s.hi == null ? "" : +(+s.hi).toPrecision(5)}"/><button class="nx-btn nx-small" id="nx-r-setrange">Set range</button></div>`}
        <label>Stretch <select class="nx-input" id="nx-r-stretch">
          <option value="p2" ${v.stretch === "p2" ? "selected" : ""}>Percentile 2 - 98</option>
          <option value="p1" ${v.stretch === "p1" ? "selected" : ""}>Percentile 1 - 99</option>
          <option value="minmax" ${v.stretch === "minmax" ? "selected" : ""}>Minimum - maximum</option></select></label>
        <canvas id="nx-hist" class="nx-hist"></canvas>
        ${v.mode === "rgb" && v.ranges ? `<div class="nx-small-t">${v.ranges.map((r, c) => `${["R", "G", "B"][c]} ${fmt(r[0], 4)} - ${fmt(r[1], 4)}`).join(" | ")}</div>` : ""}
        <label>Opacity <input type="range" min="0" max="1" step="0.05" value="${v.opacity}" id="nx-r-opacity"/></label>
      </div>
      ${v.mode === "single" && st ? `<div class="nx-box"><b>Statistics</b> <span class="nx-muted">(display resolution${s.kind !== "band" ? "; estimates" : ""})</span>
        <table class="nx-kv"><tr><td>Mean</td><td>${fmt(st.mean, 4)}</td></tr><tr><td>Median</td><td>${fmt(st.median, 4)}</td></tr>
        <tr><td>Std dev</td><td>${fmt(st.std, 4)}</td></tr><tr><td>Min / max</td><td>${fmt(st.min, 4)} / ${fmt(st.max, 4)}</td></tr>
        <tr><td>Valid pixels</td><td>${(st.count || 0).toLocaleString()} of ${st.total.toLocaleString()}</td></tr>
        ${classTable(ds, st)}</table></div>` : ""}
      <details class="nx-box"><summary>Band roles and reflectance scale</summary>
        <p class="nx-muted">Used by NDVI, NDWI, EVI and NDMI. Guessed from band names; check them.</p>
        ${ROLES.map((r) => `<label>${r === "swir1" ? "SWIR 1" : r.toUpperCase()} <select class="nx-input nx-role" data-r="${r}"><option value="">not set</option>${ds.bands.map((b, i) => `<option value="${i}" ${ds.roles[r] === i ? "selected" : ""}>${i + 1}: ${esc(b.label)}</option>`).join("")}</select></label>`).join("")}
        <div class="nx-row"><label>Reflectance = value x <input class="nx-input" id="nx-r-scale" value="${ds.scale}"/></label><label>+ <input class="nx-input" id="nx-r-offset" value="${ds.offset}"/></label></div>
      </details>
      <div class="nx-box">
        <label class="nx-check"><input type="checkbox" id="nx-r-inspect" ${R.inspectOn ? "checked" : ""}/> Pixel inspector (click the image on the map)</label>
        <div class="nx-row"><button class="nx-btn nx-small" id="nx-r-png">Save view as PNG</button>
        <button class="nx-btn nx-small" id="nx-r-tif" ${v.mode === "single" ? "" : "disabled"} title="Single band, index or formula at display resolution">Export as GeoTIFF</button>
        <button class="nx-btn nx-small nx-danger" id="nx-r-close">Close image</button></div>
      </div>`;

    const rerender = async () => { NX.busy(true, "Rendering"); try { await R.render(ds); } catch (e) { NX.toast(e.message, "err", 8000); if (v.mode === "single" && s.kind !== "band") { s.kind = "band"; s.lo = s.hi = null; } R.drawPanel(); } finally { NX.busy(false); } };
    R.rerender = rerender;
    $("#nx-r-pick").onchange = (e) => R.setActive(R.list.find((d) => d.id === +e.target.value));
    $("#nx-r-view").onclick = () => R.readView(ds);
    $("#nx-r-full").onclick = () => R.readFull(ds);
    $("#nx-r-zoom").onclick = () => NX.map.fitBounds(ds.llBounds);
    $$(".nx-seg button", tab).forEach((b) => (b.onclick = () => { v.mode = b.dataset.m; v.ranges = null; rerender(); }));
    $$(".nx-rgb", tab).forEach((sel) => (sel.onchange = () => { v.rgb[+sel.dataset.c] = +sel.value; v.ranges = null; rerender(); }));
    $$(".nx-preset", tab).forEach((b) => (b.onclick = () => { v.rgb = b.dataset.rgb.split(",").map(Number); v.ranges = null; rerender(); }));
    $("#nx-r-stretch").onchange = (e) => { v.stretch = e.target.value; v.ranges = null; s.lo = s.hi = null; rerender(); };
    $("#nx-r-opacity").oninput = (e) => { v.opacity = +e.target.value; ds.overlay.setOpacity(v.opacity); };
    if ($("#nx-r-kind")) $("#nx-r-kind").onchange = (e) => { s.kind = e.target.value; s.lo = s.hi = null; if (s.kind === "index") s.cmap = INDICES[s.index].cmap; if (s.kind === "formula" && !s.formula) { R.drawPanel(); return; } rerender(); };
    if ($("#nx-r-band")) $("#nx-r-band").onchange = (e) => { s.band = +e.target.value; s.lo = s.hi = null; rerender(); };
    if ($("#nx-r-index")) $("#nx-r-index").onchange = (e) => { s.index = e.target.value; s.cmap = INDICES[s.index].cmap; s.lo = s.hi = null; rerender(); };
    if ($("#nx-r-apply")) $("#nx-r-apply").onclick = () => {
      const f = $("#nx-r-formula").value.trim();
      try { compileFormula(f, nb); } catch (e) { NX.toast(e.message, "err", 8000); return; }
      s.formula = f; s.lo = s.hi = null; rerender();
    };
    if ($("#nx-r-cmap")) $("#nx-r-cmap").onchange = (e) => { s.cmap = e.target.value; rerender(); };
    if ($("#nx-r-setrange")) $("#nx-r-setrange").onclick = () => { const lo = parseFloat($("#nx-r-lo").value), hi = parseFloat($("#nx-r-hi").value); if (hi > lo) { s.lo = lo; s.hi = hi; rerender(); } else NX.toast("The upper value must be larger than the lower one.", "warn"); };
    $$(".nx-role", tab).forEach((sel) => (sel.onchange = () => { if (sel.value === "") delete ds.roles[sel.dataset.r]; else ds.roles[sel.dataset.r] = +sel.value; if (v.mode === "single" && s.kind === "index") rerender(); else R.drawPanel(); }));
    $("#nx-r-scale").onchange = (e) => { const x = parseFloat(e.target.value); if (x > 0) { ds.scale = x; if (v.mode === "single" && s.kind === "index") rerender(); } };
    $("#nx-r-offset").onchange = (e) => { const x = parseFloat(e.target.value); if (Number.isFinite(x)) { ds.offset = x; if (v.mode === "single" && s.kind === "index") rerender(); } };
    $("#nx-r-inspect").onchange = (e) => { R.inspectOn = e.target.checked; };
    $("#nx-r-png").onclick = () => R.exportPng(ds);
    $("#nx-r-tif").onclick = () => R.exportGeoTiff(ds);
    $("#nx-r-close").onclick = () => { NX.files.removeRaster(ds); R.remove(ds); };
    requestAnimationFrame(() => { const cv = $("#nx-hist"); if (cv) drawHistogram(cv, ds); });
  };

  function presetButtons(ds) {
    const r = ds.roles, out = [];
    if (r.red != null && r.green != null && r.blue != null) out.push(["Natural colour", [r.red, r.green, r.blue]]);
    if (r.nir != null && r.red != null && r.green != null) out.push(["Colour infrared", [r.nir, r.red, r.green]]);
    if (r.swir1 != null && r.nir != null && r.red != null) out.push(["SWIR / NIR / Red", [r.swir1, r.nir, r.red]]);
    return out.map(([l, a]) => `<button class="nx-btn nx-small nx-preset" data-rgb="${a.join(",")}">${l}</button>`).join("");
  }

  function classTable(ds, st) {
    const s = ds.view.single;
    if (s.kind !== "index" || !ds.current || !st.count) return "";
    const classes = s.index === "ndwi" ? [["Likely open water (> 0)", (x) => x > 0]]
      : s.index === "ndmi" ? [["Moist (> 0.2)", (x) => x > 0.2], ["Dry (< 0)", (x) => x < 0]]
        : [["Dense vegetation (> 0.5)", (x) => x > 0.5], ["Sparse vegetation (0.2 - 0.5)", (x) => x >= 0.2 && x <= 0.5], ["Bare or non-vegetated (< 0.2)", (x) => x < 0.2]];
    const a = ds.current.arr, { w, h, bbox } = ds.disp;
    let pxArea = ((bbox[2] - bbox[0]) / w) * ((bbox[3] - bbox[1]) / h);
    const def = (window.NEXSAT_EPSG || {})["EPSG:" + ds.crs.code] || "";
    let metres = /\+units=m\b/.test(def) || ds.crs.code === 3857;
    if (ds.crs.code === 4326) { pxArea *= 111320 * 110574 * Math.cos((((bbox[1] + bbox[3]) / 2) * Math.PI) / 180); metres = true; }
    return classes.map(([l, f]) => {
      let c = 0; for (let i = 0; i < a.length; i++) if (a[i] === a[i] && f(a[i])) c++;
      return `<tr><td>${esc(l)}</td><td>${((100 * c) / st.count).toFixed(1)}%${metres ? ` (about ${fmt((c * pxArea) / 1e4, 1)} ha)` : ""}</td></tr>`;
    }).join("") + `<tr><td colspan="2" class="nx-muted">Class shares and areas are estimates at display resolution.</td></tr>`;
  }

  R.init = () => { NX.map.on("click", inspect); R.drawPanel(); };
  R.compileFormula = compileFormula;
  R.INDICES = INDICES;
})();
