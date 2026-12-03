// Resumen analítico sin costo: se arma con lo que el propio documento dice, sin IA.
// Busca, en este orden: la postura (punto de vista / propuesta preliminar), los métodos CPM que menciona,
// los cambios al RR (ADD/MOD/NOC/SUP), quién apoya u objeta en las tablas del GT-CMR, y el resumen ejecutivo útil.

// Frases de portada que no dicen nada del contenido.
const GENERICO = /(respalda|apoya|support[s]?|contribuye a) (la labor|el trabajo|the work|los preparativos|the [A-Z’'.\s]*(?:preparations|work))|se encuentra en el anexo|figura en el anexo|is (?:contained|included) in the annex|contiene (?:una|la) propuesta preliminar para el punto|contains (?:a|the) preliminary (?:view|proposal)|en el marco del punto 3\.1|under 3\.1 of the agenda|^\s*(proporcionar|to provide)( un| a)? (draft )?(punto de vista|preliminary view)|^\s*N\/?A\s*$|^\s*-+\s*$/i;
export const esGenerico = (s) => !s || s.trim().length < 25 || GENERICO.test(s);

const POSTURA = /^\|?\s*(?:PUNTOS? DE VISTA PRELIMINAR(?:ES)?|OPINI[ÓO]N(?:ES)? PRELIMINAR(?:ES)?|POSTURAS? PRELIMINAR(?:ES)?|PROPUESTAS? PRELIMINAR(?:ES)?|PRELIMINARY VIEWS?|PRELIMINARY PROPOSALS?|PROPOSALS?|PROPUESTAS?|[A-Z]{2,10} POSITION|POSICI[ÓO]N(?: DE [A-ZÁÉÍÓÚ ]+)?|PUNTO DE VISTA DE [A-ZÁÉÍÓÚ ]+)\s*:?\s*\|?\s*$/i;
const RUIDO = /(?:Support|Apoyo|SUPPORT\/APOYO)\s*\|?\s*(?:Total|TOTAL|Opposition|Oposici)|@|Coordinador|Coordinator|Relator|Rapporteur|Vicecoordinador|^\|?\s*\|?\s*$|^#Doc|Traducción no oficial/i;

function oraciones(t, max) {
  const limpio = t.replace(/\s*\|\s*/g, " ").replace(/\s+/g, " ").trim();
  if (limpio.length <= max) return limpio;
  const corte = limpio.slice(0, max);
  const p = Math.max(corte.lastIndexOf(". "), corte.lastIndexOf("; "));
  return (p > max * 0.5 ? corte.slice(0, p + 1) : corte.replace(/\s+\S*$/, "") + "…").trim();
}

// Texto de cada sección de postura. En las compilaciones del GT-CMR hay una por administración:
// "PUNTOS DE VISTA PRELIMINARES:" / "Brasil" / "Fuente: 6012" / texto…
const FIN_SECCION = /^\|?\s*(?:ANTECEDENTES|BACKGROUND|CUESTIONES|ISSUES|TEMAS|MOTIVOS|REASONS|RAZONES|ANEXO|ANNEX|_{5,})\b/i;
const TABLA_RR = /^(?:ADD|MOD|NOC|SUP)\s+[A-Z]{2,5}\/|Secci[oó]n IV|Section IV|Cuadro de atribuci|Tabla de atribuciones|Table of Frequency Allocations|^ART[IÍ]CULO\s+\d|^ARTICLE\s+\d|Regi[oó]n 1\s*\|?\s*Regi[oó]n 2|Region 1\s*\|?\s*Region 2/i;
function posturas(text) {
  const lines = text.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!POSTURA.test(lines[i]) || lines[i].length > 80) continue;
    let quien = "", buf = [];
    const cerrar = () => { const t = buf.join(" ").trim(); if (t.length > 20) out.push({ fuente: quien, texto: t }); buf = []; };
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j].replace(/^\|\s*|\s*\|$/g, "").trim();
      if (!l) continue;
      if (FIN_SECCION.test(l) || (POSTURA.test(lines[j]) && lines[j].length < 80) || TABLA_RR.test(l)) break;
      const f = l.match(/^(?:Fuentes?|Sources?)\s*:\s*(.*)$/i);
      if (f) { const n = f[1].replace(/\s*\d{3,}[a-z]?/g, "").replace(/[\s,y]+$/, "").trim(); if (n && !quien && !/\//.test(n) && n.length < 60) { cerrar(); quien = n; } continue; }
      if (l.length <= 40 && !/[.:;]$/.test(l) && /^[A-ZÁÉÍÓÚ]/.test(l) && !/\d{3}/.test(l)) { cerrar(); quien = l; continue; }
      if (RUIDO.test(l)) continue;
      if (buf.join(" ").length < 700) buf.push(l);
    }
    cerrar();
    i += 1;
  }
  return out;
}

// Métodos mencionados (A, B, C1…), marcando si el texto los apoya.
function metodos(text) {
  const vistos = new Map();
  const re = /(M[ée]todos?|Methods?|Sub-?opci[oó]n(?:es)?|Opci[oó]n(?:es)?|Sub-?options?|Options?)\s+(\d?[A-Z]\d?(?:\s*(?:,|y|and|o|or)\s*\d?[A-Z]\d?)*)\b/g;
  for (const m of text.matchAll(re)) {
    const ctx = text.slice(Math.max(0, m.index - 160), m.index + 120).toLowerCase();
    const apoya = /(apoy|respald|favor|prefer|support|endors|propone|propose|está de acuerdo|agree)/.test(ctx);
    const opone = /(se opone|oppos|no apoy|not support|rechaz)/.test(ctx);
    for (const x of m[2].split(/\s*(?:,|y|and|o|or)\s*/)) {
      if (!/^\d?[A-Z]\d?$/.test(x)) continue;
      const k = (/^M/i.test(m[1]) ? "Método " : "Opción ") + x;
      const prev = vistos.get(k) || { apoya: false, opone: false, n: 0 };
      vistos.set(k, { apoya: prev.apoya || (apoya && !opone), opone: prev.opone || opone, n: prev.n + 1 });
    }
  }
  return vistos;
}

// Cambios al RR: "MOD DIAP/1.9/1 ↵ APPENDIX 26", "| MOD APPENDIX 26 |", "ADD 5.A11", "SUP RESOLUCIÓN 411 (CMR-23)".
function cambios(text) {
  const out = new Set();
  const norm = (s) => s.replace(/\s+/g, " ").replace(/APPENDIX/i, "Apéndice").replace(/ARTICLE/i, "Artículo").replace(/RESOLUTION/i, "Resolución").replace(/\(REV\.?\s*WRC-(\d+)\)/i, "(Rev.CMR-$1)").replace(/WRC-/g, "CMR-").trim();
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/^\|\s*/, "");
    let m = l.match(/^(ADD|MOD|NOC|SUP)\s+(?:[A-Z]{2,5}\/[\d.]+\/\d+|[A-Z]{2,3}\/\d+\/\d+)\s*\|?\s*$/);
    if (m) { const sig = (lines[i + 1] || "").replace(/\|/g, " ").trim(); if (sig && sig.length < 90) out.add(m[1] + " " + norm(sig.replace(/\s*\(.*?\)\s*$/, (x) => (/CMR|WRC/i.test(x) ? x : "")))); continue; }
    for (const t of l.matchAll(/\b(ADD|MOD|NOC|SUP)\s+((?:Art[ií]culos?|ARTICLES?|Ap[ée]ndices?|APPENDI(?:X|CES)|Resoluci[oó]n|RESOLUTION|RESOLUCIÓN|RES\.?|NUEVA RES|NEW RES)\s*(?:\[[^\]]{1,40}\]|[\w.\-]+)(?:\s*\((?:Rev\.)?\s*(?:CMR|WRC)-\d+\))?|\d{1,2}\.[\dA-Z]+[A-Z]?|\d{1,2}\/\d+(?:\.\d+)*)/g)) out.add(t[1] + " " + norm(t[2]));
  }
  return [...out];
}

// Tablas del GT-CMR: "| MOD APPENDIX 26 | DMA, GRD, USA | 3 |" -> administraciones que apoyan / se oponen.
function apoyos(text) {
  const apoyo = new Set(), oposicion = new Set();
  const cab = text.match(/#Doc[^\n]*/);
  if (!cab) return null;
  const cols = cab[0].split("|").map((x) => x.trim().toLowerCase());
  const iA = cols.findIndex((x) => /apoyo|support/.test(x)), iO = cols.findIndex((x) => /oposici|opposition/.test(x));
  for (const l of text.split("\n")) {
    if (!/\b(ADD|MOD|NOC|SUP)\b/.test(l)) continue;
    const c = l.split("|").map((x) => x.trim());
    const off = c.length - cols.length; // filas de continuación pierden la primera columna
    const tomar = (i, set) => { if (i < 0) return; const v = c[i + Math.min(0, off)] || ""; for (const a of v.split(/\s*,\s*/)) if (/^[A-Z]{3}$/.test(a)) set.add(a); };
    tomar(iA, apoyo); tomar(iO, oposicion);
  }
  return apoyo.size || oposicion.size ? { apoyo: [...apoyo], oposicion: [...oposicion] } : null;
}

// Frases donde el documento dice lo que propone, apoya o rechaza.
const VERBO = /\b(propone[n]?|proponemos|se propone|adopta|apoya[n]?|apoyamos|respalda[n]?|recomienda[n]?|prefiere[n]?|se opone[n]?|no apoya|considera[n]? (?:que|necesario)|está[n]? a favor|propos(?:e|es|al adopts)|adopts|supports?|recommends?|prefers?|opposes?|does not support|is of the view|favou?rs?)\b/i;
const ORDEN_DIA = /^\s*\[?(?:Agenda item|Punto(?: \d+\.\d+)? de(?:l| la) orden del día|\d{1,2}\.\d{1,2})\b.{0,40}\b(to consider|considerar|examinar|to examine)/i;
function frasesClave(text) {
  const lines = text.split("\n");
  const out = []; const vistos = new Set();
  let fuente = "";
  for (const raw of lines) {
    const l = raw.replace(/\s*\|\s*/g, " ").trim();
    const f = l.match(/^(?:Fuentes?|Sources?)\s*:\s*([^0-9|]+)/i); if (f) { fuente = /\//.test(f[1]) ? "" : f[1].replace(/[\s,y]+$/, "").trim(); continue; }
    if (l.length < 40 || RUIDO.test(l) || ORDEN_DIA.test(l)) continue;
    for (const o of l.split(/(?<=[.;])\s+(?=[A-ZÁÉÍÓÚ¿(])/)) {
      if (o.length < 40 || o.length > 420 || !VERBO.test(o) || esGenerico(o) || /invites?|invita a|resuelve|resolves|Resolution \d+ .{0,30}invit/i.test(o)) continue;
      const k = o.slice(0, 60); if (vistos.has(k)) continue; vistos.add(k);
      out.push({ fuente, texto: o });
      if (out.length >= 4) return out;
    }
  }
  return out;
}

function resumenEjecutivo(text) {
  const m = text.match(/(?:Resumen ejecutivo|Executive Summary)\s*:?\s*\|?\s*\n([\s\S]{20,1200}?)(?:\n\s*\n|\n[A-ZÁÉÍÓÚ ]{6,}\s*:?\s*\n|$)/i);
  return m ? m[1].replace(/\s*\|\s*/g, " ").trim() : "";
}

/**
 * @param {string} text   texto del documento (y de sus anexos)
 * @param {object} meta   { coverSummary, delegations[], wrcItems[], stage, title }
 * @param {string[]} metodosCpm nombres de los métodos CPM del punto ("Método A", …)
 * @returns {{resumen: string, metodo: string}}
 */
export function extraerResumen(text, meta = {}, metodosCpm = []) {
  const partes = [];
  const quien = (meta.delegations || []).filter((x) => !/Coordinaci|Relator/i.test(x)).join(", ");

  // 1) Postura o propuesta
  const ps = posturas(text);
  if (ps.length) {
    const lista = ps.slice(0, 4).map((p) => (ps.length > 1 && p.fuente ? p.fuente + ": " : "") + oraciones(p.texto, ps.length > 1 ? 150 : 330));
    partes.push((quien && ps.length === 1 ? quien + ": " : "") + lista.join(" · ") + (ps.length > 4 ? ` (y ${ps.length - 4} posturas más)` : ""));
  }

  // 1b) Frases de propuesta o apoyo
  if (!ps.length) {
    const fs = frasesClave(text);
    if (fs.length) {
      const fuentes = new Set(fs.map((x) => x.fuente).filter(Boolean));
      partes.push(fs.slice(0, 3).map((x) => (fuentes.size > 1 && x.fuente ? x.fuente + ": " : "") + oraciones(x.texto, 240)).join(" "));
    }
  }

  // 2) Métodos
  const ms = metodos(text);
  let metodo = "";
  if (ms.size) {
    const conocidos = [...ms.keys()].filter((k) => !metodosCpm.length || metodosCpm.includes(k) || k.startsWith("Opción"));
    const apoyados = conocidos.filter((k) => ms.get(k).apoya);
    if (apoyados.length) { metodo = apoyados.join(", "); partes.push("Apoya " + apoyados.join(" y ") + "."); }
    else if (conocidos.length) partes.push("Menciona " + conocidos.slice(0, 4).join(", ") + ".");
  }

  // 3) Cambios al RR
  const cs = cambios(text);
  if (cs.length) partes.push("Cambios al RR: " + cs.slice(0, 6).join("; ") + (cs.length > 6 ? ` y ${cs.length - 6} más` : "") + ".");

  // 4) Apoyos en tablas del GT-CMR
  const ap = apoyos(text);
  if (ap) partes.push((ap.apoyo.length ? "Apoyo: " + ap.apoyo.join(", ") + "." : "") + (ap.oposicion.length ? " Oposición: " + ap.oposicion.join(", ") + "." : ""));

  // 5) Resumen ejecutivo o de portada, si dice algo concreto
  const ej = resumenEjecutivo(text);
  const portada = !esGenerico(ej) ? ej : !esGenerico(meta.coverSummary) ? meta.coverSummary : "";
  if (portada && (!ps.length || partes.join(" ").length < 200)) partes.unshift(oraciones(portada, ps.length ? 220 : 380));

  // 6) Último recurso: primer párrafo con contenido después de la portada
  if (!partes.length) {
    const cuerpo = text.split("\n").filter((l) => (l.match(/\|/g) || []).length < 3 && (l.match(/[A-ZÁÉÍÓÚ]/g) || []).length < l.length * 0.4).map((l) => l.replace(/\|/g, " ").trim())
      .filter((l) => l.length > 80 && !RUIDO.test(l) && !ORDEN_DIA.test(l) && !esGenerico(l) && !TABLA_RR.test(l) && !/^(?:Recomendar al Consejo|to recommend to the (?:ITU )?Council)/i.test(l) && !/REUNIÓN DEL COMITÉ|MEETING OF PERMANENT|OEA\/Ser|Punto del temario|Item on the Agenda|Documento presentado|Document submitted/i.test(l));
    if (cuerpo[0]) partes.push(oraciones(cuerpo[0], 330));
  }

  // 7) Si el texto no dice nada utilizable, al menos quién presenta qué (sin frases de relleno).
  if (!partes.length && meta.title) partes.push(`${quien || "Documento"}${(meta.wrcItems || []).length ? " · punto " + meta.wrcItems.join(", ") : ""}: ${meta.title.replace(/\s+/g, " ").trim()}.`);

  const vistas = new Set();
  let resumen = partes.filter(Boolean).join(" ").split(/(?<=[.;])\s+/).filter((o) => { const k = o.trim().slice(0, 80); if (vistas.has(k)) return false; vistas.add(k); return true; }).join(" ").replace(/\s+/g, " ").trim();
  if (resumen.length > 700) resumen = oraciones(resumen, 700);
  return { resumen, metodo };
}

// ---------- Países y grupos de apoyo (PV, PP, DIAP, IAP) ----------
// Siglas CITEL/UIT de los Estados Miembros de la CITEL.
export const SIGLAS = {
  ATG: "Antigua y Barbuda", ARG: "Argentina", BAH: "Bahamas", BRB: "Barbados", BLZ: "Belice", BOL: "Bolivia", B: "Brasil",
  CAN: "Canadá", CHL: "Chile", CLM: "Colombia", CTR: "Costa Rica", CUB: "Cuba", DMA: "Dominica", EQA: "Ecuador",
  SLV: "El Salvador", USA: "Estados Unidos", GRD: "Granada", GTM: "Guatemala", GUY: "Guyana", HTI: "Haití", HND: "Honduras",
  JMC: "Jamaica", MEX: "México", NCG: "Nicaragua", PNR: "Panamá", PRG: "Paraguay", PRU: "Perú", DOM: "República Dominicana",
  KNA: "San Cristóbal y Nieves", LCA: "Santa Lucía", VCT: "San Vicente y las Granadinas", SUR: "Surinam",
  TRD: "Trinidad y Tobago", URG: "Uruguay", VEN: "Venezuela",
};
const ALIAS = { GRA: "GRD", COL: "CLM", BRA: "B", URY: "URG", JAM: "JMC", PAN: "PNR", PER: "PRU", ECU: "EQA", PRY: "PRG", GTM: "GTM", DMN: "DMA" };
const L = "(?<!\\p{L})", R = "(?!\\p{L})";
const NOMBRES = [
  ["ATG", "antigua"], ["ARG", "argentin\\p{L}*"], ["BAH", "bahamas"], ["BRB", "barbados"], ["BLZ", "beli[cz]e"], ["BOL", "bolivia"],
  ["B", "bra[sz]il"], ["CAN", "canad[aá]"], ["CHL", "chile"], ["CLM", "colombia"], ["CTR", "costa rica"], ["CUB", "cuba"],
  ["DOM", "rep[uú]blica dominicana|dominican republic"], ["DMA", "dominica"], ["EQA", "ecuador"], ["SLV", "el salvador"],
  ["USA", "estados unidos|united states|ee\\.?\\s?uu\\.?"], ["GRD", "grenada|granada"], ["GTM", "guatemala"], ["GUY", "guyana"],
  ["HTI", "hait[ií]"], ["HND", "honduras"], ["JMC", "jamaica"], ["MEX", "m[eé]xico"], ["NCG", "nicaragua"], ["PNR", "panam[aá]"],
  ["PRG", "paraguay"], ["PRU", "per[uú]"], ["KNA", "saint kitts|san crist[oó]bal"], ["LCA", "saint lucia|santa luc[ií]a"],
  ["VCT", "saint vincent|san vicente"], ["SUR", "surinam[e]?"], ["TRD", "trinidad"], ["URG", "uruguay"], ["VEN", "venezuela"],
].map(([s, re]) => [s, new RegExp(L + "(?:" + re + ")" + R, "iu")]);
const ordenSiglas = (a) => [...new Set(a)].sort((x, y) => x.replace(/[[\]]/g, "").localeCompare(y.replace(/[[\]]/g, "")));

// "CAN, DMA, USA[TRD]" → ["CAN","DMA","USA","[TRD]"] (entre corchetes: apoyo por confirmar)
export function siglasDe(celda) {
  const out = [];
  for (const m of String(celda || "").matchAll(/(\[?)\s*([A-Z]{1,3})\s*(\]?)/g)) {
    const s = ALIAS[m[2]] || m[2];
    if (!SIGLAS[s]) continue;
    out.push(m[1] || m[3] ? "[" + s + "]" : s);
  }
  return [...new Set(out)];
}

// Tablas "#Doc | Punto | No. | PP | Apoyo | Total | Oposición | Total": un grupo por propuesta (#Doc) y por conjunto de apoyos.
export function gruposApoyo(text, idBase = "") {
  const grupos = new Map();
  let cols = null, iA = -1, iO = -1, iN = -1, iC = -1, ultimo = "";
  for (const raw of String(text || "").split("\n")) {
    const l = raw.trim();
    if (/#Doc/i.test(l) && /\|/.test(l)) {
      cols = l.split("|").map((x) => x.trim().toLowerCase());
      iA = cols.findIndex((x) => /apoyo|support/.test(x)); iO = cols.findIndex((x) => /oposici|opposition/.test(x));
      iN = cols.findIndex((x) => /^(no|nro|n[º°o])\.?$/.test(x)); iC = cols.findIndex((x) => /^(pp|diap|iap|pv)\b|propuesta|proposal/.test(x));
      if (iA < 0 || iN < 0) cols = null;
      continue;
    }
    if (!cols) continue;
    if (!l.includes("|")) { if (/^_{5,}|^ANEXO|^ANNEX/i.test(l)) cols = null; else if (/^\d{1,4}(?:\.\d{1,2})?[A-Za-z]?$/.test(l)) ultimo = l; continue; }
    const c = l.split("|").map((x) => x.trim());
    const off = Math.min(0, c.length - cols.length);
    const get = (i) => (i < 0 ? "" : c[i + off] || "");
    if (!/^\d{1,3}$/.test(get(iN))) continue;
    const id = (off < 0 ? "" : c[0]) || ultimo || idBase;
    ultimo = id;
    const apoyo = ordenSiglas(siglasDe(get(iA))), oposicion = iO >= 0 ? ordenSiglas(siglasDe(get(iO))) : [];
    if (!apoyo.length && !oposicion.length) continue;
    const k = id + "|" + apoyo.join(",") + "|" + oposicion.join(",");
    if (!grupos.has(k)) grupos.set(k, { id, apoyo, oposicion, cambios: [] });
    const cambio = get(iC).replace(/\s+/g, " ").slice(0, 90);
    const g = grupos.get(k);
    if (cambio && g.cambios.length < 12 && !g.cambios.includes(cambio)) g.cambios.push(cambio);
  }
  return [...grupos.values()];
}

// Países que aparecen en un PV: líneas «Fuente: CAN 6468; DMA 6482r1» y administraciones nombradas en los puntos de vista.
export function paisesDe(text) {
  const out = new Set();
  const lines = String(text || "").split("\n");
  let i0 = lines.findIndex((l) => POSTURA.test(l.trim()));
  if (i0 < 0) i0 = Math.max(0, lines.findIndex((l) => /^\|?\s*(Antecedentes|Background)/i.test(l.trim())));
  for (const l of lines) {
    const f = l.match(/^\|?\s*(?:Fuentes?|Sources?)\s*:\s*(.*)$/i);
    if (f) for (const m of f[1].matchAll(/\b([A-Z]{1,3})\s*\d{3,4}/g)) { const s = ALIAS[m[1]] || m[1]; if (SIGLAS[s]) out.add(s); }
  }
  for (const l of lines.slice(i0)) {
    if (RUIDO.test(l) || /^\|?\s*(?:Fuentes?|Sources?)\s*:/i.test(l.trim())) continue;
    for (const [s, re] of NOMBRES) if (re.test(l)) out.add(s);
  }
  return ordenSiglas(out);
}
