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


const BUILTIN_REFRESH_TOKEN = "";

function loadSavedToken() {
  try {
    introduceLegacyToken();
    const data = JSON.parse(fs.readFileSync(TOKENS_FILE, "utf8"));
    if (data.refreshToken) return data.refreshToken;
  } catch {}
  return BUILTIN_REFRESH_TOKEN || null;
}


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


function spawnLoginWindow() {
  const script = fileURLToPath(new URL("../scripts/login-window.js", import.meta.url));
  const batch = path.join(os.tmpdir(), "snp-login-window.cmd");
  const vbs = path.join(os.tmpdir(), "snp-login.vbs");
  const ps1 = path.join(os.tmpdir(), "snp-login.ps1");

  
  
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
  session.loginTimeout = 300000; 

  const resp = await session.startWithQR();
  const url = resp.qrChallengeUrl;
  if (!url) throw new Error(t("qr_no_challenge"));

  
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


export async function interactiveLogin() {
  const token = await chooseLoginMethod();
  saveToken(token);
  
  
  writeLoginState("ok");
  return token;
}


function isTokenRejected(e) {
  const eresult = Number(e?.eresult);
  if (eresult === 5 || eresult === 15) return true; 
  return /InvalidPassword|AccessDenied|InvalidLoginAuthCode/i.test(String(e?.message || e));
}

export async function login() {
  attachClientHandlers();

  const isDaemon = process.env.SNP_DAEMON === "1";

  
  const saved = loadSavedToken();
  let rejectedToken = null;
  if (saved) {
    try {
      console.log(`[steam] ${t("try_token")}`);
      await logOnWithRefreshToken(saved);
      
      
      writeLoginState("ok");
      return;
    } catch (e) {
      console.error(`[steam] ${t("token_failed", { message: e.message })}`);
      if (isTokenRejected(e)) {
        rejectedToken = saved;
      } else if (isDaemon) {
        
        
        throw e;
      }
    }
  }

  
  
  
  if (isDaemon) {
    
    
    
    let recent = false;
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), "snp-login.json"), "utf8"));
      recent = prev.state === "console" && Date.now() - (prev.ts || 0) < 5 * 60 * 1000;
    } catch {}
    writeLoginState("console", rejectedToken ? "токен не подошёл — войди заново" : "");
    if (!recent) spawnLoginWindow();
    console.log("[login] жду вход через открывшееся окно...");
    for (let i = 0; i < 300; i++) {
      
      await sleep(2000);
      const next = loadSavedToken();
      
      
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

// Steam серверно обрезает game_extra_info по БАЙТАМ (~64), не глядя на границы
// UTF-8-символов: кириллица по 2 байта, «•» — 3. Длинный статус режется
// посреди символа, и Steam показывает ромб вместо имени. Режем сами по границе
// символа с запасом, чтобы до серверной обрезки строка не доходила.
const STATUS_MAX_BYTES = 60;
const statusEncoder = new TextEncoder();
function clampStatusBytes(text) {
  if (statusEncoder.encode(text).length <= STATUS_MAX_BYTES) return text;
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const size = statusEncoder.encode(ch).length;
    if (bytes + size > STATUS_MAX_BYTES) break;
    out += ch;
    bytes += size;
  }
  return out.trimEnd();
}

export function setNowPlayingText(text) {
  try {
    const finalText = clampStatusBytes(String(text || ""));
    console.log(`[steam] ${t("setting_status", { text: finalText })}`);
    client.gamesPlayed(finalText);
  } catch (e) {
    console.error(`[steam] ${t("gamesplayed_failed", { message: e.message })}`);
  }
}

export function clearNowPlaying() {
  try {
    console.log(`[steam] ${t("status_cleared")}`);
    client.gamesPlayed([]); 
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
