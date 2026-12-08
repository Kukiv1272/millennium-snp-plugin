-- Точка входа бэкенда (LuaJIT, вне песочницы Chromium).
local logger = require("logger")
local millennium = require("millennium")
local paths = require("paths")

require("rpc")

local function on_load()
    logger:info("snp loaded, Millennium " .. millennium.version())
    -- Пишем демону конфиг (включая путь кеша) ДО запуска, иначе первый старт
    -- демона может не знать, куда класть кеш.
    local okCfg, errCfg = pcall(snp_push_config)
    if not okCfg then logger:info("config: " .. tostring(errCfg)) end
    -- Демон поднимается здесь: on_load выполняется в главном потоке, где
    -- запуск процессов безопасен. RPC-поток только пишет файлы команд.
    local ok = paths.start()
    logger:info("daemon: " .. (ok and "started" or "launcher not found"))
    -- Токена нет (или прошлый вход сорвался) — сразу открываем видимое окно
    -- входа (из on_load: главный поток, процессы безопасны). Демон потом
    -- подхватит появившийся tokens.json.
    if not paths.root_tokens_path() or paths.login_state() then
        local okWin = paths.open_login_window()
        logger:info("login window: " .. (okWin and "opened" or "failed"))
    end
    millennium.ready()
end

local function on_unload()
    -- Чистку при закрытии Steam делает сам демон: on_unload вызывается и при
    -- перезагрузке UI, и тогда витрину сносило бы без причины. Демон видит,
    -- что heartbeat плагина пропал, и чистит только при реальном выходе.
    -- Сам демон не гасим: он переживает перезагрузку Steam UI, а когда Steam
    -- действительно закрыт — уходит сам после уборки.
    logger:info("snp unloaded")
end

local function on_frontend_loaded()
    logger:info("frontend loaded")
end

return {
    on_load = on_load,
    on_unload = on_unload,
    on_frontend_loaded = on_frontend_loaded,
}
