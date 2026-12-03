// Resúmenes analíticos de los documentos del CCP.II con Claude (Message Batches API, 50 % más barato).
// Uso: node resumir.mjs <carpeta_salida> <cache.json> [--enviar] [--limite N]
//   Sin --enviar: solo aplica a docs.json los resúmenes ya guardados en la caché e informa cuántos faltan.
//   Con --enviar: envía un lote con los documentos pendientes, espera el resultado, lo guarda en la caché y lo aplica.
// La caché (clave: fila + huella del texto + versión del prompt) evita volver a pagar por documentos sin cambios.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { extraerResumen, gruposApoyo, paisesDe, siglasDe } from "./extraer-resumen.mjs";

const [outDir, cacheFile, ...flags] = process.argv.slice(2);
if (!outDir || !cacheFile) { console.error("Uso: node resumir.mjs <salida> <cache.json> [--enviar] [--limite N]"); process.exit(1); }
const ENVIAR = flags.includes("--enviar");
const LIMITE = flags.includes("--limite") ? Number(flags[flags.indexOf("--limite") + 1]) : Infinity; // para pruebas
const VERSION = "v1";
const MODEL = "claude-opus-5-5";
const MAX_CHARS = 120000; // los documentos más largos se recortan y el prompt lo indica

const dataDir = path.join(outDir, "data");
const docs = JSON.parse(await fs.readFile(path.join(dataDir, "docs.json"), "utf8"));
const methods = JSON.parse(await fs.readFile(path.join(dataDir, "methods.json"), "utf8"));
const rr = JSON.parse(await fs.readFile(path.join(dataDir, "rr.json"), "utf8"));
const manifest = JSON.parse(await fs.readFile(path.join(dataDir, "manifest.json"), "utf8"));
let cache = {};
try { cache = JSON.parse(await fs.readFile(cacheFile, "utf8")); } catch {}

// Texto completo por documento
const units = new Map();
for (const s of manifest.shards) {
  for (const [n, u, , t] of JSON.parse(await fs.readFile(path.join(outDir, s), "utf8"))) {
    if (!units.has(n)) units.set(n, []);
    units.get(n).push([u, t]);
  }
}
const fullText = (n) => (units.get(n) || []).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join("\n\n");

// Filas como en el sitio: misma reunión + mismo grupo (versiones ES/EN del mismo documento)
const rows = new Map();
for (const d of docs) {
  if (d.section !== "Reuniones del CCP.II") continue;
  const c = d.c || {};
  const key = ("m" + (c.meeting || 0) + "~" + (c.group || d.name)).replace(/[^A-Za-z0-9_.~:@+-]/g, "_").slice(0, 180);
  if (!rows.has(key)) rows.set(key, []);
  rows.get(key).push(d);
}

const itemText = (id) => rr.items?.find((i) => i.id === id)?.text || "";
function metodosDe(items) {
  const out = [];
  for (const id of items) {
    const ms = methods.filter((m) => m.item === id);
    for (const m of ms) for (const x of m.methods) out.push(`Punto ${id} · ${x.name}: ${(x.short || x.detail || "").replace(/\s+/g, " ").slice(0, 400)}`);
  }
  return out;
}

const SYSTEM = `Usted es analista de radiocomunicaciones de la Superintendencia de Telecomunicaciones de Costa Rica (SUTEL) y prepara la posición del país en la CITEL (CCP.II) rumbo a la CMR-27.
Para cada documento escriba un resumen analítico en español que le diga a un ingeniero, sin abrir el documento, qué propone o decide concretamente.

Reglas:
- Máximo 90 palabras, en una o dos oraciones directas. Empiece por lo sustantivo, no por el tipo de documento.
- Si el documento trata un punto del orden del día de la CMR-27 y se le dan los métodos del proyecto de texto de la RPC (CPM), diga qué método apoya o propone (por ejemplo «Apoya el Método B del punto 1.7: …») o si propone una variante u otra solución. Si el documento es anterior a los métodos o no se refiere a ninguno, describa la propuesta concreta: bandas, servicios, condiciones técnicas, y los cambios al Reglamento de Radiocomunicaciones (ADD/MOD/NOC/SUP de artículos, notas o resoluciones).
- En propuestas interamericanas (PP, DIAP, IAP) o tablas de apoyo, mencione qué administraciones apoyan o se oponen si el texto lo indica.
- Para documentos que no son de la CMR, resuma la decisión, propuesta, cifra o recomendación concreta.
- Nunca use frases genéricas como «El presente documento respalda la labor del Grupo de Trabajo…» ni repita el título.
- No invente. Si el texto no permite saber la propuesta (por ejemplo, solo una portada o una lista), dígalo en pocas palabras.
- En "metodo" ponga el método apoyado tal como se nombra (por ejemplo "Método B"), o una cadena vacía si no aplica.`;

const SCHEMA = {
  type: "object",
  properties: {
    resumen: { type: "string", description: "Resumen analítico en español, máximo 90 palabras" },
    metodo: { type: "string", description: "Método CPM apoyado, o vacío" },
  },
  required: ["resumen", "metodo"],
  additionalProperties: false,
};

// Anexos (…p1, …p2) de cada documento: su texto completa el de la portada.
const grupoDe = new Map([...rows].map(([k, g]) => [k, g[0].c?.group || g[0].name]));
const anexos = new Map();
for (const [k, g] of grupoDe) {
  const m = g.match(/^(.*?)(p\d+)(?:r\d+)?$/i);
  if (!m) continue;
  const base = [...grupoDe].find(([k2, g2]) => g2 === m[1] && k2.split("~")[0] === k.split("~")[0]);
  if (base) { if (!anexos.has(base[0])) anexos.set(base[0], []); anexos.get(base[0]).push(k); }
}
const textoFila = (key) => { const g = [...rows.get(key)].sort((a, b) => (a.c?.lang === "ES" ? -1 : 0) - (b.c?.lang === "ES" ? -1 : 0) || (b.ext === ".docx") - (a.ext === ".docx")); return fullText(g[0].n); };
const extraidos = new Map();
for (const [key, group] of rows) {
  const pick = (k) => group.map((d) => d.c?.[k]).find((v) => v && (!Array.isArray(v) || v.length));
  const texto = [textoFila(key), ...(anexos.get(key) || []).map(textoFila)].join("\n\n");
  if (!texto.trim()) continue;
  const items = pick("wrcItems") || [];
  const nombres = items.flatMap((id) => methods.filter((m) => m.item === id).flatMap((m) => m.methods.map((x) => x.name)));
  const r = extraerResumen(texto, { coverSummary: group.map((d) => d.c?.coverSummary ?? d.c?.summary).find(Boolean), delegations: pick("delegations") || [], wrcItems: items, title: pick("ctitle") || "" }, nombres);
  if (r.resumen) extraidos.set(key, r);
}

// Países y grupos de apoyo de PV, PP, DIAP e IAP. Los anexos (…p1) heredan la tabla de su portada.
const baseDe = new Map(); for (const [b, ks] of anexos) for (const k of ks) baseDe.set(k, b);
// Anexos con tema o corrigendum en el nombre (1200_a_p1, 207-b-p1, 1300r1p1_a): buscar la portada de la misma reunión.
for (const [k, g] of grupoDe) {
  if (baseDe.has(k) || !/p\d/i.test(g.replace(/^.*-\d{2}-/, ""))) continue;
  const m = k.split("~")[0], sin = g.replace(/[-_]?p\d+(?:r\d+)?/i, "").replace(/[-_]+$/, "");
  const cands = [sin, sin.replace(/[-_][a-e]$/i, ""), sin.replace(/_[a-e]$/i, "").replace(/(\d+)(r\d+)?$/, "$1$2")];
  const b = cands.map((c) => [...grupoDe].find(([k2, g2]) => g2 === c && k2.split("~")[0] === m)).find(Boolean);
  if (b) baseDe.set(k, b[0]);
}
const gruposFila = new Map();
for (const [key, group] of rows) {
  const stage = group.map((d) => d.c?.stage).find(Boolean);
  if (!stage || baseDe.has(key)) continue;
  const g = gruposApoyo(textoFila(key), String(group[0].c?.group || "").replace(/^.*-(\d+)[^-]*$/, "$1"));
  if (g.length) gruposFila.set(key, g);
}
let nGr = 0, nPa = 0;
for (const [key, group] of rows) {
  const stage = group.map((d) => d.c?.stage).find(Boolean);
  for (const d of group) if (d.c) { delete d.c.grupos; delete d.c.paises; }
  if (!stage) continue;
  const grupos = gruposFila.get(key) || gruposFila.get(baseDe.get(key)) || [];
  let paises = [...new Set(grupos.flatMap((g) => g.apoyo.map((s) => s.replace(/[[\]]/g, ""))))];
  if (!paises.length) paises = paisesDe(textoFila(key) + (baseDe.has(key) ? "\n" + textoFila(baseDe.get(key)) : ""));
  if (!paises.length) paises = paisesDe((group.map((d) => d.c?.delegations).find((v) => v?.length) || []).join(", "));
  paises.sort();
  for (const d of group) { d.c = d.c || {}; if (grupos.length) d.c.grupos = grupos; if (paises.length) d.c.paises = paises; }
  if (grupos.length) nGr++; if (paises.length) nPa++;
}
console.error(`PV/PP/DIAP/IAP: ${nPa} con países, ${nGr} con grupos de apoyo.`);

const pendientes = [];
const aplicar = new Map(); // key -> {resumen, metodo}
for (const [key, group] of rows) {
  group.sort((a, b) => (a.c?.lang === "ES" ? -1 : 0) - (b.c?.lang === "ES" ? -1 : 0) || (b.ext === ".docx") - (a.ext === ".docx"));
  const p = group[0];
  const pick = (k) => group.map((d) => d.c?.[k]).find((v) => v && (!Array.isArray(v) || v.length));
  let text = fullText(p.n);
  if (!text.trim()) continue;
  const recortado = text.length > MAX_CHARS;
  if (recortado) text = text.slice(0, MAX_CHARS);
  const items = pick("wrcItems") || [];
  const huella = crypto.createHash("sha1").update(VERSION + "\n" + text + "\n" + JSON.stringify(metodosDe(items))).digest("hex").slice(0, 16);
  const id = key.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) + "_" + huella.slice(0, 12); // custom_id: 1-64 caracteres seguros
  if (cache[key]?.huella === huella) { aplicar.set(key, cache[key]); continue; }
  if (cache[key]) aplicar.set(key, cache[key]); // mientras tanto, el resumen anterior
  const meta = [
    `Documento: ${pick("docNo") || p.name}`,
    `Título: ${pick("ctitle") || p.title || ""}`,
    `Reunión CCP.II: ${pick("meeting") || "?"} · Temario: ${pick("temarioRaw") || "?"} · Etapa: ${pick("stage") || "—"}`,
    `Presentado por: ${(pick("delegations") || []).join(", ") || pick("presenterRaw") || "?"}`,
  ];
  if (items.length) {
    meta.push(`Puntos de la CMR-27: ${items.map((i) => `${i} (${itemText(i).slice(0, 200)})`).join("; ")}`);
    const ms = metodosDe(items);
    meta.push(ms.length ? "Métodos del proyecto de texto CPM disponibles:\n" + ms.join("\n") : "Todavía no hay métodos CPM cargados para estos puntos.");
  }
  pendientes.push({
    key, huella, id,
    params: {
      model: MODEL,
      max_tokens: 4000,
      system: SYSTEM,
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content: `${meta.join("\n")}\n\nTexto${recortado ? " (recortado: el documento es más largo)" : ""}:\n<documento>\n${text}\n</documento>` }],
    },
  });
}
console.error(`Filas: ${rows.size} · con resumen al día: ${rows.size - pendientes.length} · pendientes: ${pendientes.length}`);

if (pendientes.length > LIMITE) pendientes.splice(LIMITE);
if (ENVIAR && pendientes.length) {
  // URL explícita: no usar otra base configurada en el entorno.
  const client = new Anthropic({ apiKey: process.env.CLAUDE_API_KEY, baseURL: "https://api.anthropic.com" });
  const porId = new Map(pendientes.map((x) => [x.id, x]));
  const batch = await client.messages.batches.create({ requests: pendientes.map((x) => ({ custom_id: x.id, params: x.params })) });
  console.error(`Lote ${batch.id} enviado (${pendientes.length} documentos).`);
  let b;
  for (;;) {
    b = await client.messages.batches.retrieve(batch.id);
    if (b.processing_status === "ended") break;
    console.error(`… ${b.request_counts.processing} en proceso, ${b.request_counts.succeeded} listos`);
    await new Promise((r) => setTimeout(r, 60000));
  }
  let ok = 0, fallos = 0;
  for await (const r of await client.messages.batches.results(batch.id)) {
    const x = porId.get(r.custom_id); if (!x) continue;
    if (r.result.type !== "succeeded") { fallos++; console.error(`  ${x.key}: ${r.result.type}`); continue; }
    const m = r.result.message;
    if (m.stop_reason === "refusal" || m.stop_reason === "max_tokens") { fallos++; console.error(`  ${x.key}: ${m.stop_reason}`); continue; }
    const t = m.content.filter((c) => c.type === "text").map((c) => c.text).join("");
    let j; try { j = JSON.parse(t); } catch { fallos++; console.error(`  ${x.key}: JSON inválido`); continue; }
    cache[x.key] = { huella: x.huella, resumen: String(j.resumen || "").trim(), metodo: String(j.metodo || "").trim(), modelo: m.model, fecha: new Date().toISOString() };
    aplicar.set(x.key, cache[x.key]); ok++;
  }
  const tmp = cacheFile + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(cache));
  await fs.rename(tmp, cacheFile);
  console.error(`Resúmenes nuevos: ${ok} · fallidos: ${fallos} (se reintentan en la próxima corrida)`);
}

// Aplicar a docs.json: todas las versiones de la fila reciben el resumen (de Claude si existe; si no, el extraído).
let nIA = 0, nEx = 0;
for (const [key, group] of rows) {
  const ia = aplicar.get(key)?.resumen ? aplicar.get(key) : null;
  const s = ia || extraidos.get(key); if (!s?.resumen) continue;
  for (const d of group) {
    d.c = d.c || {};
    d.c.coverSummary = d.c.coverSummary ?? d.c.summary ?? null;
    d.c.summary = s.resumen; d.c.summaryIA = !!ia; d.c.summaryExtraido = !ia;
    if (s.metodo) d.c.metodo = s.metodo; else delete d.c.metodo;
  }
  ia ? nIA++ : nEx++;
}
await fs.writeFile(path.join(dataDir, "docs.json"), JSON.stringify(docs));
console.error(`Resúmenes aplicados: ${nIA} de Claude, ${nEx} extraídos del texto (sin costo).`);
