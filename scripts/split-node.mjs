// Готовит node.exe к упаковке в .star.
//
// Millennium читает ассеты через lz4-распаковщик с жёстким лимитом 64 МБ на
// один ассет. node.exe (~100 МБ) в этот лимит не влезает, поэтому режем его на
// части < 64 МБ (runtime/node.exe.partN). Плагин при первом запуске склеивает
// их обратно в <data>\<id>\app\runtime\node.exe.
//
// Исходный монолит держим вне ассетов (vendor/node.exe), иначе он тоже попал бы
// в .star и утроил бы размер.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runtimeDir = path.join(root, "runtime");
const vendorDir = path.join(root, "vendor");
const src = path.join(vendorDir, "node.exe");
const legacy = path.join(runtimeDir, "node.exe");
const CHUNK = 48 * 1024 * 1024;

fs.mkdirSync(runtimeDir, { recursive: true });
fs.mkdirSync(vendorDir, { recursive: true });

// Первый запуск: переносим исходный node.exe из runtime/ в vendor/.
if (!fs.existsSync(src)) {
  if (fs.existsSync(legacy)) {
    fs.renameSync(legacy, src);
    console.log("[split-node] runtime/node.exe -> vendor/node.exe");
  } else {
    console.log("[split-node] vendor/node.exe not found, skip");
    process.exit(0);
  }
}

// Монолит в runtime/ не нужен и не должен попасть в ассеты.
if (fs.existsSync(legacy)) fs.rmSync(legacy);

const buf = fs.readFileSync(src);
const count = Math.ceil(buf.length / CHUNK) || 1;

for (const name of fs.readdirSync(runtimeDir)) {
  if (/^node\.exe\.part\d+$/.test(name)) fs.rmSync(path.join(runtimeDir, name));
}

for (let i = 0; i < count; i++) {
  const start = i * CHUNK;
  const end = Math.min(buf.length, start + CHUNK);
  fs.writeFileSync(path.join(runtimeDir, `node.exe.part${i + 1}`), buf.subarray(start, end));
}

console.log(`[split-node] ${buf.length} bytes -> ${count} part(s), <= ${CHUNK} each`);
