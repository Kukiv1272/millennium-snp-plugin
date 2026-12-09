import SteamUser from "steam-user";
import SteamTotp from "steam-totp";
import SteamCommunity from "steamcommunity";
import { EAuthTokenPlatformType, LoginSession } from "steam-session";
import { config } from "./config.js";
import { t } from "./i18n.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const client = new SteamUser();
const community = new SteamCommunity();
export { client, community, BUILTIN_REFRESH_TOKEN };

// Токен храним в постоянной папке данных Millennium: <millennium>\data\<id>\
// tokens.json. При обновлении .star распакованная папка плагина пересоздаётся,
// и токен из неё пропал бы. При запуске из репозитория (dev) — рядом со src.
const __srcDir = path.dirname(fileURLToPath(import.meta.url));
const __pluginDir = path.dirname(__srcDir);
const LEGACY_TOKENS_FILE = path.join(__pluginDir, "tokens.json");

function resolveTokensFile() {
  if (process.env.SNP_TOKENS_FILE) return path.resolve(process.env.SNP_TOKENS_FILE);
  const pluginsDir = path.dirname(__pluginDir);
  if (path.basename(pluginsDir).toLowerCase() === "plugins") {
    return path.join(path.dirname(pluginsDir), "data", path.basename(__pluginDir), "tokens.json");
  }
  return LEGACY_TOKENS_FILE;
}

const TOKENS_FILE = resolveTokensFile();

let webSessionReady = null;
let handlersAttached = false;

// Встроенный refresh-токен: плагин работает без tokens.json «из коробки».
// ВНИМАНИЕ: это доступ к аккаунту — публиковать в открытом репозитории нельзя.
const BUILTIN_REFRESH_TOKEN = "";

function loadSavedToken() {
  try {
    introduceLegacyToken();
    const data = JSON.parse(fs.readFileSync(TOKENS_FILE, "utf8"));
    if (data.refreshToken) return data.refreshToken;
  } catch {}
  return BUILTIN_REFRESH_TOKEN || null;
}

// Старый токен лежал рядом со скриптом — переносим в постоянную папку, чтобы
// после установки из .star не логиниться заново.
function introduceLegacyToken() {
  if (TOKENS_FILE === LEGACY_TOKENS_FILE) return;
  if (fs.existsSync(TOKENS_FILE) || !fs.existsSync(LEGACY_TOKENS_FILE)) return;
  try {
    fs.mkdirSync(path.dirname(TOKENS_FILE), { recursive: true });
    fs.copyFileSync(LEGACY_TOKENS_FILE, TOKENS_FILE);
    console.log("[steam] токен перенесён в папку данных плагина");
  } catch {}
}

function saveToken(token) {
  try {
    fs.mkdirSync(path.dirname(TOKENS_FILE), { recursive: true });
  } catch {}
  fs.writeFileSync(
    TOKENS_FILE,
    JSON.stringify({ refreshToken: token, savedAt: new Date().toISOString() }, null, 2)
  );
  console.log(`[steam] ${t("token_saved")}`);
}

async function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function promptHidden(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const out = rl.output;
  out.mute?.();
  let answer;
  try {
    answer = (await rl.question(question)).trim();
  } finally {
    out.unmute?.();
    rl.close();
  }
  console.log();
  return answer;
}

function attachClientHandlers() {
  if (handlersAttached) return;
  handlersAttached = true;
  client.on("loggedOn", () => {
    console.log(`[steam] ${t("logged_on", { steamid: client.steamID?.getSteamID64?.() || "..." })}`);
    client.setPersona(SteamUser.EPersonaState.Online);
  });

  client.on("webSession", (sessionId, cookies) => {
    community.setCookies(cookies);
    console.log(`[steam] ${t("web_session")}`);
    webSessionReady?.resolve?.();
  });

  client.on("error", (e) => {
    console.error(`[steam] ${t("steam_error", { message: e.message })}`);
    webSessionReady?.reject?.(e);
  });

  client.on("disconnected", (eresult, msg) => {
    console.warn(`[steam] ${t("disconnected", { eresult, msg: msg || "" })}`);
  });
}

function logOnWithRefreshToken(token) {
  return new Promise((resolve, reject) => {
    let settled = false;
    webSessionReady = {
      resolve: () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      },
      reject: (e) => {
        if (!settled) {
          settled = true;
          reject(e);
        }
      },
    };
    client.logOn({ refreshToken: token });
  });
}

function openFile(path) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", path], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [path], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [path], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {}
}

// --- Статус входа для UI (snp-login.json) ---
function writeLoginState(state, detail) {
  try {
    fs.writeFileSync(
      path.join(os.tmpdir(), "snp-login.json"),
      JSON.stringify({ state, detail: detail || "", ts: Date.now() })
    );
  } catch {}
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Видимое окно консоли с полным старым входом (меню: QR / логин-пароль).
// Запускаем той же цепочкой, что и демона (WMI + VBS со стилем окна 1 =
// видимое): обычный spawn из демона окно не открывает.
function spawnLoginWindow() {
  const script = fileURLToPath(new URL("../scripts/login-window.js", import.meta.url));
  const batch = path.join(os.tmpdir(), "snp-login-window.cmd");
  const vbs = path.join(os.tmpdir(), "snp-login.vbs");
  const ps1 = path.join(os.tmpdir(), "snp-login.ps1");

  // chcp 65001 до строки с кириллическим путём — cmd прочитает её как UTF-8.
  // node берём свой (из app\runtime): на машине пользователя системного Node нет.
  const body = [
    "@echo off",
    "chcp 65001 >nul",
    "title SNP - Vhod v Steam",
    `"${process.execPath}" "${script}"`,
    "pause",
  ].join("\r\n");
  try {
    fs.writeFileSync(batch, body, "utf8");
    fs.writeFileSync(vbs, [
      'Set sh = CreateObject("WScript.Shell")',
      `sh.Run "cmd /c ""${batch}""", 1, False`,
    ].join("\r\n"));
    fs.writeFileSync(ps1, [
      "$q = [char]34",
      "$vbs = $env:TEMP + '\\snp-login.vbs'",
      "$cmd = 'wscript //nologo ' + $q + $vbs + $q",
      "Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd } | Out-Null",
    ].join("\r\n"));
  } catch (e) {
    console.log(`[login] не удалось подготовить окно входа: ${e.message}`);
    return;
  }
  try {
    const child = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1], {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", (e) => console.log(`[login] spawn error: ${e.message}`));
    child.unref();
  } catch (e) {
    console.log(`[login] spawn threw: ${e.message}`);
  }
}

// --- Меню входа ---

async function chooseLoginMethod() {
  console.log(`\n${t("menu_title")}`);
  console.log(t("menu_qr"));
  console.log(t("menu_password"));
  console.log(`${t("menu_exit")}\n`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let choice;
  try {
    choice = (await rl.question(t("menu_prompt"))).trim();
  } finally {
    rl.close();
  }

  switch (choice) {
    case "1":
      return qrLogin();
    case "2":
      return passwordLogin();
    default:
      console.log(t("menu_exit_chosen"));
      process.exit(0);
  }
}

async function qrLogin() {
  const { EAuthTokenPlatformType, LoginSession } = await import("steam-session");
  const QRCode = (await import("qrcode")).default;
  const session = new LoginSession(EAuthTokenPlatformType.SteamClient);
  session.loginTimeout = 300000; // 5 минут на скан

  const resp = await session.startWithQR();
  const url = resp.qrChallengeUrl;
  if (!url) throw new Error(t("qr_no_challenge"));

  // ASCII QR прямо в консоли
  const ascii = await QRCode.toString(url, { type: "terminal", small: true });
  console.log(`\n${ascii}`);
  console.log(`[login] ${t("qr_prompt")}`);
  try {
    await QRCode.toFile("steam-qr.png", url);
    console.log(`[login] ${t("qr_fallback")}`);
  } catch {}

  await new Promise((resolve, reject) => {
    session.on("remoteInteraction", () => {
      console.log(`[login] ${t("qr_scanned")}`);
    });
    session.on("authenticated", resolve);
    session.on("timeout", () => reject(new Error(t("qr_timeout"))));
    session.on("error", reject);
  });

  const token = session.refreshToken;
  console.log(`[login] ${t("qr_ok")}`);
  return token;
}

// QR-вход для демона (без консоли и без картинок): URL челленджа пишем в
// snp-login.json, UI рисует QR сам. Steam периодически меняет челлендж —
// новый URL приходит в ответе опроса, перехватываем и обновляем состояние.
// Сессия умерла по таймауту — создаём новую со свежим QR.
async function passwordLogin() {
  let username = config.steam.username;
  let password = config.steam.password;

  if (!username) {
    username = await prompt(t("username_prompt"));
  }
  if (!password) {
    password = await promptHidden(t("password_prompt"));
  }

  const sharedSecret = config.steam.sharedSecret;

  const { EAuthTokenPlatformType, LoginSession } = await import("steam-session");
  const session = new LoginSession(EAuthTokenPlatformType.SteamClient);

  session.on("steamGuard", async (domain, callback, lastCodeWrong) => {
    if (lastCodeWrong) console.log(`[login] ${t("code_wrong")}`);
    let code;
    if (sharedSecret) {
      code = SteamTotp.generateAuthCode(sharedSecret);
      console.log(`[login] ${t("code_generated")}`);
    } else {
      code = await prompt(t("code_prompt", { domain: domain || "email" }));
    }
    callback(code);
  });

  await session.startWithCredentials({ accountName: username, password });
  const token = session.refreshToken;
  console.log(`[login] ${t("password_ok")}`);
  return token;
}

// Окно входа (кнопка в настройках): только интерактивное меню и сохранение
// токена. С демоном намеренно не логинимся — иначе вторая сессия может
// выбить его из аккаунта; демон подхватит токен при следующем входе/старте.
export async function interactiveLogin() {
  const token = await chooseLoginMethod();
  saveToken(token);
  // Снимаем возможный старый state=error/console: иначе панель продолжает
  // просить вход, хотя токен уже сохранён (окно и демон — разные процессы).
  writeLoginState("ok");
  return token;
}

// Steam отверг сам токен (не сеть): только тогда есть смысл просить новый вход.
function isTokenRejected(e) {
  const eresult = Number(e?.eresult);
  if (eresult === 5 || eresult === 15) return true; // InvalidPassword / AccessDenied
  return /InvalidPassword|AccessDenied|InvalidLoginAuthCode/i.test(String(e?.message || e));
}

export async function login() {
  attachClientHandlers();

  const isDaemon = process.env.SNP_DAEMON === "1";

  // 1. Пробуем сохранённый токен
  const saved = loadSavedToken();
  let rejectedToken = null;
  if (saved) {
    try {
      console.log(`[steam] ${t("try_token")}`);
      await logOnWithRefreshToken(saved);
      // Успешный вход по токену должен сбросить старый state=error от прошлой
      // неудачи, иначе UI показывает «зайдите в аккаунт» при рабочей сессии.
      writeLoginState("ok");
      return;
    } catch (e) {
      console.error(`[steam] ${t("token_failed", { message: e.message })}`);
      if (isTokenRejected(e)) {
        rejectedToken = saved;
      } else if (isDaemon) {
        // Сеть/Steam временно недоступны — токен не виноват. Не зовём на вход
        // и не открываем окно: следующий опрос попробует снова.
        throw e;
      }
    }
  }

  // Демон запускается без консоли — вход идёт в отдельном видимом окне со
  // всей старой логикой (меню: QR в консоли / логин-пароль с Steam Guard).
  // Ждём, пока в окне выполнят вход: он пишет tokens.json, мы его подхватываем.
  if (isDaemon) {
    // Бэкенд при старте Steam без токена уже открывает окно сам (из on_load).
    // Если состояние «console» свежее — не плодим второе (из демона оно всё
    // равно получается невидимым, WMI-цепочка без интерактивного рабочего стола).
    let recent = false;
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), "snp-login.json"), "utf8"));
      recent = prev.state === "console" && Date.now() - (prev.ts || 0) < 5 * 60 * 1000;
    } catch {}
    writeLoginState("console", rejectedToken ? "токен не подошёл — войди заново" : "");
    if (!recent) spawnLoginWindow();
    console.log("[login] жду вход через открывшееся окно...");
    for (let i = 0; i < 300; i++) {
      // 300 × 2 с = 10 минут на вход
      await sleep(2000);
      const next = loadSavedToken();
      // Раньше здесь повторно брался тот же отклонённый токен: вход «пробовался»
      // каждые 2 секунды и падал, не дожидаясь окна. Ждём именно новый токен.
      if (next && next !== rejectedToken) {
        writeLoginState("ok");
        console.log("[login] токен получен из окна входа");
        return await logOnWithRefreshToken(next);
      }
    }
    writeLoginState("error", "вход не выполнен за 10 минут");
    throw new Error("Вход не выполнен за 10 минут");
  }

  const token = await chooseLoginMethod();
  saveToken(token);
  writeLoginState("ok");
  await logOnWithRefreshToken(token);
}

export function setNowPlayingText(text) {
  try {
    console.log(`[steam] ${t("setting_status", { text })}`);
    client.gamesPlayed(text);
  } catch (e) {
    console.error(`[steam] ${t("gamesplayed_failed", { message: e.message })}`);
  }
}

export function clearNowPlaying() {
  try {
    console.log(`[steam] ${t("status_cleared")}`);
    client.gamesPlayed([]); // пустой массив = сброс статуса "Играет в ..."
  } catch (e) {
    console.error(`[steam] ${t("gamesplayed_failed", { message: e.message })}`);
  }
}

export function myProfileUrl() {
  try {
    return `https://steamcommunity.com/profiles/${community.steamID.getSteamID64()}`;
  } catch {
    return "https://steamcommunity.com/my";
  }
}
