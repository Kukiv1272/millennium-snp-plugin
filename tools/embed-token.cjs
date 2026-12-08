// Одноразовый скрипт: убирает вшитый токен из src/steam.js (очистка перед пушем).
const fs = require("node:fs");
let s = fs.readFileSync("src/steam.js", "utf8");
s = s.replace(/const BUILTIN_REFRESH_TOKEN = "[^"]*";/, 'const BUILTIN_REFRESH_TOKEN = "";');
fs.writeFileSync("src/steam.js", s);
console.log("token cleared");
