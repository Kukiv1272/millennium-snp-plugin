#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import https from "node:https";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let CACHE_ROOT = path.join(ROOT, "cache");
let CACHE_DIR = path.join(CACHE_ROOT, "cards");
let COVERS_DIR = path.join(CACHE_ROOT, "covers");
let STATE_FILE = path.join(CACHE_ROOT, "plugin-state.json");
let SIZE_FILE = path.join(CACHE_ROOT, "plugin-size.json");

function readJsonQuiet(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function canUseDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function applyCacheConfig() {
  const cfg = readJsonQuiet(path.join(os.tmpdir(), "snp-config.json")) || {};
  if (cfg.tokens_path) process.env.SNP_TOKENS_FILE = cfg.tokens_path;
  const desired = process.env.SNP_CACHE_DIR_OVERRIDE || cfg.cache_dir || path.join(ROOT, "cache");
  if (desired !== CACHE_ROOT && !canUseDir(desired)) {
    console.log(`[cache] нельзя писать в ${desired}, остаюсь в ${CACHE_ROOT}`);
    process.env.SNP_CACHE_DIR = CACHE_ROOT;
    return;
  }
  CACHE_ROOT = desired;
  CACHE_DIR = path.join(desired, "cards");
  COVERS_DIR = path.join(desired, "covers");
  STATE_FILE = path.join(desired, "plugin-state.json");
  SIZE_FILE = path.join(desired, "plugin-size.json");
  process.env.SNP_CACHE_DIR = desired;
}

const DAEMON_MODE = process.argv[2] === "daemon";

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      out[key] = true;
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

function writeFileAtomic(file, data) {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.writeFileSync(file, data);
    } catch {}
  }
}

function writeState(patch) {
  
  const state = { ...patch, ts: new Date().toISOString() };
  try {
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
    writeFileAtomic(STATE_FILE, JSON.stringify(state, null, 2));
    
    writeFileAtomic(path.join(os.tmpdir(), "snp-state.json"), JSON.stringify(state));
  } catch {}
}

function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        const s = dirStats(p);
        files += s.files;
        bytes += s.bytes;
      } else {
        files++;
        bytes += fs.statSync(p).size;
      }
    }
  } catch {}
  return { files, bytes };
}

function writeSize() {
  try {
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
    const s = dirStats(CACHE_ROOT);
    writeFileAtomic(SIZE_FILE, JSON.stringify(s));
    
    writeFileAtomic(path.join(os.tmpdir(), "snp-size.json"), JSON.stringify(s));
    return s;
  } catch {
    return { files: 0, bytes: 0 };
  }
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    return null;
  }
}

async function fetchJson(url, proxy, timeoutMs = 10000) {
  
  if (proxy && /^socks5:/i.test(proxy)) {
    const https = await import("node:https");
    const { SocksProxyAgent } = await import("socks-proxy-agent");
    const agent = new SocksProxyAgent(proxy);
    const body = await new Promise((resolve, reject) => {
      const req = https.get(url, { agent, headers: { "User-Agent": "millennium-snp-plugin" }, timeout: timeoutMs }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", reject);
    });
    if (body.status !== 200) throw new Error(`HTTP ${body.status}`);
    return JSON.parse(body.text);
  }

  const opts = { signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "millennium-snp-plugin" } };
  if (proxy) {
    const { ProxyAgent } = await import("undici");
    opts.dispatcher = new ProxyAgent(proxy);
  }
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function pollStatsfm(user, proxy) {
  const j = await fetchJson(
    `https://api.stats.fm/api/v1/users/${encodeURIComponent(user)}/streams/current`,
    proxy || null
  );
  const item = j?.item;
  const track = item?.track;
  if (!track) return null;
  const artists = (track.artists || []).map((a) => a.name).filter(Boolean);
  const album = track.albumName || (track.albums || []).map((a) => a.name).find(Boolean) || "";
  const cover = track.image || (track.albums || []).map((a) => a.image).find(Boolean) || "";
  return {
    ok: true,
    playing: item.isPlaying === true,
    artist: artists.join(", "),
    title: track.name || "",
    album,
    coverUrl: cover,
    source: "stats.fm",
  };
}

function writeNowPlaying(data) {
  try {
    const body = JSON.stringify({ ...data, ts: Date.now() });
    writeFileAtomic(NOWPLAYING_FILE, body);
  } catch {}
}

let lastPollError = "";
let lastAutoKey = "";
let lastAutoTs = 0;
let idleCleanupDone = false; 

const PROXY_PORTS = [10809, "socks5://127.0.0.1:10808", 7890, 7897, 1080, 2080, 8889];
const SOCKS_PORT = 10808; 
let proxyCache = { at: 0, url: null };

function normalizeProxy(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if (!/^[a-z]+:\/\//i.test(s)) s = "http://" + s;
  return s.replace(/\/+$/, "");
}

function tcpAlive(host, port, timeout = 400) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function detectProxy() {
  const now = Date.now();
  if (proxyCache.url !== null && now - proxyCache.at < 300000) return proxyCache.url;

  const candidates = [];
  for (const key of ["SNP_PROXY_OVERRIDE", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"]) {
    const v = normalizeProxy(process.env[key]);
    if (v) candidates.push(v);
  }
  for (const port of PROXY_PORTS) {
    
    candidates.push(typeof port === "string" ? port : `http://127.0.0.1:${port}`);
  }

  for (const url of [...new Set(candidates)]) {
    let host = "127.0.0.1";
    let port = 80;
    try {
      const u = new URL(url);
      host = u.hostname;
      port = Number(u.port) || (u.protocol === "https:" || u.protocol === "socks5:" ? 443 : 80);
    } catch {
      continue;
    }
    if (await tcpAlive(host, port)) {
      proxyCache = { at: now, url };
      console.log(`[proxy] using ${url}`);
      return url;
    }
  }
  proxyCache = { at: now, url: "" };
  return "";
}

async function withProxyFallback(fn, proxy) {
  try {
    return await fn(null);
  } catch (e1) {
    if (!proxy) throw e1;
    try {
      return await fn(proxy);
    } catch {
      throw e1; 
    }
  }
}

let lbBlockedUntil = 0;
let lbRetryStep = 0;

function lbAvailable() {
  return Date.now() >= lbBlockedUntil;
}

function lbMarkBlocked() {
  const waits = [60_000, 120_000, 300_000, 300_000];
  const wait = waits[Math.min(lbRetryStep, waits.length - 1)];
  lbRetryStep++;
  lbBlockedUntil = Date.now() + wait;
  return wait;
}

async function clearShowcaseIfIdle(cfg, idleKnown) {
  const sc = cfg.showcase || {};
  if (!sc.enabled || idleCleanupDone || !idleKnown) return;
  idleCleanupDone = true;
  try {
    console.log("[daemon] paused/stopped: clearing showcase");
    await cmdCleanup();
  } catch (e) {
    console.log(`[daemon] pause cleanup failed: ${e.message}`);
  }
}

const itunesCoverCache = new Map();
const COVER_CACHE_MAX = 500;

function coverCacheSet(key, value) {
  if (itunesCoverCache.size >= COVER_CACHE_MAX && !itunesCoverCache.has(key)) {
    itunesCoverCache.delete(itunesCoverCache.keys().next().value);
  }
  itunesCoverCache.set(key, value);
}

function normText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();
}

function tokenSet(value) {
  const n = normText(value);
  return n ? n.split(" ") : [];
}

function hasAllTokens(hay, needle) {
  const need = tokenSet(needle);
  if (!need.length) return false;
  const have = new Set(tokenSet(hay));
  return need.every((t) => have.has(t));
}

function artistMatches(resultArtist, artists) {
  const flat = normText(resultArtist).replace(/ /g, "");
  return artists.some((a) => {
    if (hasAllTokens(resultArtist, a)) return true;
    const needle = normText(a).replace(/ /g, "");
    return needle.length > 2 && flat.includes(needle);
  });
}

function albumTextMatches(resultName, names) {
  return names.some((n) => n && hasAllTokens(resultName, n));
}

function itunesArtwork(result) {
  const url = result?.artworkUrl100 || "";
  if (!url) return "";
  return url.replace(/\/\d+x\d+bb\.jpg$/, "/600x600bb.jpg");
}

async function deezerTrackCover(term, proxy, artists, titles) {
  if (!proxy) return "";
  try {
    const j = await fetchJson(
      `https://api.deezer.com/search?limit=15&q=${encodeURIComponent(term)}`,
      proxy,
      8000
    );
    for (const item of j?.data || []) {
      if (!artistMatches(item?.artist?.name, artists)) continue;
      if (titles.length && !titles.some((v) => hasAllTokens(item?.title, v))) continue;
      const url = item?.album?.cover_xl || item?.album?.cover_big || "";
      if (url) return url;
    }
  } catch {}
  return "";
}

async function deezerAlbumCover(term, proxy, artists, names) {
  if (!proxy) return "";
  try {
    const j = await fetchJson(
      `https://api.deezer.com/search/album?limit=15&q=${encodeURIComponent(term)}`,
      proxy,
      8000
    );
    for (const item of j?.data || []) {
      if (!artistMatches(item?.artist?.name, artists)) continue;
      if (!albumTextMatches(item?.title, names)) continue;
      const url = item.cover_xl || item.cover_big || "";
      if (url) return url;
    }
  } catch {}
  return "";
}

function titleVariants(title, artists) {
  const out = [];
  const push = (s) => {
    const v = String(s || "")
      .replace(/[\(（\[「].*?[\)）\]」]/g, " ")
      .replace(/^[\s\-–—:\/]+|[\s\-–—:\/]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!v) return;
    const n = normText(v);
    if (!n) return;
    if (out.some((o) => normText(o) === n)) return;
    out.push(v);
  };
  const base = [title];
  for (const a of artists) {
    if (title.length > a.length && title.slice(0, a.length).toLowerCase() === a.toLowerCase()) {
      const rest = title.slice(a.length).replace(/^[\s\-–—:\/]+/, "");
      if (rest) base.push(rest);
    }
  }
  const expanded = [];
  for (const p of base) {
    expanded.push(p);
    if (p.includes("/")) for (const seg of p.split("/")) expanded.push(seg);
  }
  for (const p of expanded) push(p);
  return out.slice(0, 6);
}

async function yandexCover(terms, artists, names, titles) {
  for (const term of terms) {
    try {
      const j = await fetchJson(
        `https://api.music.yandex.net/search?text=${encodeURIComponent(term)}&type=track&page=0`,
        null,
        8000
      );
      for (const item of j?.result?.tracks?.results || []) {
        const artistName = (item?.artists || []).map((a) => a?.name || "").join(", ");
        if (!artistMatches(artistName, artists)) continue;
        const album = (item?.albums || [])[0] || {};
        const trackName = item?.title || "";
        const albumName = album.title || "";
        if (titles.length && !(titles.some((v) => hasAllTokens(trackName, v)) || albumTextMatches(albumName, names))) continue;
        const raw = album.coverUri || item?.coverUri || "";
        if (!raw) continue;
        return `https://${raw.replace("%%", "1000x1000")}`;
      }
    } catch (e) {
      console.log(`[cover] yandex failed: ${e.message}`);
      return "";
    }
  }
  return "";
}

async function resolveCover(track, proxy) {
  if (track.coverUrl && !/weserv\.nl|coverartarchive|archive\.org/.test(track.coverUrl)) return track;
  const title = track.title || "";
  const album = track.album || "";
  const artists = (track.artist || "")
    .split(/\s*(?:,| и | & | feat\. | feat | x | X )\s*/)
    .map((a) => a.trim())
    .filter(Boolean);
  const lead = artists[0] || "";
  if (!lead && !title) return track;

  const key = `${lead}|${album}|${title}`;
  if (itunesCoverCache.has(key)) {
    const cached = itunesCoverCache.get(key);
    return cached ? { ...track, coverUrl: cached } : track;
  }

  const variants = titleVariants(title, artists);
  const titles = variants.length ? variants : [title].filter(Boolean);
  const names = [album, ...titles].filter(Boolean);
  const terms = [];
  if (lead && album) terms.push(`${lead} ${album}`);
  for (const v of titles) if (lead) terms.push(`${lead} ${v}`);
  if (!lead && title) terms.push(title);
  const uniqTerms = [...new Set(terms)].slice(0, 8);

  const yandex = await yandexCover(uniqTerms, artists, names, titles);
  if (yandex) {
    coverCacheSet(key, yandex);
    console.log(`[cover] yandex: ${lead} — ${album || title}`);
    return { ...track, coverUrl: yandex };
  }

  for (const term of uniqTerms) {
    try {
      const j = await fetchJson(
        `https://itunes.apple.com/search?media=music&entity=album&limit=15&term=${encodeURIComponent(term)}`,
        proxy || null,
        8000
      );
      for (const r of j?.results || []) {
        if (!artistMatches(r.artistName, artists)) continue;
        if (!albumTextMatches(r.collectionName, names)) continue;
        const url = itunesArtwork(r);
        if (!url) continue;
        coverCacheSet(key, url);
        console.log(`[cover] itunes album: ${r.artistName} — ${r.collectionName}`);
        return { ...track, coverUrl: url };
      }
    } catch (e) {
      console.log(`[cover] itunes failed: ${e.message}`);
      break;
    }
  }

  for (const v of titles) {
    const term = `${lead} ${v}`.trim();
    const url = await deezerTrackCover(term, proxy, artists, [v]);
    if (url) {
      coverCacheSet(key, url);
      console.log(`[cover] deezer track: ${term.slice(0, 40)}`);
      return { ...track, coverUrl: url };
    }
  }

  for (const term of uniqTerms) {
    const url = await deezerAlbumCover(term, proxy, artists, names);
    if (url) {
      coverCacheSet(key, url);
      console.log(`[cover] deezer album: ${term.slice(0, 40)}`);
      return { ...track, coverUrl: url };
    }
  }

  for (const v of titles) {
    try {
      const term = `${lead} ${v}`.trim();
      const j = await fetchJson(
        `https://itunes.apple.com/search?media=music&entity=song&limit=15&term=${encodeURIComponent(term)}`,
        proxy || null,
        8000
      );
      for (const r of j?.results || []) {
        if (!artistMatches(r.artistName, artists)) continue;
        if (!hasAllTokens(r.trackName, v)) continue;
        const url = itunesArtwork(r);
        if (!url) continue;
        coverCacheSet(key, url);
        console.log(`[cover] itunes song: ${r.artistName} — ${r.trackName}`);
        return { ...track, coverUrl: url };
      }
    } catch {}
  }

  coverCacheSet(key, "");
  return track;
}

async function pollOnce() {
  applyCacheConfig();
  const cfg = readConfig();  
  
  if (!cfg) return;
  applyStatusLanguage(cfg.language);
  const proxy = await detectProxy();
  let track = null;
  let idleKnown = false; 
  if (cfg.statsfm_username) {
    try {
      track = await withProxyFallback((p) => pollStatsfm(cfg.statsfm_username, p), proxy);
      lastPollError = "";
      idleKnown = true;
    } catch (e) {
      lastPollError = `stats.fm: ${e.message}`;
    }
  }
  
  if (cfg.listenbrainz_username && lbAvailable() && !(track && track.playing)) {
    try {
      const { pollListenbrainz } = await import("../src/listenbrainz.js");
      const socks = `socks5://127.0.0.1:${SOCKS_PORT}`;
      const candidates = [];
      if (await tcpAlive("127.0.0.1", SOCKS_PORT)) candidates.push(socks);
      if (proxy && proxy !== socks) candidates.push(proxy);
      candidates.push(""); 
      let lb = null;
      let lastErr = null;
      for (const p of candidates) {
        try {
          lb = await pollListenbrainz(cfg.listenbrainz_username, fetchJson, p);
          lastErr = null;
          if (p !== proxy && p) console.log(`[proxy] LB via ${p}`);
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      if (lastErr) throw lastErr;
      if (lb && (lb.playing || !track)) track = lb;
      if (lb) {
        lastPollError = "";
        idleKnown = true;
        lbRetryStep = 0; 
      } else if (!cfg.statsfm_username) {
        idleKnown = true; 
      }
    } catch (e) {
      
      if (/timeout|aborted|ECONN|ETIMEDOUT|EHOSTUNREACH|ECONNRESET|JSON/i.test(String(e?.message))) {
        const wait = lbMarkBlocked();
        console.log(`[daemon] ListenBrainz unavailable (${e.message}), retry in ${Math.round(wait / 60000)} min`);
      } else if (!track) {
        lastPollError = `ListenBrainz: ${e.message}`;
      }
    }
  }
  
  let display = track && track.playing ? track : null;
  if (!display) {
    writeNowPlaying({ ok: false, error: idleKnown ? "nothing playing" : (lastPollError || "nothing playing") });
    
    if (idleKnown) await applyStatus(null, cfg.status_enabled !== false);
    await clearShowcaseIfIdle(cfg, idleKnown);
    lastAutoKey = "";
    lastAutoTs = 0;
    return;
  }
  
  if (display && (!display.coverUrl || /weserv\.nl|coverartarchive|archive\.org/.test(display.coverUrl))) {
    display = await resolveCover(display, proxy);
  }

  writeNowPlaying(display);
  await applyStatus(display, cfg.status_enabled !== false);

  const sc = cfg.showcase || {};
  idleCleanupDone = false;
  
  if (sc.enabled) {
    const dedup = sc.dedup === "track" ? "track" : "album";
    const key = dedup === "album"
      ? `album:${display.artist}|${display.album || display.title}`
      : `track:${display.artist}|${display.title}`;
    const now = Date.now();
    if (key !== lastAutoKey && now - lastAutoTs > 60000) {
      lastAutoKey = key;
      lastAutoTs = now;
      try {
        await cmdUpload({
          artist: display.artist,
          title: display.title,
          album: display.album,
          cover: display.coverUrl,
          type: sc.type || 22,
          stretch: sc.stretch || "wide",
          slot: sc.slot || 0,
          dedup,
        });
      } catch (e) {
        console.log(`[daemon] auto upload failed: ${e.message}`);
      }
    }
  }
}

async function withSteam(fn) {
  const mod = await ensureSession();

  try {
    return await fn(mod.community);
  } finally {
    
    if (!DAEMON_MODE) {
      try {
        mod.client.logOff();
      } catch {}
    }
  }
}

let sessionMod = null;
let sessionPromise = null;

async function ensureSession() {
  if (sessionMod) return sessionMod;
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const mod = await import("../src/steam.js");
      await mod.login();
      
      try {
        const agent = new https.Agent({ keepAlive: false, maxCachedSessions: 0 });
        mod.community.request = mod.community.request.defaults({ forever: false, agent });
      } catch {}

      if (process.env.SNP_TRACE) {
        const inner = mod.community.request;
        mod.community.request = (opts, cb) => {
          const label = `${opts.method || "GET"} ${String(opts.uri || opts.url).slice(0, 90)}`;
          console.log(`[req] -> ${label}`);
          const t0 = Date.now();
          inner(opts, (err, res, body) => {
            console.log(`[req] <- ${label} :: ${err ? "ERR " + String(err.message).slice(0, 120) : "HTTP " + res?.statusCode} (${Date.now() - t0}ms)`);
            cb(err, res, body);
          });
        };
      }

      sessionMod = mod;
      
      try {
        mod.client.on("playingState", (blocked, appid) => {
          console.log(`[steam] playingState blocked=${blocked} appid=${appid}`);
        });
      } catch {}
      return mod;
    })().catch((e) => {
      sessionPromise = null;
      throw e;
    });
  }
  return sessionPromise;
}

const STATUS_TEMPLATES = {
  ru: "Слушаю {title} • {artist}",
  en: "Listening to {title} • {artist}",
};
let STATUS_TEMPLATE = process.env.STATUS_TEMPLATE || STATUS_TEMPLATES.ru;
let lastStatusText = null;
let lastStatusAt = 0;
let lastStatusFailAt = 0;

function applyStatusLanguage(language) {
  if (process.env.STATUS_TEMPLATE) return;
  const code = String(language || "").toLowerCase().slice(0, 2) === "ru" ? "ru" : "en";
  const next = STATUS_TEMPLATES[code];
  if (next === STATUS_TEMPLATE) return;
  STATUS_TEMPLATE = next;
  lastStatusText = null;
  lastStatusAt = 0;
}

function formatStatus(track) {
  return STATUS_TEMPLATE
    .replaceAll("{title}", track.title || "")
    .replaceAll("{artist}", track.artist || "")
    .replaceAll("{album}", track.album || "")
    .trim();
}

async function applyStatus(track, enabled = true) {
  
  if (!enabled) {
    if (lastStatusText === null || !sessionMod) return;
    try {
      sessionMod.clearNowPlaying();
      lastStatusText = null;
      lastStatusAt = 0;
      console.log("[status] cleared (disabled)");
    } catch {}
    return;
  }
  if (!track || !track.title) {
    if (lastStatusText === null || !sessionMod) return;
    try {
      sessionMod.clearNowPlaying();
      lastStatusText = null;
      lastStatusAt = 0;
      console.log("[status] cleared");
    } catch {}
    return;
  }
  try {
    const mod = await ensureSession();
    const text = formatStatus(track);
    if (!text) return;
    const now = Date.now();
    
    if (text === lastStatusText && now - lastStatusAt < 60000) return;
    mod.setNowPlayingText(text);
    lastStatusText = text;
    lastStatusAt = now;
    console.log(`[status] ${text}`);
  } catch (e) {
    
    if (Date.now() - lastStatusFailAt > 60000) {
      lastStatusFailAt = Date.now();
      console.log(`[status] failed: ${e.message}`);
    }
  }
}

async function applyShowcaseEnv(a) {
  
  if (a.type) process.env.SHOWCASE_TYPE = String(a.type);
  if (a.stretch) process.env.SHOWCASE_STRETCH = String(a.stretch);
  if (a.slot !== undefined) process.env.SHOWCASE_SLOT = String(a.slot);
  if (a.dedup) process.env.SHOWCASE_DEDUP = String(a.dedup);
  
  process.env.SNP_PROXY = await detectProxy();
}

async function withTlsRetry(fn, attempts = 3) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const msg = String(e?.message || e);
      const transient = /EPROTO|ECONNRESET|socket hang up|invalid session id/i.test(msg);
      if (i < attempts - 1 && transient) {
        await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
        continue;
      }
      console.log(`[tls-retry] giving up: ${e?.stack || msg}`);
      throw e;
    }
  }
}

let artworkChain = Promise.resolve();
function artworkOp(fn) {
  const run = artworkChain.then(fn, fn);
  artworkChain = run.then(() => {}, () => {});
  return run;
}

async function cmdUploadNow(a) {
  let p = a;
  if (a.json && typeof a.json === "string") {
    try {
      p = { ...JSON.parse(fs.readFileSync(a.json, "utf8")), _: a._ };
    } catch (e) {
      throw new Error(`не удалось прочитать ${a.json}: ${e.message}`);
    }
  }
  const artist = p.artist || "";
  const title = p.title || "";
  const album = p.album || "";
  const coverUrl = p.cover || "";
  if (!title) throw new Error("не передан title");

  await applyShowcaseEnv(p);

  const type = parseInt(p.type || "22", 10) === 13 ? 13 : 22;
  const slot = parseInt(p.slot || "0", 10) || 0;
  const dedup = p.dedup === "track" ? "track" : "album";
  
  applyCacheConfig();

  const { getCard } = await import("../src/card.js");
  const showcase = await import("../src/showcase.js");

  const { CARD_VERSION } = await import("../src/card.js");
  const { config } = await import("../src/config.js");
  const scope =
    dedup === "album"
      ? `${artist}||${album || title}`
      : `${artist}||${album || title}||${title}`;
  const albumKey = `${scope}||${coverUrl || ""}||${CARD_VERSION}|stretch=${config.showcase.stretch}`.toLowerCase();

  const result = await withTlsRetry(() =>
    withSteam(async (community) => {
      if (dedup === "album" && !p.force) {
        const existing = await showcase.findArtworkByAlbum(community, albumKey);
        if (existing) {
          await showcase.updateShowcase(community, existing, type, slot);
          await showcase.cleanupOldArtworks(community, existing);
          return { ok: true, reused: true, fileId: existing };
        }
      }

      const png = await getCard({ artist, title, album, coverUrl });
      showcase.uploadShowcaseArtwork._albumKey = albumKey;
      const id = await showcase.uploadShowcaseArtwork(community, png);
      await showcase.updateShowcase(community, id, type, slot);
      const removed = await showcase.cleanupOldArtworks(community, id);
      return { ok: true, reused: false, fileId: id, cleaned: removed };
    })
  );

  console.log(JSON.stringify(result));
  writeState({ action: "upload", ok: true, error: null, ...result, key: albumKey, title, artist });
  
  writeSize();
  return result;
}

const cmdUpload = (a) => artworkOp(() => cmdUploadNow(a));

async function cmdCleanupNow() {
  const showcase = await import("../src/showcase.js");
  const removedCount = await withTlsRetry(() =>
    withSteam(async (community) => {
    const { reqRetry } = showcase;
    const { myProfileUrl } = await import("../src/steam.js");
    const { body } = await reqRetry(community, "GET", { uri: `${myProfileUrl()}/images` });
    let removed = 0;
    for (const [id, text] of showcase.parseGalleryItems(body)) {
      const ours = text.includes(showcase.ART_SIGNATURE) || text.trim() === showcase.LEGACY_TITLE;
      if (!ours) continue;
      if (await showcase.deleteArtwork(community, id)) removed++;
    }
    return removed;
    })
  );
  console.log(JSON.stringify({ ok: true, removed: removedCount }));
  writeState({ action: "cleanup", ok: true, error: null, removed: removedCount });
}

const cmdCleanup = () => artworkOp(() => cmdCleanupNow());

const CMD_FILE = path.join(os.tmpdir(), "snp-cmd.json");
const PID_FILE = path.join(os.tmpdir(), "snp-daemon.pid");
const BEAT_FILE = path.join(os.tmpdir(), "snp-daemon.beat");
const QUIT_FILE = path.join(os.tmpdir(), "snp-daemon.quit");
const PLUGIN_BEAT_FILE = path.join(os.tmpdir(), "snp-plugin.beat");
const CONFIG_FILE = path.join(os.tmpdir(), "snp-config.json");
const NOWPLAYING_FILE = path.join(os.tmpdir(), "snp-nowplaying.json");

function readNum(file) {
  try {
    const n = parseInt(fs.readFileSync(file, "utf8").trim(), 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function readCommand() {
  try {
    return JSON.parse(fs.readFileSync(CMD_FILE, "utf8"));
  } catch {
    return null;
  }
}

function readBuildId() {
  try {
    return fs.readFileSync(path.join(os.tmpdir(), "snp-build.txt"), "utf8").trim();
  } catch {
    return "";
  }
}

async function runCommand(c) {
  const params = c.params || {};
  if (c.cmd === "upload") return cmdUpload(params);
  if (c.cmd === "cleanup") return cmdCleanup();
  if (c.cmd === "status") {
    
    const mod = await ensureSession();
    if (params.text) {
      mod.setNowPlayingText(String(params.text));
      lastStatusText = String(params.text);
    } else {
      mod.clearNowPlaying();
      lastStatusText = null;
    }
    writeState({ action: "status", ok: true, error: null, text: params.text || "" });
    return;
  }
  if (c.cmd === "persona") {
    
    const mod = await ensureSession();
    const id = mod.client.steamID ? mod.client.steamID.getSteamID64() : "";
    const p = mod.client.users && id ? mod.client.users[id] : null;
    const data = p
      ? {
          player_name: p.player_name,
          persona_state: p.persona_state,
          game_name: p.game_name,
          gameid: p.gameid,
          rich_presence: p.rich_presence,
          blocked: mod.client._playingBlocked,
        }
      : { id, blocked: mod.client._playingBlocked };
    writeState({ action: "persona", ok: true, error: null, data });
    return;
  }
  if (c.cmd === "clear-cache") {
    fs.rmSync(CACHE_DIR, { recursive: true, force: true });
    fs.rmSync(COVERS_DIR, { recursive: true, force: true });
    writeSize();
    writeState({ action: "clear-cache", ok: true });
    return;
  }
  if (c.cmd === "cache-size") {
    writeSize();
    return;
  }
}

function setupDaemonLog() {
  const file = path.join(os.tmpdir(), "snp-daemon.log");
  try {
    if (fs.statSync(file).size > 2 * 1024 * 1024) fs.truncateSync(file, 0);
  } catch {}
  const stream = fs.createWriteStream(file, { flags: "a" });
  const write = (...args) => {
    const line = args
      .map((a) => {
        if (typeof a === "string") return a;
        if (a instanceof Error) return a.stack || a.message;
        return String(a);
      })
      .join(" ");
    stream.write(line + "\n");
  };
  console.log = write;
  console.error = write;
  console.warn = write;
}

let steamCheck = { at: 0, running: false };
function steamIsRunning() {
  if (Date.now() - steamCheck.at < 30000) return Promise.resolve(steamCheck.running);
  return new Promise((resolve) => {
    execFile("tasklist.exe", ["/FI", "IMAGENAME eq steam.exe", "/NH"], { windowsHide: true }, (err, out) => {
      steamCheck = { at: Date.now(), running: !err && /steam\.exe/i.test(out) };
      resolve(steamCheck.running);
    });
  });
}

async function startDaemon() {
  setupDaemonLog();
  applyCacheConfig();
  
  process.on("uncaughtException", (e) => {
    console.log(`[daemon] uncaught: ${e.message}`);
  });
  process.on("unhandledRejection", (e) => {
    console.log(`[daemon] unhandled: ${String(e)}`);
  });
  
  try {
    const pid = parseInt(fs.readFileSync(PID_FILE, "utf8"), 10);
    if (pid && pid !== process.pid) {
      try {
        process.kill(pid, 0); 
        process.exit(0);
      } catch {}
    }
  } catch {}
  fs.writeFileSync(PID_FILE, String(process.pid));

  try {
    fs.rmSync(QUIT_FILE, { force: true });
  } catch {}

  const beat = () => {
    try {
      fs.writeFileSync(BEAT_FILE, String(Date.now()));
    } catch {}
  };
  beat();
  setInterval(beat, 5000);
  
  const buildId = readBuildId();
  if (buildId) {
    setInterval(() => {
      const current = readBuildId();
      if (!current || current === buildId) return;
      console.log("[daemon] build changed, restarting");
      
      setTimeout(() => {
        try {
          fs.rmSync(PID_FILE, { force: true });
        } catch {}
        try {
          let out = "ignore";
          try {
            out = fs.openSync(path.join(os.tmpdir(), "snp-daemon.log"), "a");
          } catch {}
          const child = spawn(process.execPath, process.argv.slice(1), {
            detached: true,
            windowsHide: true,
            stdio: ["ignore", out, out],
            env: process.env,
          });
          child.unref();
        } catch (e) {
          console.log(`[daemon] respawn failed: ${e.message}`);
        }
        process.exit(0);
      }, 700);
    }, 5000);
  }
  
  let polling = false;
  const runPoll = () => {
    if (polling) return;
    polling = true;
    pollOnce()
      .catch((e) => console.log(`[daemon] poll failed: ${e.message}`))
      .finally(() => {
        polling = false;
      });
  };
  setInterval(runPoll, 15000);
  runPoll();

  let lastStaleBeatLog = 0;
  let lastId = readCommand()?.id || "";
  let busy = false;

  setInterval(async () => {
    if (busy) return;
    
    const c = readCommand();
    if (c && c.id && c.id !== lastId) {
      lastId = c.id;
      busy = true;
      try {
        await runCommand(c);
      } catch (e) {
        const msg = String(e?.message || e);
        console.log(`[daemon] ${c.cmd} failed: ${msg}`);
        writeState({ action: c.cmd, ok: false, error: msg });
      } finally {
        writeSize();
        busy = false;
      }
      return;
    }
    if (fs.existsSync(QUIT_FILE)) {
      try {
        fs.rmSync(QUIT_FILE, { force: true });
        fs.rmSync(PID_FILE, { force: true });
      } catch {}
      process.exit(0);
    }
    
    const pluginBeat = readNum(PLUGIN_BEAT_FILE);
    if (pluginBeat && Date.now() - pluginBeat > 10 * 60 * 1000) {
      if (await steamIsRunning()) {
        const now = Date.now();
        if (!lastStaleBeatLog || now - lastStaleBeatLog > 60000) {
          lastStaleBeatLog = now;
          console.log("[daemon] plugin beat stale but Steam still running, continuing");
        }
        return;
      }
      const cfg = readConfig() || {};
      try {
        if (sessionMod) sessionMod.clearNowPlaying();
      } catch {}
      if (cfg.showcase && cfg.showcase.clear_on_exit) {
        busy = true;
        try {
          console.log("[daemon] steam closed: cleaning showcase");
          await cmdCleanup();
        } catch (e) {
          console.log(`[daemon] exit cleanup failed: ${e.message}`);
        }
      }
      try {
        if (sessionMod) sessionMod.client.logOff();
      } catch {}
      try {
        fs.rmSync(PID_FILE, { force: true });
      } catch {}
      process.exit(0);
    }
  }, 1500);

  writeSize();
  
  return new Promise(() => {});
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const cmd = a._[0] || "state";

  applyCacheConfig();

  if (cmd === "daemon") return startDaemon();
  if (cmd === "upload") return cmdUpload(a);
  if (cmd === "cleanup") return cmdCleanup();
  if (cmd === "cache-size") {
    const s = dirStats(CACHE_ROOT);
    console.log(JSON.stringify(s));
    return s;
  }
  if (cmd === "clear-cache") {
    fs.rmSync(CACHE_DIR, { recursive: true, force: true });
    fs.rmSync(COVERS_DIR, { recursive: true, force: true });
    const s = dirStats(CACHE_ROOT);
    console.log(JSON.stringify({ ok: true, ...s }));
    writeState({ action: "clear-cache", ok: true, ...s });
    return s;
  }
  if (cmd === "state") {
    try {
      console.log(fs.readFileSync(STATE_FILE, "utf8"));
    } catch {
      console.log("{}");
    }
    return;
  }
  throw new Error(`unknown command: ${cmd}`);
}

main()
  .then(async (res) => {
    
    if (res === "daemon" || process.argv.includes("daemon")) return;
    
    writeSize();
    
    setTimeout(() => process.exit(0), 300);
  })
  .catch((e) => {
    const msg = String(e?.message || e);
    console.log(JSON.stringify({ ok: false, error: msg }));
    writeState({ action: process.argv[2] || "unknown", ok: false, error: msg });
    process.exit(1);
  });
