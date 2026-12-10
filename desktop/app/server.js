// Local HTTP server for NexSat Desktop. Runs inside the Electron main process, bound to 127.0.0.1.
// Serves: the MMGIS front-end build, the bundled mission config, the NexSat extension, MMGIS API stubs
// (no database), registered local files (with Range support), and an allowlisted proxy for cloud data.
"use strict";

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");
const log = require("./log");

const NEXSAT_BASE = "https://aibhoomi.rurtech.ai/nexsat/";

// Hosts the proxy may reach. Anything else is refused.
const PROXY_HOSTS = [
  /^earth-search\.aws\.element84\.com$/,
  /^[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/,
  /^[a-z0-9-]+\.s3\.amazonaws\.com$/,
  /^planetarycomputer\.microsoft\.com$/,
  /^[a-z0-9]+\.blob\.core\.windows\.net$/,
  /^aibhoomi\.rurtech\.ai$/,
  /^landsatlook\.usgs\.gov$/,
];

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".eot": "application/vnd.ms-fontobject", ".wasm": "application/wasm", ".pdf": "application/pdf",
  ".tif": "image/tiff", ".tiff": "image/tiff", ".geojson": "application/geo+json", ".csv": "text/csv; charset=utf-8",
  ".gpx": "application/gpx+xml", ".kml": "application/vnd.google-earth.kml+xml", ".rtz": "application/xml",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".glb": "model/gltf-binary", ".pbf": "application/x-protobuf",
};

function createServer({ appDir, getKey, getBearer, allowOrigin }) {
  const mmgisDir = path.join(appDir, "mmgis");
  const extDir = path.join(appDir, "ext");
  const missionDir = path.join(appDir, "mission");
  const files = new Map(); // token -> absolute path of a file the user opened

  function registerFile(p) {
    const abs = path.resolve(p);
    for (const [t, v] of files) if (v === abs) return t;
    const token = crypto.randomBytes(12).toString("hex");
    files.set(token, abs);
    return token;
  }

  function send(res, code, body, type = "application/json; charset=utf-8", extra = {}) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    res.writeHead(code, { "Content-Type": type, "Content-Length": buf.length, "Cache-Control": "no-store", ...extra });
    res.end(buf);
  }

  function serveFile(req, res, file) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return send(res, 404, { status: "failure", message: "Not found" });
      const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
      const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" };
      const range = req.headers.range;
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] !== "" ? +m[1] : 0;
        let end = m && m[2] !== "" ? +m[2] : st.size - 1;
        if (m && m[1] === "" && m[2] !== "") { start = Math.max(0, st.size - +m[2]); end = st.size - 1; }
        if (start >= st.size || end < start) {
          res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
          return res.end();
        }
        end = Math.min(end, st.size - 1);
        res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
        if (req.method === "HEAD") return res.end();
        fs.createReadStream(file, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { ...headers, "Content-Length": st.size });
        if (req.method === "HEAD") return res.end();
        fs.createReadStream(file).pipe(res);
      }
    });
  }

  function staticFrom(root, rel, req, res) {
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root)) return send(res, 403, { status: "failure" });
    serveFile(req, res, file);
  }

  function readBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", () => resolve(Buffer.alloc(0)));
    });
  }

  // Forward a request to an https URL, streaming the answer back. Follows redirects to allowed hosts.
  function forward(target, method, reqHeaders, res, body, hops = 0, extra = {}) {
    let u;
    try { u = new URL(target); } catch { return send(res, 400, { error: "Bad URL" }); }
    if (u.protocol !== "https:" || !PROXY_HOSTS.some((r) => r.test(u.hostname))) {
      return send(res, 403, { error: "Host not allowed: " + u.hostname });
    }
    const headers = { "User-Agent": "NexSat-Desktop/0.1", Accept: reqHeaders.accept || "*/*" };
    if (reqHeaders.range) headers.Range = reqHeaders.range;
    if (body && body.length) { headers["Content-Type"] = reqHeaders["content-type"] || "application/json"; headers["Content-Length"] = body.length; }
    // The NexSat login token goes only to the NexSat host, never to a redirect target elsewhere.
    if (extra.bearer && u.hostname === new URL(NEXSAT_BASE).hostname) headers.Authorization = "Bearer " + extra.bearer;
    const up = https.request(u, { method, headers, timeout: extra.timeout || 90000 }, (r) => {
      if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location && hops < 5) {
        r.resume();
        const next = new URL(r.headers.location, u).toString();
        const m = r.statusCode === 303 ? "GET" : method;
        return forward(next, m, reqHeaders, res, m === "GET" ? null : body, hops + 1, extra);
      }
      const out = {};
      for (const h of ["content-type", "content-length", "content-encoding", "content-range", "accept-ranges", "content-disposition", "etag", "last-modified"]) {
        if (r.headers[h]) out[h] = r.headers[h];
      }
      out["Cache-Control"] = "no-store";
      res.writeHead(r.statusCode || 502, out);
      r.pipe(res);
    });
    up.on("timeout", () => up.destroy(new Error("timeout")));
    up.on("error", (e) => {
      log.warn("proxy error", log.redactUrl(target), e.message);
      if (!res.headersSent) send(res, 502, { error: "unavailable", detail: e.code || e.message });
      else res.end();
    });
    if (body && body.length) up.write(body);
    up.end();
  }

  // MMGIS API routes that need its database answer with a polite failure. The client degrades gracefully.
  function mmgisStub(pathname, res) {
    if (/options/i.test(pathname)) return send(res, 200, { status: "success", options: {} });
    if (/\/api\/missions/i.test(pathname)) return send(res, 200, { status: "success", missions: [] });
    return send(res, 200, { status: "failure", message: "Not available in NexSat Desktop (no MMGIS database)." });
  }

  const server = http.createServer(async (req, res) => {
    let u;
    try { u = new URL(req.url, "http://127.0.0.1"); } catch { return send(res, 400, "bad request", "text/plain"); }
    // The local MMGIS page (another port on this PC) reads NexSat feeds from here as ordinary layer addresses. Only
    // that one origin is allowed to; any other web page gets no permission to read the answers.
    const origin = req.headers.origin;
    if (origin && allowOrigin && allowOrigin() && origin === allowOrigin()) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type, Accept");
      if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    }
    let p;
    try { p = decodeURIComponent(u.pathname); } catch { p = u.pathname; }
    try {
      if (p === "/" || p === "/index.html") return serveFile(req, res, path.join(mmgisDir, "index.html"));
      if (p.startsWith("/nexsat/mission/")) return staticFrom(missionDir, p.slice("/nexsat/mission/".length), req, res);
      if (p.startsWith("/Missions/NexSat/")) return staticFrom(missionDir, p.slice("/Missions/NexSat/".length), req, res);
      if (p.startsWith("/nexsat/ext/")) return staticFrom(extDir, p.slice("/nexsat/ext/".length), req, res);
      if (p.startsWith("/local/")) {
        const file = files.get(p.split("/")[2]);
        if (!file) return send(res, 404, { error: "File not registered" });
        return serveFile(req, res, file);
      }
      if (p === "/proxy") {
        const body = req.method === "POST" ? await readBody(req) : null;
        return forward(u.searchParams.get("url"), req.method, req.headers, res, body);
      }
      if (p.startsWith("/nexsat-api/")) {
        // NexSat platform API. The access key is added here, from the main process, never by the page.
        const target = new URL(p.slice("/nexsat-api/".length).replace(/^\/+/, ""), NEXSAT_BASE);
        for (const [k, v] of u.searchParams) if (k !== "key") target.searchParams.append(k, v);
        const key = getKey();
        if (key) target.searchParams.set("key", key);
        const body = req.method === "POST" ? await readBody(req) : null;
        // Analyses on the NexSat GPU server (outlines, mosaics, the agent) can run for minutes.
        const bearer = getBearer ? await getBearer() : "";
        return forward(target.toString(), req.method, req.headers, res, body, 0, { bearer, timeout: 600000 });
      }
      if (/^\/api\//i.test(p)) return mmgisStub(p, res);
      return staticFrom(mmgisDir, p.replace(/^\/+/, ""), req, res);
    } catch (e) {
      log.error("server error", p, e.message);
      if (!res.headersSent) send(res, 500, { error: "internal" });
    }
  });

  return {
    registerFile,
    listen() {
      return new Promise((resolve, reject) => {
        // A fixed port keeps feed addresses saved in a map valid from one start to the next; a free one is the fallback.
        const any = () => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(server.address().port)); };
        server.once("error", any);
        server.listen(47833, "127.0.0.1", () => { server.removeListener("error", any); resolve(server.address().port); });
      });
    },
    close() { server.close(); },
  };
}

module.exports = { createServer, NEXSAT_BASE };
