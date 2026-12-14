
local logger = require("logger")
local millennium = require("millennium")
local paths = require("paths")

require("rpc")

local function on_load()
    logger:info("snp loaded, Millennium " .. millennium.version())
    
    
    local okCfg, errCfg = pcall(snp_push_config)
    if not okCfg then logger:info("config: " .. tostring(errCfg)) end
    
    
    local ok = paths.start()
    logger:info("daemon: " .. (ok and "started" or "launcher not found"))
    
    
    
    millennium.ready()
end

local function on_unload()
    
    
    
    
    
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
