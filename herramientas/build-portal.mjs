// Construye los datos del portal web: node build-portal.mjs <carpeta_docs> <carpeta_cache> <carpeta_salida>
// Reutiliza el extractor y la caché incremental del servidor local.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Store } from "./server/store.js";
import { citelMeta, cpmMethods } from "./enrich.mjs";

const [docsDir, cacheDir, outDir] = process.argv.slice(2);
if (!docsDir || !cacheDir || !outDir) {
  console.error("Uso: node build-portal.mjs <docs> <cache> <salida>");
  process.exit(1);
}
// Puntos del orden del día de la CMR-27: 1.1-1.19 y 9.1-9.3
const isWrcItem = (a) => { const [x, y] = a.split(".").map(Number); return (x === 1 && y >= 1 && y <= 19) || (x === 9 && y >= 1 && y <= 3); };
// "4A Informe Oct26" -> "GT 4A · Informe del presidente, oct. 2026"
const MONTHS = { ene: "ene.", jan: "ene.", feb: "feb.", mar: "mar.", abr: "abr.", apr: "abr.", may: "may.", jun: "jun.", jul: "jul.", ago: "ago.", aug: "ago.", set: "set.", sep: "set.", oct: "oct.", nov: "nov.", dic: "dic.", dec: "dic." };
function wpLabel(folder) {
  const m = folder.match(/^(?:WP|GT)?\s*([1-7][A-F])\s+Informe\s+([A-Za-zé]{3})[a-z]*\.?\s*(\d{2,4})$/i);
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase()];
  const year = m[3].length === 2 ? "20" + m[3] : m[3];
  return { label: `GT ${m[1].toUpperCase()} · Informe del presidente, ${mon || m[2]} ${year}`, group: `GT ${m[1].toUpperCase()}`, sortKey: `${m[1].toUpperCase()} ${year}` };
}
// Título de un anexo UIT-R: "Annex 7 to Working Party 4C Chair's Report" + la línea siguiente.
function ituTitle(text) {
  const lines = text.split(/\n|\s\|\s?|\|/).map((x) => x.trim()).filter(Boolean).slice(0, 40);
  const i = lines.findIndex((l) => /Chair.?s Report|Chairman.?s Report/i.test(l));
  const annex = text.match(/Annex\s+([\d.]+)\s+to\s+Document\s+([0-9A-Z]+\/[0-9A-Z]+)/i);
  const date = text.slice(0, 1500).match(/\b(\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+20\d{2})\b/);
  let title = "";
  if (i >= 0) title = lines.slice(i + 1).find((l) => l.length > 8 && !/^\[?Editor/i.test(l)) || "";
  else {
    const j = lines.findIndex((l) => /English only/i.test(l));
    if (j >= 0) title = lines.slice(j + 1).find((l) => l.length > 8) || "";
  }
  const prefix = annex ? `Anexo ${annex[1]} (Doc. ${annex[2]})` : "";
  return { title: [prefix, title].filter(Boolean).join(" — ").slice(0, 220), date: date ? date[1] : "" };
}
const SHARD_BYTES = 8 * 1024 * 1024;

const store = new Store({ docsDir: path.resolve(docsDir), indexDir: path.resolve(cacheDir), log: console.error });
await store.load();
const st = await store.sync();
console.error(`Sincronizado: +${st.added} nuevos, ${st.updated} actualizados, ${st.removed} eliminados, ${st.lastErrors.length} errores`);

const dataDir = path.join(outDir, "data");
await fs.rm(dataDir, { recursive: true, force: true });
await fs.mkdir(dataDir, { recursive: true });

const docs = [...store.docs.values()].map((d) => {
  const seg = d.rel.split(path.sep);
  const wp = seg[0] === "Grupos de Trabajo UIT" && seg.length > 2 ? wpLabel(seg[1]) : null;
  const itu = seg[0] === "Grupos de Trabajo UIT" ? ituTitle(store.chunks.get(`${d.num}:1`)?.text || "") : null;
  return {
  n: d.num,
  rel: d.rel.split(path.sep).join("/"),
  section: d.rel.split(path.sep).length > 1 ? d.rel.split(path.sep)[0] : "",
  sub: wp ? wp.label : seg.length > 2 ? seg[1] : "",
  name: d.name,
  ext: d.ext,
  title: ((itu?.title || d.title) || "").replace(/\uFFFD/g, ""),
  docDate: itu?.date || "",
  agenda: (d.agenda || []).filter(isWrcItem),
  groups: wp ? [...new Set([wp.group, ...(d.groups || []).filter((g) => g !== "CCP.II")])] : d.groups || [],
  modified: d.modified || null,
  units: d.units || 0,
  pages: d.pages ?? null,
  error: d.error || null,
  key: "d" + crypto.createHash("sha1").update(d.rel.split(path.sep).slice(0, 2).join("/") + "/" + d.name).digest("hex").slice(0, 16),
  c: seg[0] === "Reuniones del CCP.II" ? citelMeta({ name: d.name, sub: seg[1] }, store.chunks.get(`${d.num}:1`)?.text || "") : undefined,
  };
});

// Duplicados exactos (mismo texto en otra carpeta): se conserva uno y se anotan las otras rutas.
const byHash = new Map();
const dropped = new Set();
for (const d of docs.sort((a, b) => a.rel.localeCompare(b.rel, "es"))) {
  if (!d.units) continue;
  const h = crypto.createHash("sha1");
  for (let u = 1; u <= d.units; u++) h.update((store.chunks.get(`${d.n}:${u}`)?.text || "") + "\u0000");
  const key = h.digest("hex");
  const keep = byHash.get(key);
  if (keep) {
    (keep.also ??= []).push(d.rel);
    dropped.add(d.n);
  } else byHash.set(key, d);
}
const keptDocs = docs.filter((d) => !dropped.has(d.n));

// Fragmentos en fragmentos (shards) de ~8 MB: [doc, unidad, ubicación, texto]
const shards = [];
let cur = [];
let size = 0;
const sorted = [...store.chunks.entries()].sort((a, b) => {
  const [ad, au] = a[0].split(":").map(Number);
  const [bd, bu] = b[0].split(":").map(Number);
  return ad - bd || au - bu;
});
for (const [id, c] of sorted) {
  if (dropped.has(Number(id.split(":")[0]))) continue;
  const row = [Number(id.split(":")[0]), c.unit, c.loc.replace(/\uFFFD/g, ""), c.text.replace(/\uFFFD/g, "")];
  const len = Buffer.byteLength(JSON.stringify(row));
  if (size + len > SHARD_BYTES && cur.length) {
    shards.push(cur);
    cur = [];
    size = 0;
  }
  cur.push(row);
  size += len;
}
if (cur.length) shards.push(cur);

const files = [];
for (let i = 0; i < shards.length; i++) {
  const f = `data/chunks-${String(i).padStart(3, "0")}.json`;
  await fs.writeFile(path.join(outDir, f), JSON.stringify(shards[i]));
  files.push(f);
}
const manifest = {
  builtAt: new Date().toISOString(),
  docCount: keptDocs.length,
  chunkCount: shards.reduce((n, x) => n + x.length, 0),
  duplicates: dropped.size,
  shards: files,
  unsupported: (st.unsupported || []).map((u) => ({ rel: u.rel.split(path.sep).join("/"), error: u.error })),
};
await fs.writeFile(path.join(dataDir, "docs.json"), JSON.stringify(keptDocs));

// Métodos de los proyectos de texto CPM (Grupos de Trabajo UIT)
const methods = [];
for (const d of keptDocs) {
  if (d.section !== "Grupos de Trabajo UIT" || !/draft cpm text/i.test(d.title) || /supporting material/i.test(d.title)) continue;
  const im = d.title.match(/agenda item\s+(\d{1,2}(?:\.\d{1,2})?)(?:\s*,\s*topic\s+([a-z]))?/i);
  const units = [];
  for (let u = 1; u <= d.units; u++) { const c = store.chunks.get(`${d.n}:${u}`); if (c) units.push({ unit: u, text: c.text }); }
  methods.push({ n: d.n, item: im ? im[1] : null, topic: im?.[2]?.toUpperCase() || null, group: d.groups[0] || "", sub: d.sub, title: d.title, date: d.docDate, methods: cpmMethods(units) });
}
await fs.writeFile(path.join(dataDir, "methods.json"), JSON.stringify(methods));
if (process.env.RR_JSON) await fs.copyFile(process.env.RR_JSON, path.join(dataDir, "rr.json"));
await fs.writeFile(path.join(dataDir, "manifest.json"), JSON.stringify(manifest));
console.log(JSON.stringify({ ...manifest, unsupported: manifest.unsupported.length }));
