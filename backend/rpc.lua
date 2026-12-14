-- Функции, которые фронтенд вызывает как backend.<name>(...).
--
-- ВАЖНО: никакой сети и процессов. Любой сетевой вызов (http) или запуск
-- процесса из RPC-потока роняет LuaJIT бэкенда Millennium. Вся работа —
-- в нод-демоне; здесь только чтение/запись файлов.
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

-- Кеш карточек: <millennium>\cache\snp. Путь вычисляет Millennium, поэтому
-- он не зависит от того, куда установлены Steam и сам Millennium.
local function cache_dir()
    local ok, install = pcall(millennium.get_install_path)
    if not ok or not install or install == "" then return nil end
    local base = install:gsub("[/\\]+$", "")
    return base .. "\\cache\\snp"
end

-- Передаём демону актуальные настройки (ник, прокси, витрина).
local function push_config()
    paths.write_config({
        statsfm_username = cfg("statsfm_username", ""),
        listenbrainz_username = cfg("listenbrainz_username", ""),
        status_enabled = millennium.config.get("status_enabled") ~= false,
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

---@ffi
---@return table
function getNowPlaying()
    paths.heartbeat()
    push_config()
    if not paths.daemon_alive() then
        -- Демон умер/обновился — поднимаем заново (start сам не даст задвоиться).
        paths.start()
    end
    local login = paths.login_state()
    if login then
        return { ok = false, login = login, logged_in = false }
    end
    local np = paths.now_playing() or { ok = false, error = "waiting for daemon" }
    -- Токен сохранён — вход выполнен, пункт «Вход в Steam» в настройках можно
    -- скрыть. Если токен окажется мёртвым, демон выставит login/console, и
    -- поле появится снова (logged_in=false).
    np.logged_in = paths.root_tokens_path() ~= nil
    return np
end

-- Тик: только перечитать состояние (сеть и заливка — в демоне).
---@ffi
---@return table
function tick()
    paths.heartbeat()
    push_config()
    local login = paths.login_state()
    if login then
        return { ok = false, login = login }
    end
    return paths.now_playing() or { ok = false }
end

-- Залить текущий трек сейчас (кнопка в UI).
---@ffi
---@return table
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

---@ffi
---@return table
function cleanupShowcase()
    local ok, err = paths.cleanup()
    return { ok = ok, error = err, queued = ok }
end

---@ffi
---@return table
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

---@ffi
---@return table
function clearCache()
    local ok, err = paths.clear_cache()
    return { ok = ok, error = err, queued = ok }
end

-- Для on_load: записать конфиг демону сразу, не дожидаясь первого RPC из UI.
function snp_push_config()
    push_config()
end

---@ffi
---@return table
function getLastTrack()
    return paths.now_playing() or { ok = false }
end

-- Кнопка «Открыть окно входа»: запускаем видимое окно из процесса Steam
-- (интерактивный рабочий стол). Демон при этом не трогаем — сессия остаётся.
---@ffi
---@return table
function openLogin()
    local ok = paths.open_login_window()
    return { ok = ok }
end

logger:info("RPC functions registered")
