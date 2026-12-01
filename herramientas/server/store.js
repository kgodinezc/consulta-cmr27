// Índice local: caché de texto extraído por documento + índice de búsqueda en memoria (BM25).
import fs from "node:fs/promises";
import fss from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import MiniSearch from "minisearch";
import { extractFile, extractMeta, SUPPORTED, KNOWN_UNSUPPORTED } from "./extract.js";

const CACHE_VERSION = 1;

export function normalize(s) {
  return s.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

const TOKEN_RE = /[\p{L}\p{N}]+(?:[.\-\/][\p{L}\p{N}]+)*/gu;
export function tokenize(text) {
  const out = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    const t = m[0];
    out.push(t);
    if (/[.\-\/]/.test(t)) for (const p of t.split(/[.\-\/]/)) if (p) out.push(p);
  }
  return out;
}

const STOP = new Set(
  (
    "de la el los las y o en un una unos unas del al por para con sin que se su sus es son lo como mas " +
    "the of and or in on to a an for with by is are be as at from that this it its " +
    "le les des du et ou en un une pour par avec sur est"
  ).split(" ")
);
function processTerm(t) {
  const n = normalize(t);
  return n.length < 2 && !/\d/.test(n) ? null : STOP.has(n) ? null : n;
}

export class Store {
  constructor({ docsDir, indexDir, log }) {
    this.docsDir = docsDir;
    this.indexDir = indexDir;
    this.cacheDir = path.join(indexDir, "cache");
    this.catalogFile = path.join(indexDir, "catalogo.json");
    this.log = log;
    this.docs = new Map(); // relPath -> registro
    this.chunks = new Map(); // id -> { doc, unit, loc, text }
    this.nextDocNum = 1;
    this.mini = this.#newMini();
    this.status = { running: false, lastStart: null, lastEnd: null, processed: 0, pending: 0, current: null, lastErrors: [] };
  }

  #newMini() {
    return new MiniSearch({
      fields: ["text", "name"],
      idField: "id",
      tokenize,
      processTerm,
      searchOptions: { tokenize, processTerm },
    });
  }

  async load() {
    await fs.mkdir(this.cacheDir, { recursive: true });
    let catalog = { docs: [] };
    try {
      catalog = JSON.parse(await fs.readFile(this.catalogFile, "utf8"));
      if (catalog.version !== CACHE_VERSION) catalog = { docs: [] };
    } catch {}
    for (const d of catalog.docs) {
      this.docs.set(d.rel, d);
      this.nextDocNum = Math.max(this.nextDocNum, d.num + 1);
      if (d.error || !d.cache) continue;
      try {
        const units = JSON.parse(await fs.readFile(path.join(this.cacheDir, d.cache), "utf8"));
        this.#addUnits(d, units);
      } catch {
        d.mtime = 0; // forzar reextracción
      }
    }
    this.log(`Índice cargado: ${this.docs.size} documentos, ${this.chunks.size} fragmentos.`);
  }

  async #saveCatalog() {
    const tmp = this.catalogFile + ".tmp";
    await fs.writeFile(tmp, JSON.stringify({ version: CACHE_VERSION, docs: [...this.docs.values()] }));
    await fs.rename(tmp, this.catalogFile);
  }

  #addUnits(d, units) {
    const items = units.map((u) => {
      const id = `${d.num}:${u.unit}`;
      this.chunks.set(id, { doc: d.rel, unit: u.unit, loc: u.loc, text: u.text });
      return { id, text: u.text, name: d.name + " " + (d.title || "") };
    });
    d.units = units.length;
    this.mini.addAll(items);
  }

  #removeUnits(d) {
    // Las unidades pueden no ser consecutivas (p. ej. páginas sin texto), así que se buscan por prefijo.
    const pre = `${d.num}:`;
    for (const id of [...this.chunks.keys()]) {
      if (id.startsWith(pre)) {
        this.mini.discard(id);
        this.chunks.delete(id);
      }
    }
    d.units = 0;
  }

  async #walk(dir, out, skipped) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (e) {
      skipped.push({ rel: path.relative(this.docsDir, dir), error: e.message });
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith("~$") || e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await this.#walk(full, out, skipped);
      else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (SUPPORTED.has(ext)) out.push(full);
        else if (KNOWN_UNSUPPORTED.has(ext)) skipped.push({ rel: path.relative(this.docsDir, full), error: `formato ${ext} no soportado` });
      }
    }
  }

  /** Reindexación incremental: procesa solo archivos nuevos o modificados y elimina los borrados. */
  sync(opts = {}) {
    if (this.status.running) return this.syncPromise;
    this.status.running = true;
    this.syncPromise = this.#doSync(opts);
    return this.syncPromise;
  }

  async #doSync({ full = false } = {}) {
    const st = this.status;
    Object.assign(st, { running: true, lastStart: new Date().toISOString(), processed: 0, pending: 0, current: null, lastErrors: [], added: 0, updated: 0, removed: 0 });
    try {
      if (!fss.existsSync(this.docsDir)) throw new Error(`No existe la carpeta de documentos: ${this.docsDir}`);
      const files = [];
      const skipped = [];
      await this.#walk(this.docsDir, files, skipped);
      st.unsupported = skipped;
      const seen = new Set();
      const work = [];
      for (const file of files) {
        const rel = path.relative(this.docsDir, file);
        seen.add(rel);
        const stat = await fs.stat(file).catch(() => null);
        if (!stat) continue;
        const d = this.docs.get(rel);
        const transientError = d?.error && d.error !== "sin texto extraíble";
        if (!full && d && !transientError && d.mtime === stat.mtimeMs && d.size === stat.size) continue;
        work.push({ file, rel, stat });
      }
      // Documentos eliminados de la carpeta
      for (const [rel, d] of this.docs) {
        if (!seen.has(rel)) {
          this.#removeUnits(d);
          if (d.cache) await fs.rm(path.join(this.cacheDir, d.cache), { force: true });
          this.docs.delete(rel);
          st.removed++;
        }
      }
      st.pending = work.length;
      let sinceSave = 0;
      for (const w of work) {
        if (!w.stat) continue;
        st.current = w.rel;
        await this.#indexOne(w);
        st.processed++;
        st.pending--;
        if (++sinceSave >= 20) {
          await this.#saveCatalog();
          sinceSave = 0;
        }
        await new Promise((r) => setImmediate(r)); // ceder turno a las consultas
      }
      await this.#saveCatalog();
    } catch (e) {
      st.lastErrors.push({ rel: "(general)", error: e.message });
      this.log(`Error de sincronización: ${e.message}`);
    } finally {
      st.running = false;
      st.current = null;
      st.lastEnd = new Date().toISOString();
    }
    return st;
  }

  async #indexOne({ file, rel, stat }) {
    let d = this.docs.get(rel);
    const isNew = !d;
    if (!d) {
      d = { num: this.nextDocNum++, rel, name: path.basename(rel), ext: path.extname(rel).toLowerCase() };
      this.docs.set(rel, d);
    } else this.#removeUnits(d);
    d.cache = crypto.createHash("sha1").update(rel).digest("hex").slice(0, 20) + ".json";
    try {
      const { title, units, pages } = await extractFile(file);
      const meta = extractMeta(rel, units, title);
      Object.assign(d, meta, { pages: pages ?? null, mtime: stat.mtimeMs, size: stat.size, modified: new Date(stat.mtimeMs).toISOString(), indexedAt: new Date().toISOString(), error: null });
      await fs.writeFile(path.join(this.cacheDir, d.cache), JSON.stringify(units));
      this.#addUnits(d, units);
      if (!units.length) d.error = "sin texto extraíble";
      isNew ? this.status.added++ : this.status.updated++;
    } catch (e) {
      Object.assign(d, { mtime: stat.mtimeMs, size: stat.size, error: e.message, units: 0 });
      this.status.lastErrors.push({ rel, error: e.message });
      this.log(`No se pudo procesar ${rel}: ${e.message}`);
    }
  }

  docByNum(num) {
    for (const d of this.docs.values()) if (d.num === num) return d;
    return null;
  }

  #docFilter({ agenda, folder, type, group }) {
    const f = folder ? normalize(folder) : null;
    const g = group ? normalize(group).replace(/\s+/g, "") : null;
    return (d) => {
      if (!d) return false;
      if (agenda && !(d.agenda || []).includes(agenda)) return false;
      if (f && !normalize(d.rel).includes(f)) return false;
      if (type) {
        const map = { pdf: [".pdf"], word: [".docx", ".docm"], excel: [".xlsx", ".xlsm"] };
        if (!(map[type] || []).includes(d.ext)) return false;
      }
      if (g && !(d.groups || []).some((x) => normalize(x).replace(/\s+/g, "").includes(g))) return false;
      return true;
    };
  }

  search({ query, mode = "auto", limit = 10, perDoc = 3, ...filters }) {
    const docOk = this.#docFilter(filters);
    const filter = (r) => docOk(this.docs.get(this.chunks.get(r.id)?.doc));
    const terms = tokenize(query).map(processTerm).filter(Boolean);
    const phrases = [...query.matchAll(/"([^"]+)"/g)].map((m) => normalize(m[1]).replace(/\s+/g, " ").trim());
    if (mode === "frase" && !phrases.length) phrases.push(normalize(query).replace(/\s+/g, " ").trim());
    const prefix = (t) => t.length >= 5 && !/\d/.test(t);
    const run = (combineWith) =>
      this.mini.search(query, { combineWith, prefix, fuzzy: false, boost: { name: 2 }, filter });
    let used = mode === "alguna" ? "OR" : "AND";
    let res = run(used);
    if (!res.length && mode === "auto") {
      used = "OR";
      res = run("OR");
    }
    if (phrases.length) {
      res = res.filter((r) => {
        const t = normalize(this.chunks.get(r.id).text).replace(/\s+/g, " ");
        return phrases.every((p) => t.includes(p));
      });
    }
    const perDocCount = new Map();
    const hits = [];
    for (const r of res) {
      const c = this.chunks.get(r.id);
      const n = perDocCount.get(c.doc) || 0;
      if (n >= perDoc) continue;
      perDocCount.set(c.doc, n + 1);
      hits.push({ id: r.id, score: r.score, chunk: c, doc: this.docs.get(c.doc), snippet: snippet(c.text, phrases.length ? phrases : terms) });
      if (hits.length >= limit) break;
    }
    return { hits, total: res.length, combine: used, terms };
  }

  list({ limit = 50, offset = 0, text, ...filters }) {
    const ok = this.#docFilter(filters);
    const t = text ? normalize(text) : null;
    const all = [...this.docs.values()]
      .filter(ok)
      .filter((d) => !t || normalize(d.rel + " " + (d.title || "")).includes(t))
      .sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    return { total: all.length, docs: all.slice(offset, offset + limit) };
  }

  read(num, unit, context = 0) {
    const d = this.docByNum(num);
    if (!d) return null;
    const out = [];
    for (let u = Math.max(1, unit - context); u <= Math.min(d.units || 0, unit + context); u++) {
      const c = this.chunks.get(`${num}:${u}`);
      if (c) out.push(c);
    }
    return { doc: d, chunks: out };
  }
}

function snippet(text, terms, width = 320) {
  const norm = normalize(text);
  let pos = -1;
  for (const t of terms) {
    const i = norm.indexOf(t);
    if (i >= 0 && (pos < 0 || i < pos)) pos = i;
  }
  if (pos < 0) pos = 0;
  const start = Math.max(0, pos - width / 3);
  let s = text.slice(start, start + width).replace(/\s+/g, " ").trim();
  if (start > 0) s = "… " + s;
  if (start + width < text.length) s += " …";
  return s;
}
