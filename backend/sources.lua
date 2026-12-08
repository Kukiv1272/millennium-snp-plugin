-- Источники «сейчас играет»: stats.fm -> last.fm (первый настроенный побеждает),
-- плюс фолбэк обложки через iTunes — как в боте (src/sources.js).
local http = require("http")
local cjson = require("json")

local M = {}

local UA = { ["User-Agent"] = "millennium-snp-plugin" }

-- last.fm отдаёт серый плейсхолдер, если у трека нет обложки
local LFM_PLACEHOLDER_HASHES = {
    "2a96cbd8b46e442fc41c2b86b821562f",
}

-- Минимальный urlencode (кириллица и спецсимволы в query).
local function urlencode(s)
    return (tostring(s):gsub("([^%w%-%._~])", function(c)
        return string.format("%%%02X", string.byte(c))
    end))
end

local function decode(body)
    local ok, data = pcall(cjson.decode, body)
    if not ok or type(data) ~= "table" then return nil end
    return data
end

local function is_placeholder(url)
    if not url or url == "" then return false end
    local low = url:lower()
    for _, hash in ipairs(LFM_PLACEHOLDER_HASHES) do
        if low:find(hash, 1, true) then return true end
    end
    return false
end

-- iTunes Search: бесплатный, без ключа. 100x100 -> 600x600.
local function itunes_cover(title, artist)
    if not title or title == "" then return nil end
    local u = "https://itunes.apple.com/search?term="
        .. urlencode(title .. " " .. (artist or ""))
        .. "&entity=song&limit=1"
    local res = http.get(u, { headers = UA, timeout = 10 })
    if not res or res.status ~= 200 then return nil end
    local j = decode(res.body)
    local art = j and j.results and j.results[1] and j.results[1].artworkUrl100
    if not art or art == "" then return nil end
    return (art:gsub("100x100", "600x600"))
end

-- Кэш фолбэк-обложек: опрос частый, в iTunes за тем же треком не ходим.
-- false = обложку искали и не нашли.
local cover_cache = {}

local function resolve_cover(title, artist, lfm_cover)
    if lfm_cover and not is_placeholder(lfm_cover) then return lfm_cover end
    local key = tostring(artist) .. "|" .. tostring(title):lower()
    local cached = cover_cache[key]
    if cached ~= nil then
        if cached == false then return nil end
        return cached
    end
    local found = itunes_cover(title, artist)
    cover_cache[key] = found or false
    return found
end

-- stats.fm: GET /users/{user}/streams/current
-- nil = сейчас ничего не играет (не ошибка), второе значение = текст ошибки.
function M.statsfm(username)
    if not username or username == "" then return nil, "no username" end
    local res = http.get(
        "https://api.stats.fm/api/v1/users/" .. urlencode(username) .. "/streams/current",
        { headers = UA, timeout = 10 }
    )
    if not res then return nil, "request failed" end
    if res.status ~= 200 then return nil, "HTTP " .. tostring(res.status) end

    local j = decode(res.body)
    local item = j and j.item
    local track = item and item.track
    if not track then return nil end

    local artists = {}
    for _, a in ipairs(track.artists or {}) do
        if a.name and a.name ~= "" then artists[#artists + 1] = a.name end
    end

    local cover = track.image
    local album = track.albumName
    if type(track.albums) == "table" then
        for _, a in ipairs(track.albums) do
            if (not cover or cover == "") and a.image and a.image ~= "" then
                cover = a.image
            end
            if (not album or album == "") and a.name and a.name ~= "" then
                album = a.name
            end
        end
    end

    return {
        playing = item.isPlaying == true,
        title = track.name or "",
        artist = table.concat(artists, ", "),
        album = album or "",
        coverUrl = cover,
        source = "stats.fm",
    }
end

-- last.fm: user.getRecentTracks&limit=1, атрибут nowplaying
-- proxy: локальный VPN (v2rayN/clash), т.к. в RU/BY last.fm блокируется.
function M.lastfm(username, api_key, proxy)
    if not username or username == "" then return nil, "no username" end
    if not api_key or api_key == "" then return nil, "no api key" end
    local u = "https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&format=json&limit=1"
        .. "&user=" .. urlencode(username)
        .. "&api_key=" .. urlencode(api_key)
    local opts = { headers = UA, timeout = 10 }
    if proxy and proxy ~= "" then opts.proxy = proxy end
    local res = http.get(u, opts)
    if not res then return nil, "request failed" end
    if res.status ~= 200 then return nil, "HTTP " .. tostring(res.status) end

    local j = decode(res.body)
    if j and j.error then return nil, "last.fm error " .. tostring(j.error) end

    local raw = j and j.recenttracks and j.recenttracks.track
    local track = (type(raw) == "table" and raw[1]) or raw
    if type(track) ~= "table" then return nil end

    local artist = type(track.artist) == "table" and track.artist["#text"] or track.artist or ""
    local album = type(track.album) == "table" and track.album["#text"] or track.album or ""

    local lfm_cover = nil
    if type(track.image) == "table" then
        for _, img in ipairs(track.image) do
            local url = img["#text"]
            if url and url ~= "" then
                lfm_cover = url
                if img.size == "extralarge" then break end
            end
        end
    end

    local attr = track["@attr"] or {}
    return {
        playing = attr.nowplaying == "true",
        title = track.name or "",
        artist = artist,
        album = album,
        coverUrl = resolve_cover(track.name or "", artist, lfm_cover),
        source = "last.fm",
    }
end

return M
