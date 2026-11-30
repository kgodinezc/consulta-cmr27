// Extracción de texto por unidad citable: página (PDF), sección (Word) u hoja/filas (Excel).
import fs from "node:fs/promises";
import path from "node:path";

export const SUPPORTED = new Set([".pdf", ".docx", ".docm", ".xlsx", ".xlsm"]);
export const KNOWN_UNSUPPORTED = new Set([".doc", ".xls", ".ppt", ".pptx", ".rtf"]);

const WORD_SECTION_CHARS = 3000;
const EXCEL_ROWS_PER_UNIT = 40;

let pdfjsPromise;
function loadPdfjs() {
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
}

function clean(s) {
  return s.replace(/ /g, " ").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

async function extractPdf(file) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await fs.readFile(file));
  const doc = await pdfjs.getDocument({
    data,
    verbosity: 0,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
  }).promise;
  const units = [];
  let title = "";
  try {
    const meta = await doc.getMetadata();
    title = (meta?.info?.Title || "").trim();
  } catch {}
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let out = "";
    for (const it of tc.items) {
      if (typeof it.str !== "string") continue;
      out += it.str;
      out += it.hasEOL ? "\n" : it.str.endsWith(" ") ? "" : " ";
    }
    page.cleanup();
    const text = clean(out);
    if (text) units.push({ unit: i, loc: `página ${i}`, text });
  }
  const numPages = doc.numPages;
  await doc.destroy();
  return { title, units, pages: numPages };
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

async function extractWord(file) {
  const mammoth = (await import("mammoth")).default;
  const { value: html } = await mammoth.convertToHtml({ path: file });
  // Convertir HTML a bloques (encabezados, párrafos, filas de tabla).
  const blocks = [];
  const re = /<(h[1-6]|p|li|tr)\b[^>]*>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[1];
    let inner = m[2];
    if (tag === "tr") inner = inner.replace(/<\/t[dh]>/g, " | ");
    const text = clean(decodeEntities(inner.replace(/<[^>]+>/g, " ")));
    if (!text) continue;
    blocks.push({ heading: /^h[1-6]$/.test(tag), text });
  }
  const units = [];
  let heading = "";
  let buf = [];
  let size = 0;
  let sectionHeading = "";
  const flush = () => {
    if (!buf.length) return;
    const n = units.length + 1;
    units.push({
      unit: n,
      loc: sectionHeading ? `sección ${n} («${sectionHeading.slice(0, 90)}»)` : `sección ${n}`,
      text: buf.join("\n"),
    });
    buf = [];
    size = 0;
  };
  for (const b of blocks) {
    if (b.heading) {
      if (size > WORD_SECTION_CHARS / 3) flush();
      heading = b.text;
    }
    if (!buf.length) sectionHeading = heading;
    buf.push(b.text);
    size += b.text.length;
    if (size >= WORD_SECTION_CHARS) flush();
  }
  flush();
  const title = blocks.find((b) => b.text.length > 8)?.text.slice(0, 200) || "";
  return { title, units };
}

function cellText(v) {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join("");
    if ("result" in v) return cellText(v.result);
    if ("text" in v) return String(v.text);
    if ("error" in v) return "";
    return "";
  }
  return String(v);
}

async function extractExcel(file) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const units = [];
  wb.eachSheet((ws) => {
    let rows = [];
    let first = 0;
    let last = 0;
    const flush = () => {
      if (!rows.length) return;
      units.push({
        unit: units.length + 1,
        loc: `hoja «${ws.name}», filas ${first}–${last}`,
        text: rows.join("\n"),
      });
      rows = [];
    };
    ws.eachRow({ includeEmpty: false }, (row, rn) => {
      const vals = [];
      row.eachCell({ includeEmpty: false }, (c) => {
        const t = clean(cellText(c.value));
        if (t) vals.push(t);
      });
      if (!vals.length) return;
      if (!rows.length) first = rn;
      last = rn;
      rows.push(vals.join(" | "));
      if (rows.length >= EXCEL_ROWS_PER_UNIT) flush();
    });
    flush();
  });
  return { title: "", units };
}

export async function extractFile(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".pdf") return extractPdf(file);
  if (ext === ".docx" || ext === ".docm") return extractWord(file);
  if (ext === ".xlsx" || ext === ".xlsm") return extractExcel(file);
  throw new Error(`Formato no soportado: ${ext}`);
}

// ---------- Metadatos ----------

const AGENDA_RE =
  /\b(?:agenda\s+items?|AI|WRC-27\s+AI|puntos?\s+(?:\d+\s+)?(?:del\s+orden\s+del\s+d[ií]a|de\s+(?:la\s+)?agenda)(?:\s+de\s+la\s+CMR-27)?|points?\s+(?:de\s+l['’]ordre\s+du\s+jour)|PA|OdD)\s*(\d{1,2}\.\d{1,2})\b/gi;
const PATH_AGENDA_RE = /(?:^|[^\d.])((?:1|7|9|10)\.\d{1,2})(?![\d.])/g;
const GROUP_RES = [
  [/\bWP\s?-?([1-7][A-F])\b/gi, (m) => `GT ${m[1].toUpperCase()}`],
  [/\bGT\s?-?([1-7][A-F])\b/gi, (m) => `GT ${m[1].toUpperCase()}`],
  [/\bTG\s?([1-7]\/\d)\b/gi, (m) => `GTT ${m[1]}`],
  [/\bCPM\s?-?2?7?\b/gi, () => "CPM"],
  [/\bCCP\.?\s?II\b/gi, () => "CCP.II"],
  [/\bRPC\b/g, () => "RPC"],
];

export function extractMeta(relPath, units, title) {
  const agenda = new Set();
  for (const m of relPath.matchAll(PATH_AGENDA_RE)) agenda.add(m[1]);
  const head = units.map((u) => u.text).join("\n").slice(0, 200000);
  for (const m of head.matchAll(AGENDA_RE)) agenda.add(m[1]);
  const groups = new Set();
  const hay = relPath + "\n" + head.slice(0, 20000);
  for (const [re, fmt] of GROUP_RES) for (const m of hay.matchAll(re)) groups.add(fmt(m));
  const sortNum = (a, b) => {
    const [a1, a2] = a.split(".").map(Number);
    const [b1, b2] = b.split(".").map(Number);
    return a1 - b1 || a2 - b2;
  };
  const valid = (a) => { const [x, y] = a.split(".").map(Number); return (x === 1 && y >= 1 && y <= 19) || (x === 9 && y >= 1 && y <= 3); };
  return {
    title: title || "",
    agenda: [...agenda].filter(valid).sort(sortNum),
    groups: [...groups].sort(),
  };
}
