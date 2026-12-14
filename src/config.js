import fs from "node:fs";
import { t } from "./i18n.js";

const ENV_URL = new URL("../.env", import.meta.url);



const fileOwnedKeys = new Set();

function applyEnvFile() {
  let text = "";
  try {
    text = fs.readFileSync(ENV_URL, "utf8");
  } catch {
    return [];
  }
  const changed = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, key, value] = m;
    if (fileOwnedKeys.has(key)) {
      if (process.env[key] !== value) {
        process.env[key] = value;
        changed.push(key);
      }
    } else if (process.env[key] === undefined) {
      process.env[key] = value;
      fileOwnedKeys.add(key);
      changed.push(key);
    }
  }
  return changed;
}


export function writeEnvKey(key, value) {
  let text = "";
  try {
    text = fs.readFileSync(ENV_URL, "utf8");
  } catch {}
  const line = `${key}=${value}`;
  const re = new RegExp(`^\\s*${key}\\s*=.*$`, "m");
  if (re.test(text)) {
    text = text.replace(re, line);
  } else {
    text = text ? text.replace(/\r?\n$/, "") + "\n" + line + "\n" : line + "\n";
  }
  fs.writeFileSync(ENV_URL, text);
  process.env[key] = value; 
  fileOwnedKeys.add(key);
}


export function envKeyExists(key) {
  let text = "";
  try {
    text = fs.readFileSync(ENV_URL, "utf8");
  } catch {
    return false;
  }
  return new RegExp(`^\\s*${key}\\s*=`, "m").test(text);
}

function buildConfig() {
  return {
    steam: {
      username: process.env.STEAM_USERNAME || "",
      password: process.env.STEAM_PASSWORD || "",
      sharedSecret: process.env.STEAM_SHARED_SECRET || "",
    },
    status: {
      
      
      get template() {
        return process.env.STATUS_TEMPLATE || t("status_template");
      },
    },
    
    
    defaultCover: process.env.DEFAULT_COVER || "",
    statsfm: {
      username: process.env.STATSFM_USERNAME || "",
    },
    pollMs: parseInt(process.env.POLL_INTERVAL_MS || "5000", 10),
    showcase: {
      enabled: process.env.SHOWCASE_ENABLED === "true",
      minIntervalMs: parseInt(process.env.SHOWCASE_MIN_INTERVAL_MS || "60000", 10),
      type: parseInt(process.env.SHOWCASE_TYPE || "13", 10), 
      slot: parseInt(process.env.SHOWCASE_SLOT || "0", 10), 
      
      
      clearOnExit: process.env.SHOWCASE_CLEAR_ON_EXIT !== "false",
      
      
      
      dedup: process.env.SHOWCASE_DEDUP === "album" ? "album" : "track",
      
      
      
      
      
      
      get stretch() {
        const s = (process.env.SHOWCASE_STRETCH || "").trim().toLowerCase();
        if (s === "wide" || s === "vertical" || s === "none") return s;
        return process.env.SHOWCASE_WIDE === "true" ? "wide" : "none"; 
      },
      get wide() {
        return this.stretch === "wide";
      },
      
      
      
      get width() {
        return parseInt(process.env.CARD_WIDTH || (this.stretch === "wide" ? "2400" : "630"), 10);
      },
      get height() {
        return parseInt(process.env.CARD_HEIGHT || (this.stretch === "vertical" ? "1200" : "800"), 10);
      },
    },
  };
}

applyEnvFile();
export const config = buildConfig();

export function reloadConfig() {
  const changedKeys = applyEnvFile();
  if (changedKeys.length > 0) {
    const next = buildConfig();
    const changed = [];
    for (const group of Object.keys(next)) {
      for (const [k, v] of Object.entries(next[group])) {
        const desc = Object.getOwnPropertyDescriptor(config[group], k);
        if (desc && desc.get) continue; 
        if (JSON.stringify(config[group][k]) !== JSON.stringify(v)) {
          config[group][k] = v;
          changed.push(`${group}.${k}`);
        }
      }
    }
    if (changed.length > 0) {
      console.log(`[config] ${t("config_changed", { keys: changed.join(", ") })}`);
      if (changed.some((c) => c.startsWith("steam."))) {
        console.log(`[config] ${t("config_steam_restart")}`);
      }
    }
  }
}

let lastMtime = 0;
try {
  lastMtime = fs.statSync(ENV_URL).mtimeMs;
} catch {}
try {
  const watcher = fs.watchFile(ENV_URL, { interval: 1000 }, (curr) => {
    if (curr.mtimeMs === lastMtime) return;
    lastMtime = curr.mtimeMs;
    reloadConfig();
  });
  watcher.unref?.(); 
} catch {}
