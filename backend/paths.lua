-- Мост к нод-демону (scripts\plugin-showcase.js daemon).
--
-- Почему так: LuaJIT-бэкенд Millennium падает при сетевых вызовах и запуске
-- процессов из RPC-потока (мы это наблюдали: heartbeat обрывался ровно после
-- первого tick с http). Поэтому ЛЮБАЯ работа — сеть, Steam, кеш — живёт в
-- нод-демоне, а RPC только пишет конфиг и читает готовые JSON-файлы.
local cjson = require("json")
local logger = require("logger")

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

function M.root_tokens_path()
    local backend = os.getenv("MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE") or ""
    if backend == "" then return nil end
    local dir = backend
    if dir:lower():match("main%.lua$") then
        dir = dir:match("^(.-)[/\\][^/\\]+$") or dir
    end
    local parent = dir:match("^(.-)[/\\][^/\\]+$")
    local candidates = {
        parent and (parent .. "\\tokens.json") or nil,
        dir .. "\\tokens.json",
    }
    for _, cand in ipairs(candidates) do
        if cand and exists(cand) then return cand end
    end
    return nil
end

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

-- Путь к встроенному нод-скрипту: <плагин>\scripts\plugin-showcase.js.
-- Бэкенд знает свой путь через MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE,
-- так что копия бота для работы плагина больше не нужна.
local function embedded_script()
    local backend = os.getenv("MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE") or ""
    if backend == "" then return nil end
    -- env может указывать на каталог бэкенда или на сам main.lua
    local dir = backend
    if dir:lower():match("main%.lua$") then
        dir = dir:match("^(.-)[/\\][^/\\]+$") or dir
    end
    local parent = dir:match("^(.-)[/\\][^/\\]+$")
    local candidates = {
        parent and (parent .. "\\scripts\\plugin-showcase.js") or nil,
        dir .. "\\scripts\\plugin-showcase.js",
    }
    for _, cand in ipairs(candidates) do
        if cand and exists(cand) then return cand end
    end
    return nil
end

-- Создаёт лаунчер, .cmd демона, VBS и PS1-стартер (только из on_load).
--
-- Путь к скрипту с кириллицей нельзя передать через командную строку
-- (LuaJIT шлёт UTF-8, PowerShell читает как ANSI). Поэтому путь кладём в
-- UTF-8-файл, а PowerShell сам его прочитает и запишет .cmd в OEM.
local function ensure_launcher()
    local embedded = embedded_script()
    if embedded then
        write_all(TEMP .. "\\snp-script-path.txt", embedded)
    else
        os.remove(TEMP .. "\\snp-script-path.txt")
    end

    local script = table.concat({
        "$c = Join-Path $env:TEMP 'snp_node.cmd';",
        "$d = Join-Path $env:TEMP 'snp_daemon.cmd';",
        "$q = [char]34;",
        "$log = Join-Path $env:TEMP 'snp-daemon.log';",
        "$pf = Join-Path $env:TEMP 'snp-script-path.txt';",
        "$s = $null;",
        "if (Test-Path $pf) {",
        "  $sp = (Get-Content -Path $pf -Encoding UTF8 -Raw);",
        "  if ($sp -and (Test-Path $sp.Trim())) { $s = New-Object PSObject -Property @{ FullName = $sp.Trim() } }",
        "}",
        "if (-not $s) {",
        "  $roots = @((Join-Path $env:USERPROFILE 'Documents'), (Join-Path $env:USERPROFILE 'Desktop'), $env:USERPROFILE);",
        "  $s = Get-ChildItem -Path $roots -Depth 4 -Recurse -Filter plugin-showcase.js -ErrorAction SilentlyContinue | Select-Object -First 1;",
        "}",
        "if ($s) {",
        "  $one = '@echo off' + [Environment]::NewLine + 'node ' + $q + $s.FullName + $q + ' %*';",
        "  Set-Content -Path $c -Value $one -Encoding OEM;",
        "  $dmn = '@echo off' + [Environment]::NewLine + 'node ' + $q + $s.FullName + $q + ' daemon >> ' + $q + $log + $q + ' 2>&1';",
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

-- --- Распаковка нод-части из .star ------------------------------------------
-- Всё (scripts/, src/, node_modules/) лежит внутри .star как ресурсы.
-- Millennium сам распаковывает star с бэкендом в plugins\<id>\ при установке,
-- поэтому здесь ничего распаковывать не нужно: embedded_script() ниже находит
-- scripts\plugin-showcase.js относительно бэкенда, а node_modules лежат рядом.

function M.start()
    local script_path = embedded_script()
    if script_path then
        write_all(TEMP .. "\\snp-script-path.txt", script_path)
    else
        os.remove(TEMP .. "\\snp-script-path.txt")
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