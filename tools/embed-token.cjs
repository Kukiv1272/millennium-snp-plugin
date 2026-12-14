// ╨Ю╨┤╨╜╨╛╤А╨░╨╖╨╛╨▓╤Л╨╣ ╤Б╨║╤А╨╕╨┐╤В: ╤Г╨▒╨╕╤А╨░╨╡╤В ╨▓╤И╨╕╤В╤Л╨╣ ╤В╨╛╨║╨╡╨╜ ╨╕╨╖ src/steam.js (╨╛╤З╨╕╤Б╤В╨║╨░ ╨┐╨╡╤А╨╡╨┤ ╨┐╤Г╤И╨╡╨╝).
const fs = require("node:fs");
let s = fs.readFileSync("src/steam.js", "utf8");
s = s.replace(/const BUILTIN_REFRESH_TOKEN = "[^"]*";/, 'const BUILTIN_REFRESH_TOKEN = "";');
fs.writeFileSync("src/steam.js", s);
console.log("token cleared");
