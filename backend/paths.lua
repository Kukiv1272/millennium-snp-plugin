-- Мост к нод-демону (scripts\plugin-showcase.js daemon).
--
-- Почему так: LuaJIT-бэкенд Millennium падает при сетевых вызовах и запуске
-- процессов из RPC-потока (мы это наблюдали: heartbeat обрывался ровно после
-- первого tick с http). Поэтому ЛЮБАЯ работа — сеть, Steam, кеш — живёт в
-- нод-демоне, а RPC только пишет конфиг и читает готовые JSON-файлы.
local cjson = require("json")
local logger = require("logger")
local millennium = require("millennium")

local M = {}

local TEMP = os.getenv("TEMP") or "."
local LAUNCHER = TEMP .. "\\snp_node.cmd"
local DAEMON_CMD = TEMP .. "\\snp_daemon.cmd"
local DAEMON_VBS = TEMP .. "\\snp_daemon.vbs"
local DAEMON_PS1 = TEMP .. "\\snp_daemon.ps1"
local CMD_FILE = TEMP .. "\\snp-cmd.json"
local CMD_TMP = TEMP .. "\\snp-cmd.tmp"
local CONFIG_FILE = TEMP .. "\\snp-config.json"
local NOWPLAYING_FILE = TEMP .. "\\snp-nowplaying.json"
local QUIT_FILE = TEMP .. "\\snp-daemon.quit"
local BEAT_FILE = TEMP .. "\\snp-daemon.beat"
local SIZE_FILE = TEMP .. "\\snp-size.json"
local STATE_FILE = TEMP .. "\\snp-state.json"
local PLUGIN_BEAT = TEMP .. "\\snp-plugin.beat"

local seq = 0
-- os.clock растёт в пределах процесса Steam, поэтому после перезагрузки
-- бэкенда в ту же секунду SESSION всё равно другой (иначе id новой команды
-- совпадал с уже обработанной, и демон её молча игнорировал).
local SESSION = tostring(os.clock()):gsub("[^%d]", "") .. (tostring({}):match("0x(%x+)") or "")
math.randomseed(os.time() + (tonumber(SESSION:sub(-6)) or 0))

local function q(s)
    return '"' .. tostring(s) .. '"'
end

local function exists(path)
    local f = io.open(path, "r")
    if f then
        f:close()
        return true
    end
    return false
end

local function read_all(path)
    local f = io.open(path, "r")
    if not f then return nil end
    local body = f:read("*a")
    f:close()
    return body
end

local function write_all(path, body)
    local f = io.open(path, "wb")
    if not f then return false end
    f:write(body)
    f:close()
    return true
end

local function decode(body)
    if not body or body == "" then return nil end
    local ok, data = pcall(cjson.decode, body)
    if not ok or type(data) ~= "table" then return nil end
    return data
end

-- Millennium 3.6+ передаёт имя плагина и путь бэкенда как ГЛОБАЛЬНЫЕ
-- переменные Lua (MILLENNIUM_PLUGIN_SECRET_NAME / ..._BACKEND_ABSOLUTE),
-- а не через окружение. os.getenv их не видит — раньше из-за этого ломались
-- и токен, и лаунчер после установки из .star.
local function plugin_name()
    return MILLENNIUM_PLUGIN_SECRET_NAME or ""
end

local function backend_dir()
    return MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE
        or os.getenv("MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE")
        or ""
end

local function install_path()
    local ok, p = pcall(millennium.get_install_path)
    if ok and p and p ~= "" then return (p:gsub("[/\\]+$", "")) end
    return nil
end

local function plugin_id()
    local name = plugin_name()
    if name ~= "" then return name end
    local backend = backend_dir()
    if backend == "" then return nil end
    local p = backend:gsub("[/\\]+$", "")
    if p:lower():match("%.lua$") then
        p = p:match("^(.-)[/\\][^/\\]+$") or p
    end
    return p:match("([^/\\]+)[/\\]backend$")
end

-- Постоянная папка данных: <millennium>\data\<id>. Переживает обновление .star.
-- В ней tokens.json и извлечённая из .star нод-часть (app\).
local function data_dir()
    local id = plugin_id()
    local install = install_path()
    if not id or not install then return nil end
    return install .. "\\data\\" .. id
end

local function app_dir()
    local base = data_dir()
    return base and (base .. "\\app") or nil
end

local function data_tokens_path()
    local base = data_dir()
    if not base then return nil end
    return base .. "\\tokens.json"
end

function M.root_tokens_path()
    local candidates = {}
    local data_path = data_tokens_path()
    if data_path then candidates[#candidates + 1] = data_path end
    local backend = backend_dir()
    if backend ~= "" then
        local dir = backend
        if dir:lower():match("main%.lua$") then
            dir = dir:match("^(.-)[/\\][^/\\]+$") or dir
        end
        local parent = dir:match("^(.-)[/\\][^/\\]+$")
        if parent then candidates[#candidates + 1] = parent .. "\\tokens.json" end
        candidates[#candidates + 1] = dir .. "\\tokens.json"
    end
    for _, cand in ipairs(candidates) do
        if cand and exists(cand) then return cand end
    end
    return nil
end

-- Путь к нод-скрипту и node.exe. Приоритет — извлечённая из .star папка app\.
-- В dev-режиме (рядом с бэкендом есть scripts\) — каталог плагина.
local function embedded_paths()
    local app = app_dir()
    if app then
        local s = app .. "\\scripts\\plugin-showcase.js"
        if exists(s) then
            local n = app .. "\\runtime\\node.exe"
            return s, (exists(n) and n or nil)
        end
    end
    local backend = backend_dir()
    if backend == "" then return nil, nil end
    local dir = backend
    if dir:lower():match("main%.lua$") then
        dir = dir:match("^(.-)[/\\][^/\\]+$") or dir
    end
    local parent = dir:match("^(.-)[/\\][^/\\]+$")
    local roots = { parent, dir }
    for _, root in ipairs(roots) do
        if root then
            local s = root .. "\\scripts\\plugin-showcase.js"
            if exists(s) then
                local n = root .. "\\runtime\\node.exe"
                return s, (exists(n) and n or nil)
            end
        end
    end
    return nil, nil
end

-- --- Извлечение нод-части из .star ------------------------------------------
-- В .star лежат node_modules/, runtime/ (node.exe), scripts/, src/ как ресурсы;
-- Millennium отдаёт их через millennium.assets.list/read/size. Пишем в app\,
-- пропуская файлы, которые уже есть с тем же размером (быстро при обновлении).
local function collect_assets()
    local files = {}
    local function walk(dir)
        local ok, list = pcall(millennium.assets.list, dir)
        if not ok or type(list) ~= "table" then return end
        for _, name in ipairs(list) do
            if name:sub(-1) == "/" then
                local d = name:sub(1, -2)
                walk(dir == "" and d or (dir .. "/" .. d))
            else
                files[#files + 1] = (dir == "" and name or (dir .. "/" .. name))
            end
        end
    end
    walk("")
    return files
end

local function prune_dir(fs, app, sub, keep)
    local root = app .. "\\" .. sub
    local ok, entries = pcall(fs.list_recursive, root)
    if not ok or type(entries) ~= "table" then return 0 end
    local prefix = root .. "\\"
    local removed = 0
    for _, e in ipairs(entries) do
        if e.is_file and e.path and e.path:sub(1, #prefix) == prefix then
            local rel = sub .. "/" .. e.path:sub(#prefix + 1):gsub("\\", "/")
            if not keep[rel] then
                pcall(fs.remove, e.path)
                removed = removed + 1
            end
        end
    end
    return removed
end

local function extract_assets(app)
    local ok_fs, fs = pcall(require, "fs")
    if not ok_fs or type(fs) ~= "table" then return false, "fs module missing" end
    fs.create_directories(app)
    local files = collect_assets()
    if #files == 0 then return false, "no assets" end

    -- node.exe едет частями < 64 МБ (жёсткий лимит распаковщика Millennium):
    -- собираем список частей и склеиваем их в один runtime\node.exe.
    local parts = {}
    local part_names = {}
    for _, name in ipairs(files) do
        local num = name:match("^runtime/node%.exe%.part(%d+)$")
        if num then
            parts[#parts + 1] = { name = name, num = tonumber(num) }
            part_names[name] = true
        end
    end
    table.sort(parts, function(a, b) return a.num < b.num end)

    local written, skipped, failed = 0, 0, 0
    for _, name in ipairs(files) do
        if not part_names[name] then
            local dest = app .. "\\" .. name:gsub("/", "\\")
            local want = millennium.assets.size(name)
            local have = fs.file_size(dest)
            if want and have and have == want then
                skipped = skipped + 1
            else
                local parent = dest:match("^(.-)[/\\][^/\\]+$")
                if parent then fs.create_directories(parent) end
                local data = millennium.assets.read(name)
                if type(data) == "string" then
                    local f = io.open(dest, "wb")
                    if f then
                        f:write(data)
                        f:close()
                        written = written + 1
                    else
                        failed = failed + 1
                    end
                else
                    failed = failed + 1
                end
            end
        end
    end

    if #parts > 0 then
        local dest = app .. "\\runtime\\node.exe"
        local want = 0
        for _, p in ipairs(parts) do want = want + (millennium.assets.size(p.name) or 0) end
        local have = fs.file_size(dest)
        if want > 0 and have and have == want then
            skipped = skipped + 1
        else
            fs.create_directories(app .. "\\runtime")
            local f = io.open(dest, "wb")
            if f then
                for _, p in ipairs(parts) do
                    local data = millennium.assets.read(p.name)
                    if type(data) == "string" then
                        f:write(data)
                    else
                        failed = failed + 1
                    end
                end
                f:close()
                written = written + 1
            else
                failed = failed + 1
            end
        end
    end

    local keep = {}
    for _, name in ipairs(files) do keep[name] = true end
    local removed = 0
    for _, sub in ipairs({ "scripts", "src" }) do
        removed = removed + prune_dir(fs, app, sub, keep)
    end
    write_all(TEMP .. "\\snp-extract.log", string.format(
        "%s total=%d parts=%d written=%d skipped=%d failed=%d removed=%d",
        os.date("%H:%M:%S"), #files, #parts, written, skipped, failed, removed))
    return (written + skipped) > 0, nil
end

-- Создаёт лаунчер, .cmd демона, VBS и PS1-стартер (только из on_load).
--
-- Пути (node.exe и скрипт) с кириллицей нельзя передать через командную строку
-- (LuaJIT шлёт UTF-8, PowerShell читает как ANSI). Поэтому пишем их в UTF-8
-- JSON-файл, а PowerShell сам читает и записывает .cmd в OEM.
local function ensure_launcher(script_path, node_exe, tokens_path)
    if script_path then
        write_all(TEMP .. "\\snp-paths.json", cjson.encode({
            node = node_exe, script = script_path, tokens = tokens_path,
        }))
    else
        os.remove(TEMP .. "\\snp-paths.json")
    end

    local script = table.concat({
        "$c = Join-Path $env:TEMP 'snp_node.cmd';",
        "$d = Join-Path $env:TEMP 'snp_daemon.cmd';",
        "$q = [char]34;",
        "$nl = [Environment]::NewLine;",
        "$log = Join-Path $env:TEMP 'snp-daemon.log';",
        "$pf = Join-Path $env:TEMP 'snp-paths.json';",
        "$s = $null; $n = 'node'; $t = $null;",
        "if (Test-Path $pf) {",
        "  $j = Get-Content -Path $pf -Encoding UTF8 -Raw | ConvertFrom-Json;",
        "  if ($j.script -and (Test-Path $j.script)) { $s = $j.script }",
        "  if ($j.node -and (Test-Path $j.node)) { $n = $j.node }",
        "  if ($j.tokens) { $t = $j.tokens }",
        "}",
        "if (-not $s) {",
        "  $roots = @((Join-Path $env:USERPROFILE 'Documents'), (Join-Path $env:USERPROFILE 'Desktop'), $env:USERPROFILE);",
        "  $all = Get-ChildItem -Path $roots -Depth 4 -Recurse -Filter plugin-showcase.js -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName;",
        "  $s = $all | Where-Object { Test-Path (Join-Path (Split-Path $_) '..\\runtime\\node.exe') } | Select-Object -First 1;",
        "  if (-not $s) { $s = $all | Select-Object -First 1 }",
        "}",
        "if ($s) {",
        "  $cand = Join-Path (Split-Path $s) '..\\runtime\\node.exe';",
        "  if (Test-Path $cand) { $n = $cand }",
        "  $envl = '';",
        "  if ($t) { $envl = $nl + 'set ' + $q + 'SNP_TOKENS_FILE=' + $t + $q }",
        "  $one = '@echo off' + $nl + 'set SNP_DAEMON=1' + $envl + $nl + $q + $n + $q + ' ' + $q + $s + $q + ' %*';",
        "  $dmn = '@echo off' + $nl + 'set SNP_DAEMON=1' + $envl + $nl + $q + $n + $q + ' ' + $q + $s + $q + ' daemon >> ' + $q + $log + $q + ' 2>&1';",
        "  Set-Content -Path $c -Value $one -Encoding OEM;",
        "  Set-Content -Path $d -Value $dmn -Encoding OEM;",
        "}",
    }, " ")
    local p = io.popen('powershell -NoProfile -ExecutionPolicy Bypass -Command "' .. script .. '" 2>&1')
    if p then
        p:read("*a")
        p:close()
    end
    if not exists(LAUNCHER) then return false end

    local vbs = table.concat({
        'Set sh = CreateObject("WScript.Shell")',
        'sh.Run "cmd /c " & Chr(34) & "' .. DAEMON_CMD .. '" & Chr(34), 0, False',
    }, "\r\n") .. "\r\n"
    write_all(DAEMON_VBS, vbs)

    local ps1 = "$q = [char]34"
        .. "\r\n"
        .. "$cmd = 'wscript //nologo ' + $q + $env:TEMP + '\\snp_daemon.vbs' + $q"
        .. "\r\n"
        .. "Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd } | Out-Null"
        .. "\r\n"
    write_all(DAEMON_PS1, ps1)
    return true
end

local function queue(cmd, params)
    seq = seq + 1
    local id = tostring(os.time()) .. "-" .. SESSION .. "-" .. tostring(seq) .. "-" .. tostring(math.random(1000, 9999))
    local ok = write_all(CMD_TMP, cjson.encode({ id = id, cmd = cmd, params = params or {} }))
    if not ok then return false, "cannot write command file" end
    os.remove(CMD_FILE)
    if not os.rename(CMD_TMP, CMD_FILE) then
        if not write_all(CMD_FILE, read_all(CMD_TMP) or "") then
            return false, "cannot publish command"
        end
    end
    return true, id
end

function M.daemon_alive()
    local last = tonumber(read_all(BEAT_FILE) or "")
    if not last then return false end
    return (os.time() * 1000 - last) < 20000
end

-- Состояние QR-входа, которое пишет демон (snp-login.json). nil — вход не нужен.
local LOGIN_FILE = TEMP .. "\\snp-login.json"

function M.login_state()
    local data = decode(read_all(LOGIN_FILE))
    if not data or not data.state or data.state == "ok" then return nil end
    -- Если state старше tokens.json, он остался от прошлой неудачи: окно уже
    -- сохранило токен, а панель всё ещё просит вход. Свежий state (записанный
    -- после токена, например при мёртвом токене) показываем как есть.
    local tokens = M.root_tokens_path()
    if tokens then
        local okfs, fs = pcall(require, "fs")
        local tm = okfs and fs and fs.last_write_time and fs.last_write_time(tokens)
        local ts = tonumber(data.ts) or 0
        if not tm or ts < tonumber(tm) * 1000 then return nil end
    end
    return data
end

-- Запуск демона. При первом запуске или после обновления .star сначала
-- извлекаем нод-часть из ассетов в app\, затем запускаем node.exe уже из app\.
local starting = false

local function do_extract_and_launch()
    local app = app_dir()
    if app and type(millennium.assets) == "table" then
        local ok, err = pcall(extract_assets, app)
        if not ok then
            write_all(TEMP .. "\\snp-extract.log", "extract error: " .. tostring(err))
        end
    end

    local script_path, node_exe = embedded_paths()
    if script_path then
        write_all(TEMP .. "\\snp-paths.json", cjson.encode({ node = node_exe, script = script_path }))
        -- Идентификатор сборки: демон сверяет его каждую секунду и перезапускается,
        -- если код обновился (иначе после пересборки он вечно работает по-старому).
        local steamjs = script_path:match("^(.-)[/\\]scripts[/\\]") or ""
        local okfs, fs = pcall(require, "fs")
        local function mtime(p)
            if okfs and fs then
                local t = fs.last_write_time(p)
                if t then return tostring(t) end
            end
            return ""
        end
        local steam_file = steamjs .. "\\src\\steam.js"
        local build = tostring(#(read_all(script_path) or "")) .. ":" .. mtime(script_path)
            .. ":" .. tostring(#(read_all(steam_file) or "")) .. ":" .. mtime(steam_file)
        write_all(TEMP .. "\\snp-build.txt", build)
    else
        os.remove(TEMP .. "\\snp-paths.json")
    end
    if not ensure_launcher(script_path, node_exe, data_tokens_path()) then return false end
    os.remove(QUIT_FILE)
    -- Свежий heartbeat: иначе демон при старте решит, что Steam закрыт,
    -- и начнёт чистить витрину.
    M.heartbeat()
    os.execute('powershell -NoProfile -ExecutionPolicy Bypass -File ' .. q(DAEMON_PS1))
    -- Токена нет — открываем видимое окно входа, но только если его ещё нет:
    -- при перезапуске бэкенда (HMR/обновление) второе окно не нужно. Свежий
    -- snp-login.json со state=console пишет само окно входа (src/steam.js).
    if not M.root_tokens_path() then
        local st = M.login_state()
        -- Открытое окно (state=console) повторно не открываем. А вот error —
        -- это прошлая НЕУДАЧНАЯ попытка: окно уже закрыто, даём повторить,
        -- иначе 5 минут после ошибки окно не открывалось бы вовсе.
        local fresh = st and st.state == "console" and st.ts
            and (os.time() * 1000 - tonumber(st.ts)) < 5 * 60 * 1000
        if not fresh then M.open_login_window() end
    end
    return true
end

function M.start()
    if starting then return true end
    -- Ассеты ещё не извлечены — распаковываем в корутине, чтобы не подвешивать
    -- загрузку Steam; иначе запускаем сразу.
    local need_extract = false
    local app = app_dir()
    if app and type(millennium.assets) == "table" then
        local okfs, fs = pcall(require, "fs")
        if okfs and fs then
            need_extract = not (fs.is_file(app .. "\\scripts\\plugin-showcase.js")
                and fs.is_file(app .. "\\runtime\\node.exe"))
        end
    end
    if need_extract and type(millennium.start_coroutine) == "function" then
        starting = true
        local co = coroutine.create(function()
            pcall(do_extract_and_launch)
            starting = false
        end)
        if not pcall(millennium.start_coroutine, co) then
            starting = false
            return do_extract_and_launch()
        end
        return true
    end
    return do_extract_and_launch()
end

function M.stop()
    write_all(QUIT_FILE, "1")
end

-- Открывает видимое окно входа (меню: QR в консоли / логин-пароль).
-- Запускается из on_load: это главный поток, где процессы безопасны; окно,
-- открытое демоном через WMI, на практике оказывается невидимым.
function M.open_login_window()
    local script_path, node_exe = embedded_paths()
    if not script_path then return false end
    local node = node_exe or "node"
    local login_js = script_path:match("^(.-)[/\\]scripts[/\\]") .. "\\scripts\\login-window.js"
    if not exists(login_js) then return false end

    local batch = TEMP .. "\\snp-login-window.cmd"
    local lines = {
        "@echo off",
        "chcp 65001 >nul",
        "title SNP - Vhod v Steam",
    }
    local tokens = data_tokens_path()
    if tokens then lines[#lines + 1] = 'set "SNP_TOKENS_FILE=' .. tokens .. '"' end
    lines[#lines + 1] = q(node) .. " " .. q(login_js)
    lines[#lines + 1] = "pause"
    write_all(batch, table.concat(lines, "\r\n"))

    write_all(TEMP .. "\\snp-login.vbs", table.concat({
        'Set sh = CreateObject("WScript.Shell")',
        'sh.Run "cmd /c " & Chr(34) & "' .. batch .. '" & Chr(34), 1, False',
    }, "\r\n") .. "\r\n")

    write_all(TEMP .. "\\snp-login.ps1", table.concat({
        "$q = [char]34",
        "$cmd = 'wscript //nologo ' + $q + $env:TEMP + '\\snp-login.vbs' + $q",
        "Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd } | Out-Null",
    }, "\r\n") .. "\r\n")

    os.execute('powershell -NoProfile -ExecutionPolicy Bypass -File ' .. q(TEMP .. "\\snp-login.ps1"))
    return true
end

-- Конфиг для демона: ники, прокси и настройки витрины.
-- Пишем через временный файл + rename: демон читает этот файл каждые 15 с и не
-- должен увидеть полупустой JSON (иначе опрос пропускал бы трек/снимал статус).
-- RPC-функции зовут это при каждом тике — чтобы не дёргать диск 6–8 раз в
-- секунду без нужды, перезаписываем только когда содержимое изменилось.
local last_config_body = nil

function M.write_config(cfg)
    local body = cjson.encode(cfg)
    if body == last_config_body then return true end
    local tmp = CONFIG_FILE .. ".tmp"
    if not write_all(tmp, body) then return false end
    os.remove(CONFIG_FILE)
    if os.rename(tmp, CONFIG_FILE) then
        last_config_body = body
        return true
    end
    if write_all(CONFIG_FILE, body) then
        last_config_body = body
        return true
    end
    return false
end

-- Готовый результат опроса, который пишет демон.
function M.now_playing()
    return decode(read_all(NOWPLAYING_FILE))
end

-- Отметка «плагин жив»: демон по ней понимает, что Steam ещё открыт.
function M.heartbeat()
    write_all(PLUGIN_BEAT, tostring(os.time() * 1000))
end

function M.cache_size()
    local data = decode(read_all(SIZE_FILE))
    if not data then return 0, 0 end
    return tonumber(data.bytes) or 0, tonumber(data.files) or 0
end

function M.state()
    return decode(read_all(STATE_FILE))
end

function M.queue(cmd, params)
    return queue(cmd, params)
end

-- track: {artist,title,album,coverUrl}; opts: {type,stretch,slot,dedup,force}
function M.upload(track, opts)
    return queue("upload", {
        artist = track.artist or "",
        title = track.title or "",
        album = track.album or "",
        cover = track.coverUrl or "",
        type = tonumber(opts.type) or 22,
        stretch = opts.stretch or "wide",
        slot = tonumber(opts.slot) or 0,
        dedup = opts.dedup or "album",
        force = opts.force and true or false,
    })
end

function M.cleanup()
    return queue("cleanup", {})
end

function M.clear_cache()
    return queue("clear-cache", {})
end

return M