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
math.randomseed(os.time())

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

-- ID плагина (папка plugins\<id>) из пути бэкенда и постоянная папка данных
-- <millennium>\data\<id> — там демон хранит tokens.json, чтобы он пережил
-- обновление .star (распакованная папка плагина пересоздаётся).
local function plugin_id()
    local backend = os.getenv("MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE") or ""
    if backend == "" then return nil end
    local p = backend:gsub("[/\\]+$", "")
    if p:lower():match("%.lua$") then
        p = p:match("^(.-)[/\\][^/\\]+$") or p
    end
    return p:match("([^/\\]+)[/\\]backend$")
end

local function data_tokens_path()
    local id = plugin_id()
    if not id then return nil end
    local ok, install = pcall(millennium.get_install_path)
    if not ok or not install or install == "" then return nil end
    return (install:gsub("[/\\]+$", "")) .. "\\data\\" .. id .. "\\tokens.json"
end

function M.root_tokens_path()
    local backend = os.getenv("MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE") or ""
    if backend == "" then return nil end
    local dir = backend
    if dir:lower():match("main%.lua$") then
        dir = dir:match("^(.-)[/\\][^/\\]+$") or dir
    end
    local parent = dir:match("^(.-)[/\\][^/\\]+$")
    local candidates = {}
    local data_path = data_tokens_path()
    if data_path then candidates[#candidates + 1] = data_path end
    if parent then candidates[#candidates + 1] = parent .. "\\tokens.json" end
    candidates[#candidates + 1] = dir .. "\\tokens.json"
    for _, cand in ipairs(candidates) do
        if cand and exists(cand) then return cand end
    end
    return nil
end

-- Путь к встроенному нод-скрипту и node.exe: <плагин>\scripts\... и
-- <плагин>\runtime\node.exe. Бэкенд знает свой путь через
-- MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE, так что копия бота и установленный
-- в системе Node для работы плагина не нужны.
local function embedded_paths()
    local backend = os.getenv("MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE") or ""
    if backend == "" then return nil, nil end
    -- env может указывать на каталог бэкенда или на сам main.lua
    local dir = backend
    if dir:lower():match("main%.lua$") then
        dir = dir:match("^(.-)[/\\][^/\\]+$") or dir
    end
    local parent = dir:match("^(.-)[/\\][^/\\]+$")
    local roots = { parent, dir }
    local script, node_exe
    for _, root in ipairs(roots) do
        if root then
            local s = root .. "\\scripts\\plugin-showcase.js"
            if exists(s) then
                script = s
                local n = root .. "\\runtime\\node.exe"
                if exists(n) then node_exe = n end
                break
            end
        end
    end
    if script then return script, node_exe end
    return nil, nil
end

-- Создаёт лаунчер, .cmd демона, VBS и PS1-стартер (только из on_load).
--
-- Пути (node.exe и скрипт) с кириллицей нельзя передать через командную строку
-- (LuaJIT шлёт UTF-8, PowerShell читает как ANSI). Поэтому пишем их в UTF-8
-- JSON-файл, а PowerShell сам читает и записывает .cmd в OEM.
local function ensure_launcher()
    local embedded, embedded_node = embedded_paths()
    if embedded then
        write_all(TEMP .. "\\snp-paths.json", cjson.encode({ node = embedded_node, script = embedded }))
    else
        os.remove(TEMP .. "\\snp-paths.json")
    end

    local script = table.concat({
        "$c = Join-Path $env:TEMP 'snp_node.cmd';",
        "$d = Join-Path $env:TEMP 'snp_daemon.cmd';",
        "$q = [char]34;",
        "$log = Join-Path $env:TEMP 'snp-daemon.log';",
        "$pf = Join-Path $env:TEMP 'snp-paths.json';",
        "$s = $null; $n = 'node';",
        "if (Test-Path $pf) {",
        "  $j = Get-Content -Path $pf -Encoding UTF8 -Raw | ConvertFrom-Json;",
        "  if ($j.script -and (Test-Path $j.script)) { $s = $j.script }",
        "  if ($j.node -and (Test-Path $j.node)) { $n = $j.node }",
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
        "  $one = '@echo off' + [Environment]::NewLine + 'set SNP_DAEMON=1' + [Environment]::NewLine + $q + $n + $q + ' ' + $q + $s + $q + ' %*';",
        "  $dmn = '@echo off' + [Environment]::NewLine + 'set SNP_DAEMON=1' + [Environment]::NewLine + $q + $n + $q + ' ' + $q + $s + $q + ' daemon >> ' + $q + $log + $q + ' 2>&1';",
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
    local id = tostring(os.time()) .. "-" .. tostring(seq) .. "-" .. tostring(math.random(1000, 9999))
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
    return data
end

-- --- Распаковка нод-части из .star ------------------------------------------
-- Всё (scripts/, src/, node_modules/) лежит внутри .star как ресурсы.
-- Millennium сам распаковывает star с бэкендом в plugins\<id>\ при установке,
-- поэтому здесь ничего распаковывать не нужно: embedded_script() ниже находит
-- scripts\plugin-showcase.js относительно бэкенда, а node_modules лежат рядом.

function M.start()
    local script_path, node_exe = embedded_paths()
    if script_path then
        write_all(TEMP .. "\\snp-paths.json", cjson.encode({ node = node_exe, script = script_path }))
        -- Идентификатор сборки: демон сверяет его каждую секунду и перезапускается,
        -- если код обновился (иначе после пересборки он вечно работает по-старому).
        local steamjs = script_path:match("^(.-)[/\\]scripts[/\\]") or ""
        local build = (millennium.version() or "") .. ":" .. tostring(#(read_all(script_path) or ""))
            .. ":" .. tostring(#(read_all(steamjs .. "\\src\\steam.js") or ""))
        write_all(TEMP .. "\\snp-build.txt", build)
    else
        os.remove(TEMP .. "\\snp-paths.json")
    end
    if not ensure_launcher() then return false end
    os.remove(QUIT_FILE)
    -- Свежий heartbeat: иначе демон при старте решит, что Steam закрыт,
    -- и начнёт чистить витрину.
    M.heartbeat()
    os.execute('powershell -NoProfile -ExecutionPolicy Bypass -File ' .. q(DAEMON_PS1))
    return true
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
    write_all(batch, table.concat({
        "@echo off",
        "chcp 65001 >nul",
        "title SNP - Vhod v Steam",
        q(node) .. " " .. q(login_js),
        "pause",
    }, "\r\n"))

    write_all(TEMP .. "\\snp-login.vbs", table.concat({
        'Set sh = CreateObject("WScript.Shell")',
        'sh.Run "cmd /c " & Chr(34) & "' .. batch .. '" & Chr(34), 1, False',
    }, "\r\n") .. "\r\n")

    write_all(TEMP .. "\\snp-login.ps1", table.concat({
        "$q = [char]34",
        "$cmd = 'wscript //nologo ' + $q + $env:TEMP + '\\snp-login.vbs' + $q",
        "Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd } | Out-Null",
    }, "\r\n") .. "\r\n")

    write_all(LOGIN_FILE, cjson.encode({ state = "console", detail = "", ts = os.time() * 1000 }))
    os.execute('powershell -NoProfile -ExecutionPolicy Bypass -File ' .. q(TEMP .. "\\snp-login.ps1"))
    return true
end

-- Конфиг для демона: ники, прокси и настройки витрины.
function M.write_config(cfg)
    return write_all(CONFIG_FILE, cjson.encode(cfg))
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