import { myProfileUrl } from "./steam.js";
import { t } from "./i18n.js";
import { config } from "./config.js";




function req(community, method, options) {
  return new Promise((resolve, reject) => {
    const fn = method === "POST" ? community.httpRequestPost : community.httpRequestGet;
    fn.call(community, options, (err, res, body) => {
      if (err) reject(err);
      else resolve({ res, body });
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


async function reqRetry(community, method, options, attempts = 5) {
  for (let i = 0; ; i++) {
    try {
      return await req(community, method, options);
    } catch (e) {
      if (i < attempts - 1 && /HTTP error 429|HTTP error 5\d\d/.test(e.message)) {
        const wait = Math.min(60000, 5000 * 2 ** i);
        console.log(`[showcase] ${t("showcase_rate_limited", { wait: wait / 1000 })}`);
        await sleep(wait);
        continue;
      }
      throw e;
    }
  }
}

export { req, reqRetry };

export async function uploadShowcaseArtwork(community, buffer) {
  
  const { body } = await req(community, "GET", {
    uri: "https://steamcommunity.com/sharedfiles/edititem/767/3/",
  });
  if (!body || !body.includes('id="SubmitItemForm"')) {
    throw new Error(t("showcase_no_upload_form"));
  }

  const { load } = await import("cheerio");
  const $ = load(body);
  const action = $("#SubmitItemForm").attr("action");
  if (!action) throw new Error(t("showcase_no_upload_form"));

  const data = {};
  $("#SubmitItemForm input").each((_, el) => {
    const $el = $(el);
    const name = $el.attr("name");
    if (!name) return;
    const type = ($el.attr("type") || "").toLowerCase();
    if (type === "hidden" || type === "") data[name] = $el.attr("value") ?? "";
  });
  const prefixMatch = body.match(/cloudfilenameprefix\.value\s*=\s*'([^']+)';/);
  if (prefixMatch) data.cloudfilenameprefix = prefixMatch[1];

  if (config.showcase.stretch === "wide") {
    
    
    data.image_width = "999999";
    data.image_height = "1";
  } else if (config.showcase.stretch === "vertical") {
    
    
    data.image_width = String(config.showcase.width);
    data.image_height = String(config.showcase.height);
  } else {
    data.image_width = String(config.showcase.width);
    data.image_height = String(config.showcase.height);
  }
  
  
  
  
  data.title = ART_SIGNATURE;
  data.description = ART_SIGNATURE + albumTag(uploadShowcaseArtwork._albumKey || "nocover");
  data.visibility = "0"; 
  data.agree_terms = "on";

  const postOpts = {
    uri: action,
    formData: {
      ...data,
      file: {
        value: buffer,
        options: { filename: "now-playing.png", contentType: "image/png" },
      },
    },
    followRedirect: false,
  };
  
  
  
  
  
  const uploadProxy = process.env.SNP_PROXY || "";
  const isCommunity = /steamcommunity\.com/i.test(action);
  if (uploadProxy && !isCommunity) {
    postOpts.proxy = uploadProxy;
  }
  const postOnce = () => req(community, "POST", postOpts);
  let res;
  try {
    ({ res } = await postOnce());
  } catch (e) {
    
    const proxyDead = postOpts.proxy && /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ETIMEDOUT|socket hang up/i.test(String(e?.message));
    if (!proxyDead) throw e;
    delete postOpts.proxy;
    ({ res } = await postOnce());
  }

  const loc = res.headers?.location || "";
  const idMatch = loc.match(/id=(\d+)/) || (res.body ? String(res.body).match(/filedetails\/\?id=(\d+)/) : null);
  if (idMatch) return idMatch[1];
  throw new Error(`Upload response without file id (HTTP ${res.statusCode})`);
}


export async function updateShowcase(community, publishedFileId, showcaseType = 22, slot = 0) {
  const url = `${myProfileUrl()}/ajaxsetshowcaseconfig`;
  const form = new URLSearchParams();
  form.set("customization_type", String(showcaseType));
  form.set("purchaseid", "0");
  form.set("slot", String(slot));
  form.set("sessionid", community.getSessionID());
  form.set("publishedfileid", String(publishedFileId));

  const { res, body } = await reqRetry(community, "POST", {
    uri: url,
    form: form.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`);

  try {
    const json = JSON.parse(body);
    if (json.success !== undefined && json.success !== 1) {
      throw new Error(`eresult ${json.success}`);
    }
  } catch (e) {
    if (/^eresult/.test(e.message)) throw e;
    
  }
  return true;
}


export async function setShowcaseSlot(community, slotIndex, showcaseType) {
  const url = `${myProfileUrl()}/edit/showcases`;
  await sleep(2000);
  const { body } = await reqRetry(community, "GET", { uri: url });

  const { load } = await import("cheerio");
  const $ = load(body);

  
  const pairs = [];
  $("input, select, textarea").each((_, el) => {
    const $el = $(el);
    const name = $el.attr("name");
    if (!name) return;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "select") {
      pairs.push([name, $el.val() ?? ""]);
    } else if (tag === "textarea") {
      pairs.push([name, $el.val() ?? ""]);
    } else {
      const type = ($el.attr("type") || "").toLowerCase();
      if (type === "checkbox" || type === "radio") {
        if ($el.attr("checked") !== undefined) pairs.push([name, $el.attr("value") || "on"]);
      } else {
        pairs.push([name, $el.attr("value") ?? ""]);
      }
    }
  });

  let seen = -1;
  let replaced = false;
  for (const p of pairs) {
    if (p[0] === "profile_showcase[]") {
      seen++;
      if (seen === slotIndex) {
        p[1] = String(showcaseType);
        replaced = true;
        break;
      }
    }
  }
  if (!replaced) throw new Error(t("showcase_no_slot"));

  const form = new URLSearchParams();
  form.set("sessionid", community.getSessionID());
  for (const [k, v] of pairs) form.append(k, v);

  const { res } = await reqRetry(community, "POST", {
    uri: url,
    form: form.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`);
  return true;
}


export const ART_SIGNATURE = "\u200B\u200C".repeat(10);
export const LEGACY_TITLE = "now-playing";
import crypto from "node:crypto";


function albumTag(albumKey) {
  const hash = crypto.createHash("sha1").update(albumKey).digest();
  let bits = "";
  for (const byte of hash.subarray(0, 8)) {
    bits += byte.toString(2).padStart(8, "0");
  }
  return bits.replace(/0/g, "\u200B").replace(/1/g, "\u200C");
}
function albumFromTag(text) {
  const m = text.match(new RegExp(ART_SIGNATURE + "([\\u200B\\u200C]+)"));
  if (!m) return null;
  const bits = m[1].replace(/\u200B/g, "0").replace(/\u200C/g, "1");
  if (bits.length < 8 || bits.length % 8 !== 0) return null;
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return "hash:" + Buffer.from(bytes).toString("hex");
}
export function buildArtTitle(albumKey) {
  return ART_SIGNATURE + albumTag(albumKey);
}
function albumHash(albumKey) {
  return "hash:" + crypto.createHash("sha1").update(albumKey).digest().subarray(0, 8).toString("hex");
}


export async function findArtworkByAlbum(community, albumKey) {
  try {
    const { body } = await reqRetry(community, "GET", { uri: `${myProfileUrl()}/images` });
    const items = parseGalleryItems(body);
    const want = albumHash(albumKey);
    for (const [id, text] of items) {
      const ours = text.includes(ART_SIGNATURE) || text.trim() === LEGACY_TITLE;
      if (!ours) continue;
      const got = albumFromTag(text);
      if (got && got === want) return id;
    }
    return null;
  } catch {
    return null;
  }
}

export function albumFromTagSafe(text) {
  const got = albumFromTag(text);
  return got ? "hash-ok" : null;
}


export function parseGalleryItems(body) {
  const items = new Map();
  
  const starts = [...body.matchAll(/data-publishedfileid="(\d+)"/g)];
  for (let i = 0; i < starts.length; i++) {
    const id = starts[i][1];
    const blockEnd = i + 1 < starts.length ? starts[i + 1].index : body.length;
    const block = body.slice(starts[i].index, blockEnd);
    const title = block.match(/<q class="ellipsis">([\s\S]*?)<\/q>/)?.[1] ?? "";
    
    const desc = block.match(/class="imgWallHoverDescription[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
    items.set(id, title + "\n" + desc);
  }
  return items;
}


async function postImagesActionDelete(community, actionUrl, id) {
  const form = new URLSearchParams();
  form.set("action", "delete");
  form.set("sessionid", community.getSessionID());
  form.set(`screenshots[${id}]`, "on");
  const { res } = await reqRetry(community, "POST", {
    uri: actionUrl,
    form: form.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  return res.statusCode === 200 || res.statusCode === 302;
}


export async function deleteArtwork(community, publishedFileId) {
  try {
    const { body } = await reqRetry(community, "GET", { uri: `${myProfileUrl()}/images` });
    const actionMatch = body.match(/action="(https:\/\/steamcommunity\.com[^"]*imagesaction)"/);
    const actionUrl = actionMatch ? actionMatch[1] : `${myProfileUrl()}/imagesaction`;

    const form = new URLSearchParams();
    form.set("action", "delete");
    form.set("sessionid", community.getSessionID());
    form.set(`screenshots[${publishedFileId}]`, "on");

    const { res } = await reqRetry(community, "POST", {
      uri: actionUrl,
      form: form.toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    
    if (res.statusCode !== 200 && res.statusCode !== 302) throw new Error(`HTTP ${res.statusCode}`);
    return true;
  } catch (e) {
    console.error(`[showcase] ${t("showcase_cleanup_failed", { message: e.message })}`);
    return false;
  }
}


export async function cleanupOldArtworks(community, keepId) {
  try {
    await sleep(1000);
    const { body } = await reqRetry(community, "GET", { uri: `${myProfileUrl()}/images` });

    const items = parseGalleryItems(body);
    const actionMatch = body.match(/action="(https:\/\/steamcommunity\.com[^"]*imagesaction)"/);
    const actionUrl = actionMatch ? actionMatch[1] : `${myProfileUrl()}/imagesaction`;

    let deleted = 0;
    for (const [id, title] of items) {
      if (id === String(keepId)) continue;
      const ours = title.includes(ART_SIGNATURE) || title.trim() === LEGACY_TITLE;
      if (!ours) continue; 
      try {
        if (await postImagesActionDelete(community, actionUrl, id)) deleted++;
        await sleep(300);
      } catch {}
    }
    return deleted;
  } catch (e) {
    console.error(`[showcase] ${t("showcase_cleanup_failed", { message: e.message })}`);
    return 0;
  }
}
