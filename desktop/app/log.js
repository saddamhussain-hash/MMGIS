// Minimal logger. Never writes an access key: key= query values and any registered secret are masked.
"use strict";

const fs = require("fs");
const path = require("path");

let file = null;
const secrets = new Set();

function mask(s) {
  if (!s) return "";
  return s.length <= 4 ? "****" : "****" + s.slice(-4);
}

function redact(text) {
  let t = String(text);
  t = t.replace(/([?&](?:key|api_key|access_key|token|sig|se|sp|sv|sr|skoid|sktid|skt|ske|sks|skv)=)[^&\s"']+/gi, "$1[hidden]");
  for (const s of secrets) if (s && s.length >= 6) t = t.split(s).join(mask(s));
  return t;
}

function write(level, args) {
  const line = `${new Date().toISOString()} ${level} ${args.map((a) => redact(typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`;
  if (file) { try { fs.appendFileSync(file, line + "\n"); } catch { /* ignore */ } }
  if (level === "ERROR") console.error(line); else console.log(line);
}

module.exports = {
  init(dir) {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, "nexsat-desktop.log");
    try { if (fs.existsSync(file) && fs.statSync(file).size > 5e6) fs.renameSync(file, file + ".old"); } catch { /* ignore */ }
  },
  addSecret(s) { if (s) secrets.add(s); },
  removeSecret(s) { secrets.delete(s); },
  mask, redact, redactUrl: redact,
  info: (...a) => write("INFO", a),
  warn: (...a) => write("WARN", a),
  error: (...a) => write("ERROR", a),
  get file() { return file; },
};
