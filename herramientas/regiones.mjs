// Posiciones preliminares de otras regiones (APT, CEPT) por punto de la CMR-27, extraídas de los documentos
// informativos que esas organizaciones presentan al CCP.II. Se toma la presentación más reciente de cada región.
// Uso: node regiones.mjs <salida>   (lee salida/data/docs.json y los fragmentos; escribe salida/data/regiones.json)
import fs from "node:fs/promises";
import path from "node:path";

const outDir = process.argv[2];
const dataDir = path.join(outDir, "data");
const docs = JSON.parse(await fs.readFile(path.join(dataDir, "docs.json"), "utf8"));
const manifest = JSON.parse(await fs.readFile(path.join(dataDir, "manifest.json"), "utf8"));
const units = new Map();
for (const s of manifest.shards) for (const [n, u, , t] of JSON.parse(await fs.readFile(path.join(outDir, s), "utf8"))) {
  if (!units.has(n)) units.set(n, []);
  units.get(n).push([u, t]);
}
const texto = (n) => (units.get(n) || []).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join("\n");

const limpiar = (s) => s.replace(/\s+/g, " ")
  .replace(/(\w) - (\w)/g, "$1-$2").replace(/(\d) \. (\d)/g, "$1.$2").replace(/(\d) \/ (\d)/g, "$1/$2")
  .replace(/\s+([.,;:)])/g, "$1").replace(/\(\s+/g, "(").replace(/([a-z])\s+'\s*s\b/g, "$1's").trim();
// Junta líneas cortadas en viñetas («•», «–», «-»).
function vinetas(lines) {
  const out = [];
  for (const raw of lines) {
    const l = raw.trim(); if (!l) continue;
    const m = l.match(/^([•–▪●-])\s*(.*)$/);
    if (m) out.push({ nivel: m[1] === "–" || m[1] === "-" ? 2 : 1, t: m[2] });
    else if (out.length) out[out.length - 1].t += " " + l;
    else out.push({ nivel: 0, t: l });
  }
  return out.map((x) => ({ ...x, t: limpiar(x.t) })).filter((x) => x.t.length > 2);
}
const normItem = (s) => s.replace(/\s+/g, "").replace(/\.$/, "");

// APT: cada diapositiva termina con «Agenda Item X (n)» y el número de página.
function apt(t) {
  const lines = t.split("\n"); const out = new Map(); let seg = [];
  for (const raw of lines) {
    const l = raw.trim();
    const m = l.match(/^Agenda Item\s+(\d{1,2}(?:\s*\.\s*\d{1,2})?)\s*(?:\(\s*(\d+)\s*\))?\s*(?:\(from[^)]*\))?\s*$/i);
    if (!m) { seg.push(l); continue; }
    const i = seg.findIndex((x) => /Preliminary Views? of APT/i.test(x));
    if (i >= 0) {
      const id = normItem(m[1]);
      const cuerpo = seg.slice(i + 1).filter((x) => !/^DG Chair\b|^\d{1,3}$|^Preliminary Views? of APT/i.test(x));
      if (!out.has(id)) out.set(id, []);
      out.get(id).push({ sub: "", puntos: vinetas(cuerpo) });
    }
    seg = [];
  }
  return out;
}
// CEPT: cada página empieza con «WRC-27 agenda item X (n/m)» y termina con «Page N».
function cept(t) {
  const lines = t.split("\n"); const out = new Map(); let cur = null;
  const cerrar = () => { if (cur) { if (!out.has(cur.id)) out.set(cur.id, []); out.get(cur.id).push({ sub: cur.sub, puntos: vinetas(cur.lines) }); cur = null; } };
  for (const raw of lines) {
    const l = raw.trim();
    const m = l.match(/^WRC\s*-\s*27 agenda item\s+(\d{1,2}(?:\s*\.\s*\d{1,2})?)\s*(.*)$/i);
    if (m) { cerrar(); let sub = limpiar(m[2]).replace(/^\(\s*\d+\s*\/\s*\d+\s*\)$/, "").replace(/^,\s*/, "").replace(/^\(\s*(.*?)\s*\)$/, "$1"); cur = { id: normItem(m[1]), sub, lines: [] }; continue; }
    if (!cur) continue;
    if (/^Page \d+\s*$/i.test(l)) { cerrar(); continue; }
    cur.lines.push(l);
  }
  cerrar();
  return out;
}

const REGIONES = [
  { region: "APT", nombre: "Telecomunidad Asia-Pacífico", re: /Asia-?Pacific Telecommunity|\(APT\)/i, parse: apt },
  { region: "CEPT", nombre: "Conferencia Europea de Administraciones de Correos y Telecomunicaciones", re: /CEPT/i, parse: cept },
];
const res = { fuentes: [], items: {} };
for (const R of REGIONES) {
  // Documentos de la región en la sección CCP.II; el más reciente con posiciones por punto.
  const grupos = new Map();
  for (const d of docs) {
    const c = d.c || {}; if (d.section !== "Reuniones del CCP.II" || !c.group) continue;
    const base = c.group.replace(/p\d+$/i, "");
    if (!R.re.test((c.ctitle || "") + " " + (c.presenterRaw || "")) && !grupos.has(base)) continue;
    if (!grupos.has(base)) grupos.set(base, { meeting: c.meeting, docNo: c.docNo, base, docs: [] });
  }
  for (const d of docs) { const g = d.c?.group && grupos.get(d.c.group.replace(/p\d+$/i, "")); if (g) g.docs.push(d); }
  const orden = [...grupos.values()].sort((a, b) => (b.meeting || 0) - (a.meeting || 0) || b.base.localeCompare(a.base));
  for (const g of orden) {
    const items = new Map();
    for (const d of g.docs) for (const [id, partes] of R.parse(texto(d.n))) if (!items.has(id) || partes.reduce((s, p) => s + p.puntos.length, 0) > items.get(id).reduce((s, p) => s + p.puntos.length, 0)) items.set(id, partes);
    if (items.size < 3) continue;
    const fecha = (g.docs.map((d) => texto(d.n).match(/Updated on [^\n]+|\b\d{1,2} \w+ 20\d\d\b/)?.[0]).find(Boolean) || "").trim();
    const principal = g.docs.find((d) => !/p\d+$/i.test(d.c.group)) || g.docs[0];
    res.fuentes.push({ region: R.region, nombre: R.nombre, docNo: g.docNo, meeting: g.meeting, fecha, n: principal.n, anexo: g.docs.find((d) => /p\d+$/i.test(d.c.group))?.n || null, puntos: items.size });
    for (const [id, partes] of items) (res.items[id] ||= []).push({ region: R.region, partes });
    break;
  }
}
await fs.writeFile(path.join(dataDir, "regiones.json"), JSON.stringify(res));
console.error("Regiones: " + res.fuentes.map((f) => `${f.region} ${f.docNo} (R${f.meeting}, ${f.puntos} puntos)`).join(" · "));
