// Cifra los datos del portal para publicarlos en un sitio público.
// Uso: node cifrar.mjs <carpeta_data_en_claro> <carpeta_salida> <archivo_secretos.json>
// secretos.json: {"codigo": "<código del equipo>", "llaveDatos": "<base64, opcional>"}
// Cada archivo X.json se comprime (gzip) y se cifra con AES-256-GCM -> X.bin (12 bytes de IV + cifrado).
// La llave de datos se guarda envuelta con una llave derivada del código (PBKDF2-SHA256) en llave.json.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";

const [inDir, outDir, secretsFile] = process.argv.slice(2);
if (!inDir || !outDir || !secretsFile) { console.error("Uso: node cifrar.mjs <data> <salida> <secretos.json>"); process.exit(1); }
const sec = JSON.parse(await fs.readFile(secretsFile, "utf8"));
if (!sec.codigo || sec.codigo.length < 8) { console.error("secretos.json necesita un código de al menos 8 caracteres"); process.exit(1); }
if (!sec.llaveDatos) { sec.llaveDatos = crypto.randomBytes(32).toString("base64"); await fs.writeFile(secretsFile, JSON.stringify(sec, null, 2)); }
const dataKey = Buffer.from(sec.llaveDatos, "base64");
const ITER = 250000;

function seal(key, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
}

await fs.mkdir(outDir, { recursive: true });
for (const f of await fs.readdir(outDir)) if (f.endsWith(".bin") || f === "llave.json") await fs.rm(path.join(outDir, f));
let total = 0;
for (const f of (await fs.readdir(inDir)).filter((x) => x.endsWith(".json")).sort()) {
  const plain = zlib.gzipSync(await fs.readFile(path.join(inDir, f)), { level: 9 });
  const out = seal(dataKey, plain);
  await fs.writeFile(path.join(outDir, f.replace(/\.json$/, ".bin")), out);
  total += out.length;
}
const salt = crypto.randomBytes(16);
const kek = crypto.pbkdf2Sync(sec.codigo, salt, ITER, 32, "sha256");
const wrapped = seal(kek, dataKey);
await fs.writeFile(path.join(outDir, "llave.json"), JSON.stringify({ v: 1, kdf: "PBKDF2-SHA256", iter: ITER, salt: salt.toString("base64"), llave: wrapped.toString("base64") }));
console.log(`Cifrado: ${(total / 1048576).toFixed(1)} MB en ${outDir}`);
