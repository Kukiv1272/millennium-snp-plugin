#!/usr/bin/env node
// Хелпер для Millennium-плагина (millennium-snp-plugin): заливает карточку
// в витрину профиля и чистит арты. Запускается плагином по необходимости,
// использует логику бота: src/steam.js (сессия), src/card.js (рендер),
// src/showcase.js (upload/showcase/cleanup).
//
// Команды:
//   upload --artist A --title T [--album X] [--cover URL]
//          [--type 22|13] [--stretch wide|vertical|none] [--slot 0]
//          [--dedup album|track] [--force]
//   cleanup               удалить все арты бота из галереи
//   cache-size            {"files":N,"bytes":M}
//   clear-cache           удалить файлы кеша карточек
//   state                 текущее состояние последней операции (JSON)
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import https from "node:https";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// ВАЖНО: не трогаем https.globalAgent! Ранее здесь отключали keep-alive и
// кеш TLS-сессий "на всякий случай", но это ломало websocket-транспорт
// steam-session (QR-вход умирал на скане). Точечные агенты живут в card.js,
// showcase.js и в withSteam.

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TOKENS_FILE = path.join(ROOT, "tokens.json");

// Кеш по умолчанию — рядом с ботом. Плагин позже переназначает его в
// <millennium>\cache\snp (путь приходит в snp-config.json от Lua), поэтому
// пути держим изменяемыми и применяем конфиг до загрузки card.js.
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

// Вызывать до первого import("../src/card.js"): тот читает SNP_CACHE_DIR один раз.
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

// Демон работает долго и держит сессию; одноразовые команды — нет.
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

// Запись через временный файл + переименование: Lua читает эти JSON-файлы
// параллельно и не должен увидеть полупустой файл в момент записи.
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
  // Без слияния с прошлым состоянием: иначе после cleanup в UI оставались
  // поля предыдущей заливки («переиспользован арт» при удалении и т.п.).
  const state = { ...patch, ts: new Date().toISOString() };
  try {
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
    writeFileAtomic(STATE_FILE, JSON.stringify(state, null, 2));
    // Копия для Lua (плагин читает обычным чтением файла, без процессов).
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

// Размер кеша складываем в файл: Lua-бэкенд читает его без запуска процессов
// (io.popen/os.execute из RPC-потока Millennium роняет LuaJIT).
function writeSize() {
  try {
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
    const s = dirStats(CACHE_ROOT);
    writeFileAtomic(SIZE_FILE, JSON.stringify(s));
    // Копия для Lua: плагин читает её обычным чтением файла.
    writeFileAtomic(path.join(os.tmpdir(), "snp-size.json"), JSON.stringify(s));
    return s;
  } catch {
    return { files: 0, bytes: 0 };
  }
}

// --- Опрос источников (перенесён из Lua: http из RPC-потока роняет бэкенд) ---

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    return null;
  }
}

async function fetchJson(url, proxy, timeoutMs = 10000) {
  // socks5:// через undici не идёт (ProxyAgent только http) — идём через node:https
  // с SocksProxyAgent; http-прокси — обычный fetch с ProxyAgent.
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
let lastTrack = null; // последний трек, который реально играл (для показа паузы)
let idleCleanupDone = false; // витрина уже очищена в текущей паузе

// Переживает перезапуск демона/Steam: иначе после рестарта пауза показывается
// как «ничего не играет». Полчаса — иначе «пауза» висела бы вечно после того,
// как музыку просто выключили.
const PAUSE_MAX_AGE_MS = 30 * 60 * 1000;

function loadLastTrack() {
  if (lastTrack) return;
  const data = readJsonQuiet(LASTTRACK_FILE);
  if (!data || !data.title) return;
  try {
    const age = Date.now() - fs.statSync(LASTTRACK_FILE).mtimeMs;
    if (age > PAUSE_MAX_AGE_MS) return;
  } catch {
    return;
  }
  lastTrack = data;
}

function saveLastTrack(track) {
  try {
    fs.writeFileSync(LASTTRACK_FILE, JSON.stringify(track));
  } catch {}
}

// --- Автоподбор локального прокси -------------------------------------------
// Настройки прокси в UI нет: если прямой доступ к stats.fm или Steam-загрузке
// не работает, ищем живой локальный прокси (v2rayN/clash и подобные) и ходим
// через него. Порядок: переменные окружения -> типовые локальные порты.
// 10808 — SOCKS5-порт v2rayN: у него часто другой выходной IP, и некоторые хосты
// (например, api.listenbrainz.org с антиботом) открываются только через него.
const PROXY_PORTS = [10809, "socks5://127.0.0.1:10808", 7890, 7897, 1080, 2080, 8889];
const SOCKS_PORT = 10808; // SOCKS5-порт v2rayN: обход антибота для ListenBrainz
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
    // строка вида "socks5://127.0.0.1:10808" — готовый URL, число — HTTP-порт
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

// Сначала напрямую, при ошибке — через прокси (если он есть).
async function withProxyFallback(fn, proxy) {
  try {
    return await fn(null);
  } catch (e1) {
    if (!proxy) throw e1;
    try {
      return await fn(proxy);
    } catch {
      throw e1; // показываем исходную ошибку прямого запроса
    }
  }
}

// Для хостов, которые из РФ не открываются напрямую (api.listenbrainz.org
// отдаёт ECONNRESET), — сначала прокси, если он найден, иначе напрямую.
async function withProxyFirst(fn, proxy) {
  if (proxy) {
    try {
      return await fn(proxy);
    } catch {}
  }
  return fn(null);
}

// --- Cooldown недоступных источников -----------------------------------------
// Если источник лежит (прокси без транзита, хост блокирован), каждый тик упирается
// в таймауты и растягивает опрос до 30–40 с: статус не обновляется, заливки стоят,
// а при паузе так продолжается бесконечно («сидит в ожидании — всё умирает»).
// После первой ошибки источник замораживаем на LB_RETRY_AFTER и ходим туда
// только раз в этот интервал, между попытками считаем его «ничего не отвечает».
const LB_RETRY_AFTER = 5 * 60 * 1000;
// Прогрессирующий backoff: транзит v2rayN дёргается — постоянные 5 минут превращали
// «временно недоступен» в «плагин не видит треки по 5+ минут». Первые повторы чаще.
let lbBlockedUntil = 0;
let lbRetryStep = 0;
let lbTested = false; // прошёл ли первый опрос LB после старта демона

function lbAvailable() {
  return Date.now() >= lbBlockedUntil;
}

function lbUnavailable() {
  return !lbTested || !lbAvailable();
}

function lbMarkBlocked() {
  const waits = [60_000, 120_000, 300_000, 300_000];
  const wait = waits[Math.min(lbRetryStep, waits.length - 1)];
  lbRetryStep++;
  lbBlockedUntil = Date.now() + wait;
  return wait;
}

// Пауза/остановка: убираем арты бота с витрины один раз за «тихий» период.
// Трогаем витрину только если источник реально ответил «не играет»: сетевая
// ошибка (403/таймаут) не должна сносить арт.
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

// --- Резолв обложки для треков без готового URL (ListenBrainz без mbid) ------
// Два бесплатных источника без ключей, доступных из РФ:
// 1. iTunes Search — напрямую; лучше всего покрывает русскоязычный контент.
// 2. Deezer — только через прокси (напрямую TLS-таймаут), лучше покрывает
//    зарубежные релизы и игровые OST. Ищем после iTunes, если тот промахнулся.
const itunesCoverCache = new Map(); // "artist|album|title" -> url | ""

async function deezerCover(term, proxy) {
  if (!proxy) return ""; // без прокси Deezer недоступен, не тратим таймаут
  try {
    const j = await fetchJson(
      `https://api.deezer.com/search/album?limit=1&q=${encodeURIComponent(term)}`,
      proxy,
      8000
    );
    return j?.data?.[0]?.cover_big || j?.data?.[0]?.cover_medium || "";
  } catch {
    return "";
  }
}

async function resolveCover(track, proxy) {
  if (track.coverUrl) return track;
  const title = track.title || "";
  // Deezer ломается на нескольких исполнителях через запятую:
  // «MellSher, Danami БАР-2» -> 0, «MellSher БАР-2» -> находит. Берём первого.
  const artist = (track.artist || "").split(",")[0].trim();
  if (!artist && !title) return track;

  const key = `${artist}|${track.album || ""}|${title}`;
  if (itunesCoverCache.has(key)) {
    const url = itunesCoverCache.get(key);
    if (url) return { ...track, coverUrl: url };
    return track; // закешированный «мимо»
  }

  // Терм «только album» убрал: слово типа «CLAY» матчит чужие релизы, и плагин
  // рисует чужую обложку. Ищем только по термам с исполнителем.
  const terms = [];
  if (artist && track.album) terms.push(`${artist} ${track.album}`);
  if (artist && title) terms.push(`${artist} ${title}`);

  for (const term of terms) {
    try {
      const j = await fetchJson(
        `https://itunes.apple.com/search?media=music&entity=album&limit=1&term=${encodeURIComponent(term)}`,
        proxy || null,
        8000
      );
      const url = j?.results?.[0]?.artworkUrl100 || "";
      if (url) {
        const big = url.replace(/\/\d+x\d+bb\.jpg$/, "/600x600bb.jpg");
        itunesCoverCache.set(key, big);
        console.log(`[cover] itunes: ${term.slice(0, 40)}`);
        return { ...track, coverUrl: big };
      }
    } catch (e) {
      console.log(`[cover] itunes failed: ${e.message}`);
      break; // сеть/прокси лежат — не долбим остальные термы
    }
  }

  // iTunes мимо — пробуем Deezer (те же термы, через прокси).
  for (const term of terms) {
    const url = await deezerCover(term, proxy);
    if (url) {
      itunesCoverCache.set(key, url);
      console.log(`[cover] deezer: ${term.slice(0, 40)}`);
      return { ...track, coverUrl: url };
    }
  }

  itunesCoverCache.set(key, ""); // «мимо» — больше не ищем для этого трека
  return track;
}

async function pollOnce() {
  applyCacheConfig();
  loadLastTrack();
  const cfg = readConfig();  // Конфиг пишется бэкендом отдельным файлом. Если прочитать не удалось
  // (файла ещё нет или попали в момент записи) — не трогаем статус и витрину,
  // иначе один неудачный опрос снимал бы «Слушаю …».
  if (!cfg) return;
  const proxy = await detectProxy();
  let track = null;
  let idleKnown = false; // источник ответил «ничего не играет» (не ошибка сети)
  if (cfg.statsfm_username) {
    try {
      track = await withProxyFallback((p) => pollStatsfm(cfg.statsfm_username, p), proxy);
      lastPollError = "";
      idleKnown = true;
    } catch (e) {
      lastPollError = `stats.fm: ${e.message}`;
    }
  }
  // ListenBrainz — второй источник. Спрашиваем, только если stats.fm не дал
  // играющий трек: там бывают и «сейчас играет», и недавние прослушивания
  // (в том числе импорт из last.fm). Недавний трек идёт как пауза.
  // После таймаута источник на cooldown: без этого каждый тик упирался в
  // 20–40 с блокировки, и при паузе плагин выглядел «умершим».
  //
  // У LB антибот на датацентровых IP: через http-прокси (10809) отдаёт
  // «Verifying your browser», а через SOCKS-порт (10808) — другой выходной IP,
  // и API отвечает. Поэтому для LB порядок прокси свой: socks5 -> http -> direct.
  if (cfg.listenbrainz_username && lbAvailable() && !(track && track.playing)) {
    try {
      const { pollListenbrainz } = await import("../src/listenbrainz.js");
      const socks = `socks5://127.0.0.1:${SOCKS_PORT}`;
      const candidates = [];
      if (await tcpAlive("127.0.0.1", SOCKS_PORT)) candidates.push(socks);
      if (proxy && proxy !== socks) candidates.push(proxy);
      candidates.push(""); // напрямую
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
      lbTested = true;
      if (lb && (lb.playing || !track)) track = lb;
      if (lb) {
        lastPollError = "";
        idleKnown = true;
        lbRetryStep = 0; // источник ожил — сбрасываем backoff
      } else if (!cfg.statsfm_username) {
        idleKnown = true; // источник ответил, просто ничего свежего нет
      }
    } catch (e) {
      // Таймаут/сеть = источник недоступен: backoff 1 → 2 → 5 → 5 мин.
      lbTested = true;
      if (/timeout|aborted|ECONN|ETIMEDOUT|EHOSTUNREACH|ECONNRESET|JSON/i.test(String(e?.message))) {
        const wait = lbMarkBlocked();
        console.log(`[daemon] ListenBrainz unavailable (${e.message}), retry in ${Math.round(wait / 60000)} min`);
      } else if (!track) {
        lastPollError = `ListenBrainz: ${e.message}`;
      }
    }
  }
  if (track && track.playing) {
    if (!lastTrack || lastTrack.title !== track.title || lastTrack.artist !== track.artist) {
      saveLastTrack(track);
    }
    lastTrack = track;
  }

  // Если источник ответил «ничего не играет», но трек был — показываем паузу,
  // а не пустоту. Ошибку сети (403 и т.п.) за паузу не выдаём.
  let display = track;
  if (!display && idleKnown && lastTrack) {
    display = { ...lastTrack, playing: false };
  }
  // Основной источник (LB) ушёл в cooldown — сеть недоступна, а не «ничего не
  // играет». Раньше это трактовалось как простой: каждые ~2 мин сносились
  // статус и витрина, а «оживал» плагин только после нового опроса через 5 мин.
  if (!display && lbUnavailable() && lastTrack) {
    display = { ...lastTrack, playing: false };
    idleKnown = false; // сетевая ошибка: статус и витрину не трогаем
  }
  if (!display) {
    writeNowPlaying({ ok: false, error: idleKnown ? "nothing playing" : (lastPollError || "nothing playing") });
    // Снимаем статус только когда источник реально ответил «не играет».
    // При сетевой ошибке (403/таймаут) статус «Слушаю …» должен остаться.
    if (idleKnown) await applyStatus(null, cfg.status_enabled !== false);
    await clearShowcaseIfIdle(cfg, idleKnown);
    return;
  }

  // Обложка для треков без готового URL (ListenBrainz часто без mbid):
  // ищем через iTunes и подставляем до записи nowplaying/заливки.
  if (display && !display.coverUrl) {
    display = await resolveCover(display, proxy);
  }

  writeNowPlaying(display);
  await applyStatus(display, cfg.status_enabled !== false);

  const sc = cfg.showcase || {};
  if (!display.playing) {
    // Пауза или остановка: статус уже снят, витрину чистим один раз за паузу.
    lastAutoKey = "";
    lastAutoTs = 0;
    await clearShowcaseIfIdle(cfg, idleKnown);
    return;
  }
  idleCleanupDone = false;

  // Авто-заливка витрины по смене трека/альбома.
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
    // Демон живёт постоянно: держим сессию, чтобы не рвать статус «Играет в …»
    // и не логиниться заново на каждую операцию. Одноразовые CLI-команды
    // (upload/cleanup из консоли) по-прежнему отключаются после работы.
    if (!DAEMON_MODE) {
      try {
        mod.client.logOff();
      } catch {}
    }
  }
}

// --- Постоянная Steam-сессия ------------------------------------------------
// Нужна, чтобы держать статус «Играет в …» между заливками: gamesPlayed живёт
// только пока клиент в сети. В демоне логинимся один раз и переиспользуем.
let sessionMod = null;
let sessionPromise = null;

async function ensureSession() {
  if (sessionMod) return sessionMod;
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const mod = await import("../src/steam.js");
      await mod.login();

      // steamcommunity по умолчанию использует request.defaults({forever: true}) —
      // keep-alive агент, который переиспользует TLS-сессию. Steam на такое
      // отвечает EPROTO "invalid session id". Подменяем на агент без кеша сессий.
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
      // Диагностика: Steam может блокировать смену «играю» из второй сессии,
      // пока в клиенте запущена игра. Событие покажет это в логе.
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

// --- Статус «Играет в …» ----------------------------------------------------
const STATUS_TEMPLATE = process.env.STATUS_TEMPLATE || "Слушаю {title} • {artist}";
let lastStatusText = null;
let lastStatusAt = 0;
let lastStatusFailAt = 0;

function formatStatus(track) {
  return STATUS_TEMPLATE
    .replaceAll("{title}", track.title || "")
    .replaceAll("{artist}", track.artist || "")
    .replaceAll("{album}", track.album || "")
    .trim();
}

async function applyStatus(track, enabled = true) {
  // Статус выключен в настройках: гасим, если раньше ставили, и выходим.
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
  if (!track || !track.title || track.playing === false) {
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
    // Переотправляем раз в минуту: локальный клиент Steam периодически шлёт
    // своё состояние и может затереть статус из второй сессии.
    if (text === lastStatusText && now - lastStatusAt < 60000) return;
    mod.setNowPlayingText(text);
    lastStatusText = text;
    lastStatusAt = now;
    console.log(`[status] ${text}`);
  } catch (e) {
    // Не спамим лог, если Steam/токен недоступны: пробуем раз в минуту.
    if (Date.now() - lastStatusFailAt > 60000) {
      lastStatusFailAt = Date.now();
      console.log(`[status] failed: ${e.message}`);
    }
  }
}

async function applyShowcaseEnv(a) {
  // config.js читает эти переменные при импорте; ставим до dynamic import.
  if (a.type) process.env.SHOWCASE_TYPE = String(a.type);
  if (a.stretch) process.env.SHOWCASE_STRETCH = String(a.stretch);
  if (a.slot !== undefined) process.env.SHOWCASE_SLOT = String(a.slot);
  if (a.dedup) process.env.SHOWCASE_DEDUP = String(a.dedup);
  // Прокси для загрузки файла на UGC-ingest (см. src/showcase.js) определяется
  // автоматически: первый живой локальный прокси. Нет прокси — идём напрямую,
  // showcase.js при обрыве TLS сам откатится на прямое соединение.
  process.env.SNP_PROXY = await detectProxy();
}

// Steam/TLS иногда падает на EPROTO "invalid session id" — повторяем операцию.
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

// steamcommunity не поддерживает параллельные запросы. Авто-заливка из опроса
// и кнопки UI могут совпасть — операции с артом выполняем строго по очереди.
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

  // Путь кеша мог появиться в конфиге после старта демона — применяем до
  // первого импорта card.js (он читает SNP_CACHE_DIR один раз).
  applyCacheConfig();

  const { getCard } = await import("../src/card.js");
  const showcase = await import("../src/showcase.js");

  const albumKey = dedup === "album" ? `album:${artist}|${album || title}` : `track:${artist}|${title}`;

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
  // Обновляем размер кеша сразу: авто-заливка идёт мимо очереди команд,
  // где writeSize вызывается в finally.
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

// --- Демон: единственный процесс, который трогает Steam и кеш ---------------
// Lua-бэкенд Millennium не может безопасно запускать процессы из RPC-потока
// (access violation), поэтому UI только пишет файл-команду, а исполняет её
// этот демон. Стартует он один раз из on_load.

const CMD_FILE = path.join(os.tmpdir(), "snp-cmd.json");
const PID_FILE = path.join(os.tmpdir(), "snp-daemon.pid");
const BEAT_FILE = path.join(os.tmpdir(), "snp-daemon.beat");
const QUIT_FILE = path.join(os.tmpdir(), "snp-daemon.quit");
const PLUGIN_BEAT_FILE = path.join(os.tmpdir(), "snp-plugin.beat");
const CONFIG_FILE = path.join(os.tmpdir(), "snp-config.json");
const NOWPLAYING_FILE = path.join(os.tmpdir(), "snp-nowplaying.json");
const LASTTRACK_FILE = path.join(os.tmpdir(), "snp-lasttrack.json");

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
    // Служебная команда: выставить/снять статус «Играет в …» из живого демона.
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
    // Диагностика: что Steam знает о нашем «играю» (это видят друзья).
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

async function startDaemon() {
  // Путь кеша берём из конфига плагина до первого импорта card.js.
  applyCacheConfig();

  // Библиотеки Steam иногда падают внутри себя (WebSocketCMTransport и др.)
  // — не даём исключению убить весь демон.
  process.on("uncaughtException", (e) => {
    console.log(`[daemon] uncaught: ${e.message}`);
  });
  process.on("unhandledRejection", (e) => {
    console.log(`[daemon] unhandled: ${String(e)}`);
  });

  // Один экземпляр на систему.
  try {
    const pid = parseInt(fs.readFileSync(PID_FILE, "utf8"), 10);
    if (pid && pid !== process.pid) {
      try {
        process.kill(pid, 0); // процесс жив -> второй демон не нужен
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

  // Сборка обновилась (пересборка плагина / обновление .star) — поднимаем себя
  // заново уже с новым кодом. Раньше демон просто выходил в расчёте на бэкенд,
  // но тот перезапускает его только из RPC (окно настроек) — если UI закрыт,
  // демон оставался мёртвым. Спавнимся своим же node.exe (он уже извлечён в app).
  const buildId = readBuildId();
  if (buildId) {
    setInterval(() => {
      const current = readBuildId();
      if (!current || current === buildId) return;
      console.log("[daemon] build changed, restarting");
      // Пауза: за это время бэкенд успевает запустить свою копию, она видит
      // живой PID и сразу выходит. Только потом снимаем PID и стартуем новую.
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

  // Опрос источников и авто-заливка: сеть живёт здесь, а не в Lua.
  // Защита от наложения: один опрос может ждать логин/заливку дольше 15 с.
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

  let lastId = readCommand()?.id || "";
  let busy = false;

  setInterval(async () => {
    if (busy) return;
    // Сначала доделываем висящую команду (например, cleanup при выгрузке),
    // и только потом выходим.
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
    // Steam закрыли (плагин перестал слать heartbeat) — чистим витрину,
    // если включено, снимаем статус и выходим. Порог 10 минут: heartbeat
    // обновляют только RPC, а Millennium подолгу «спит» UI при неактивном
    // окне Steam (подтверждено: beat старел на десятки минут при живом Steam).
    // Раньше через 90 с демон выходил, и плагин «умирал» до открытия настроек.
    const pluginBeat = readNum(PLUGIN_BEAT_FILE);
    if (pluginBeat && Date.now() - pluginBeat > 10 * 60 * 1000) {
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
  // Держим процесс живым, пока не прикажут выйти.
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
    // Демон живёт постоянно — выходить не нужно.
    if (res === "daemon" || process.argv.includes("daemon")) return;
    // Обновляем размер кеша перед выходом: Lua читает его без спавна процессов.
    writeSize();
    // steam-user держит сокет; для одноразового скрипта просто выходим.
    setTimeout(() => process.exit(0), 300);
  })
  .catch((e) => {
    const msg = String(e?.message || e);
    console.log(JSON.stringify({ ok: false, error: msg }));
    writeState({ action: process.argv[2] || "unknown", ok: false, error: msg });
    process.exit(1);
  });
