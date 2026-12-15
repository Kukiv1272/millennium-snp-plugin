

local logger = require("logger")
local millennium = require("millennium")
local paths = require("paths")

local function cfg(key, default)
    local v = millennium.config.get(key)
    if v == nil or v == "" then return default end
    return v
end

local function showcase_enabled()
    return millennium.config.get("showcase_enabled") == true
end

local function cache_dir()
    local ok, install = pcall(millennium.get_install_path)
    if not ok or not install or install == "" then return nil end
    local base = install:gsub("[/\\]+$", "")
    return base .. "\\cache\\snp"
end

local function push_config()
    paths.write_config({
        statsfm_username = cfg("statsfm_username", ""),
        listenbrainz_username = cfg("listenbrainz_username", ""),
        status_enabled = millennium.config.get("status_enabled") ~= false,
        language = paths.language(),
        tokens_path = paths.root_tokens_path(),
        cache_dir = cache_dir(),
        showcase = {
            enabled = showcase_enabled(),
            type = tonumber(cfg("showcase_type", 22)) or 22,
            stretch = cfg("showcase_stretch", "wide"),
            slot = tonumber(cfg("showcase_slot", 0)) or 0,
            dedup = cfg("showcase_dedup", "album"),
            clear_on_exit = millennium.config.get("showcase_clear_on_exit") == true,
        },
    })
end

function getNowPlaying()
    paths.heartbeat()
    push_config()
    if not paths.daemon_alive() then
        
        paths.start()
    end
    local login = paths.login_state()
    if login then
        return { ok = false, login = login, logged_in = false }
    end
    local np = paths.now_playing() or { ok = false, error = "waiting for daemon" }
    
    
    
    np.logged_in = paths.root_tokens_path() ~= nil
    return np
end

function tick()
    paths.heartbeat()
    push_config()
    local login = paths.login_state()
    if login then
        return { ok = false, login = login }
    end
    return paths.now_playing() or { ok = false }
end

function uploadNow()
    paths.heartbeat()
    push_config()
    local track = paths.now_playing()
    if not track or not track.ok or not track.title then
        return { ok = false, error = "no track" }
    end
    local ok, err = paths.upload(track, {
        type = cfg("showcase_type", 22),
        stretch = cfg("showcase_stretch", "wide"),
        slot = cfg("showcase_slot", 0),
        dedup = cfg("showcase_dedup", "album"),
        force = true,
    })
    return { ok = ok, error = err, queued = ok }
end

function cleanupShowcase()
    local ok, err = paths.cleanup()
    return { ok = ok, error = err, queued = ok }
end

function getShowcaseState()
    paths.heartbeat()
    push_config()
    local bytes, files = paths.cache_size()
    local st = paths.state() or {}
    return {
        ok = true,
        enabled = showcase_enabled(),
        cache_bytes = bytes,
        cache_files = files,
        daemon = paths.daemon_alive(),
        last = st,
    }
end

function clearCache()
    local ok, err = paths.clear_cache()
    return { ok = ok, error = err, queued = ok }
end

function snp_push_config()
    push_config()
end

function getLastTrack()
    return paths.now_playing() or { ok = false }
end

function setLanguage(lang)
    if type(lang) == "table" then
        lang = lang.lang or lang.language or lang[1] or ""
    end
    local code = paths.set_language(lang)
    push_config()
    logger:info("language set to " .. tostring(code))
    return { ok = true, lang = code }
end

function openLogin()
    local ok = paths.open_login_window()
    return { ok = ok }
end

logger:info("RPC functions registered")
