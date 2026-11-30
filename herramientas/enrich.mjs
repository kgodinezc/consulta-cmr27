// Metadatos específicos de documentos CITEL (CCP.II) y textos CPM de la UIT.

const COUNTRIES = [
  ["Antigua y Barbuda", /antigua/i], ["Argentina", /argentin/i], ["Bahamas", /bahamas/i], ["Barbados", /barbados/i],
  ["Belice", /beli[cz]e/i], ["Bolivia", /bolivia/i], ["Brasil", /bra[sz]il/i], ["Canadá", /canad/i], ["Chile", /\bchile\b/i],
  ["Colombia", /colombia/i], ["Costa Rica", /costa rica/i], ["Cuba", /\bcuba\b/i], ["Dominica", /\bdominica\b(?!n)/i],
  ["Ecuador", /ecuador/i], ["El Salvador", /el salvador/i], ["Estados Unidos", /estados unidos|united states|\bUSA\b|\bEE\.?UU/i],
  ["Granada", /\bgrenada\b|\bgranada\b/i], ["Guatemala", /guatemala/i], ["Guyana", /guyana/i], ["Haití", /hait[ií]/i],
  ["Honduras", /honduras/i], ["Jamaica", /jamaica/i], ["México", /m[eé]xico|mexican/i], ["Nicaragua", /nicaragua/i],
  ["Panamá", /panam[aá]/i], ["Paraguay", /paraguay/i], ["Perú", /per[uú]\b/i], ["República Dominicana", /rep[uú]blica dominicana|dominican republic/i],
  ["San Cristóbal y Nieves", /kitts|crist[oó]bal/i], ["Santa Lucía", /saint lucia|santa luc[ií]a/i],
  ["San Vicente y las Granadinas", /vincent|san vicente/i], ["Surinam", /surinam/i], ["Trinidad y Tobago", /trinidad/i],
  ["Uruguay", /uruguay/i], ["Venezuela", /venezuela/i],
];
const ROLE_RE = /coordinad|coordinator|relator|rapporteur|presiden|chair|secretar|drafting|redacci[oó]n|vice/i;

export const TEMARIO_WG = {
  "1": "Plenaria: temario y calendario",
  "2": "Plenaria: grupo de redacción",
  "3.1": "GT preparación CMR (GT-CMR)",
  "3.2": "GT Servicios Terrestres",
  "3.3": "GT Gestión del Espectro",
  "3.4": "GT Sistemas Satelitales y Servicios Científicos",
  "3.5": "GT Radiodifusión",
  "4": "Plenaria",
  "5": "Plenaria",
  "6": "Otros asuntos",
  "7": "Plenaria",
};
export const STAGES = { PV: "Puntos de vista preliminares", PP: "Propuestas preliminares", DIAP: "Proyectos de propuesta interamericana", IAP: "Propuestas interamericanas" };

const LANG = { e: "ES", i: "EN", p: "PT", f: "FR" };

function wrcItemFromCode(code) {
  // GT-CMR27 numbering: 1xx PV, 2xx PP, 3xx DIAP, 4xx IAP; xx: 01-19 -> 1.xx, 20 -> 2, 40 -> 4, 70 -> 7, 91-93 -> 9.x; 1100-1400 -> punto 10
  const stageOf = { 1: "PV", 2: "PP", 3: "DIAP", 4: "IAP" };
  if (/^1[1-4]00$/.test(code)) return { stage: stageOf[code[1]], item: "10" };
  if (!/^[1-4]\d\d$/.test(code)) return null;
  const xx = Number(code.slice(1));
  let item = null;
  if (xx >= 1 && xx <= 19) item = "1." + xx;
  else if (xx === 20) item = "2";
  else if (xx === 40) item = "4";
  else if (xx === 70) item = "7";
  else if (xx >= 91 && xx <= 93) item = "9." + (xx - 90);
  return item ? { stage: stageOf[code[0]], item } : null;
}

function firstMatch(re, s) {
  const m = s.match(re);
  return m ? m : null;
}

export function citelMeta({ name, sub }, text1) {
  const base = name.replace(/\.[^.]+$/, "");
  const head = text1.slice(0, 4000);
  const meta = {};
  const lm = base.match(/_(e|i|p|f)$/i) || base.match(/_(e|i|p|f)(?=[_ -])/i);
  if (lm) meta.lang = LANG[lm[1].toLowerCase()];
  meta.group = base.replace(/_(e|i|p|f)$/i, "").replace(/__+/g, "_");
  const meet = (sub || "").match(/Reuni[oó]n\s+(\d+)/);
  if (meet) meta.meeting = Number(meet[1]);

  const dn = firstMatch(/((?:CCP|PCC)\.?\s?II-RADIO|CITEL\/GT\/CMR-27)\s*\/\s*doc\.?\s*([0-9]+[A-Z]?)\s*\/\s*(\d{2})((?:\s*rev\.?\s*\d+)?(?:\s*(?:corr|cor)\.?\s*\d+)?)/i, head);
  if (dn) meta.docNo = `${dn[1].replace(/PCC/i, "CCP").replace(/\s/g, "")}/doc. ${dn[2]}/${dn[3]}${dn[4] ? " " + dn[4].trim().toLowerCase().replace(/\s+/g, " ") : ""}`;

  // Título: primer segmento después de "Original:" que no sea la línea de temario/presentador
  const segs = head.split(/\n|\|/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  const oi = segs.findIndex((s) => /^.*Original\s*:/i.test(s));
  if (oi >= 0) {
    const t = [];
    for (const s of segs.slice(oi + 1, oi + 8)) {
      if (/^\(|^\/\/|Punto del temario|Item on the Agenda|presentado por|submitted by/i.test(s)) break;
      t.push(s.replace(/^\/\/\s*/, ""));
      if (t.join(" ").length > 40) break;
    }
    meta.ctitle = t.join(" ").replace(/\s*\/\/\s*/g, " / ").slice(0, 300);
  }
  if (/Proposals for the work of the conference|Propuestas para los trabajos de la Conferencia/i.test(head)) {
    const ai = head.match(/(?:Agenda item|Punto)\s+(\d{1,2}(?:\.\d{1,2})?)/i);
    meta.ctitle = (meta.ctitle && !/PLENARY|SESI[OÓ]N PLENARIA/i.test(meta.ctitle) ? meta.ctitle + " — " : "") + "Propuestas para los trabajos de la Conferencia" + (ai ? ` (punto ${ai[1]})` : "");
  }

  const ti = head.search(/\((?:Punto del [Tt]emario|Item on the Agenda|Agenda)\b/);
  const tm = ti >= 0 ? [null, head.slice(ti, ti + 140).replace(/^\([^:]*:\s*/, "").split(/presentado|submitted|\n|\(Doc/i)[0]] : null;
  if (tm) {
    meta.temarioRaw = tm[1].split("//")[0].replace(/\)?\s*\|[\s\S]*$/, "").replace(/\)+\s*$/, "").trim();
    meta.temario = [...new Set([...tm[1].matchAll(/\b(\d(?:\.\d)?)\b(?!\s*\/)/g)].map((m) => m[1]))].filter((x) => TEMARIO_WG[x]);
    const sgt = tm[1].match(/S[GW]T\s*-?\s*(\d)/i);
    if (sgt) meta.sgt = "SGT" + sgt[1];
  }
  const pm = head.match(/\((?:Documento informativo presentado por|Documento presentado por|Document submitted by|Informative document submitted by|Informative document presented by)\s*([^)]{0,300})\)/i);
  if (pm) {
    const raw = pm[1].split("//")[0].replace(/\s+/g, " ").trim();
    meta.presenterRaw = raw.slice(0, 160);
    const countries = COUNTRIES.filter(([, re]) => re.test(raw)).map(([n]) => n);
    if (countries.length && !ROLE_RE.test(raw.split(/administra|delega/i)[0] || "")) meta.delegations = countries;
    else if (ROLE_RE.test(raw)) meta.delegations = [/secretar/i.test(raw) ? "Secretaría de la CITEL" : /presiden|chair/i.test(raw) ? "Presidencia (CCP.II / GT)" : /relator|rapporteur/i.test(raw) ? "Relatoría" : /redacci|drafting/i.test(raw) ? "Grupo de Redacción" : "Coordinación (SGT / GT)"];
    else meta.delegations = [raw.replace(/^(la |el |los |las |the )/i, "").replace(/^(delegaci[oó]n|delegation|administraci[oó]n|administration)\s+(de|of)\s+/i, "").slice(0, 60)];
    meta.informative = /informativ/i.test(pm[0]);
  }
  let sm = null;
  const si = head.search(/Impacto en el sector|Impact on the sector|Resumen ejecutivo|Executive Summary/i);
  if (si >= 0) {
    let body = head.slice(si).replace(/^[^:]{0,40}:\s*/, "").slice(0, 900);
    const stop = body.slice(20).search(/\n\s*(?:Resumen ejecutivo|Executive Summary|Antecedentes|Background|Introducci[oó]n|Introduction)\b/i);
    if (stop >= 0) body = body.slice(0, stop + 20);
    if (body.trim().length > 20) sm = [null, body];
  }
  if (sm) meta.summary = sm[1].replace(/^\s*(?:Impacto en el sector|Impact on the sector|Resumen ejecutivo|Executive Summary)\s*:?\s*/i, "").replace(/\s*\|\s*/g, " ").replace(/\s+/g, " ").trim().slice(0, 480);

  // Etapa GT-CMR
  const code = base.match(/GT-CMR27-\d{4}-\d{2}-(\d{3,4})/i);
  if (code) {
    const w = wrcItemFromCode(code[1]);
    if (w) { meta.stage = w.stage; meta.wrcItems = [w.item]; }
    const topic = base.match(/GT-CMR27-\d{4}-\d{2}-\d{3,4}[^_]*[_-]([a-d])[_-](?:p\d+[_-]*)?(?:e|i|p|f)$/i) || base.match(/GT-CMR27-\d{4}-\d{2}-\d{3,4}[^_]*[_-]([a-d])(?:[_-]p\d+)?[_-]+(?:e|i)$/i);
    if (topic) meta.topic = topic[1].toUpperCase();
    if (code[1] === "001") meta.ctitle = (meta.ctitle || "") + " (lista de documentos GT-CMR)";
    meta.wg = "3.1";
  }
  const T = (meta.ctitle || "").toUpperCase();
  if (!meta.stage && T) {
    if (/PROYECTO DE PROPUESTA INTERAMERICANA|PROYECTOS DE PROPUESTAS INTERAMERICANAS|DRAFT INTER.?AMERICAN PROPOSAL/.test(T)) meta.stage = "DIAP";
    else if (/PROPUESTAS? INTERAMERICANAS?|INTER.?AMERICAN PROPOSALS?/.test(T)) meta.stage = "IAP";
    else if (/PROPUESTAS? PRELIMINAR|PRELIMINARY PROPOSAL/.test(T)) meta.stage = "PP";
    else if (/PUNTOS? DE VISTA PRELIMINAR|PRELIMINARY VIEW/.test(T)) meta.stage = "PV";
  }
  if (!meta.wrcItems && T) {
    const items = [...T.matchAll(/(?:AGENDA ITEMS?|PUNTOS?(?: DEL ORDEN DEL D[IÍ]A)?|\bAI)\s*([\d.,&\s]{1,30}(?:(?:Y|AND)\s*[\d.]{1,5})?)/g)]
      .flatMap((m) => m[1].split(/\s*(?:,|Y|AND|&)\s*/)).map((x) => x.trim()).filter((x) => /^(1\.(1[0-9]|[1-9])|9\.[1-3]|[2-8]|10)$/.test(x));
    if (items.length) meta.wrcItems = [...new Set(items)];
  }
  if (!meta.wg && (meta.stage || /^GT-CMR27/i.test(base))) meta.wg = "3.1";
  if (!meta.wg && meta.temario?.length) meta.wg = meta.temario.find((x) => x.startsWith("3.")) || meta.temario[0];
  return meta;
}

// Métodos de un proyecto de texto CPM: resumen ejecutivo ("– Method A: ...") y secciones "x/y/4.n Method X".
export function cpmMethods(units) {
  const methods = new Map();
  for (const u of units) {
    for (const m of u.text.matchAll(/[–-]\s*Method\s+(\d?[A-Z]\d*)\s*[:–-]\s*([^\n]{5,400})/g)) {
      if (!methods.has(m[1])) methods.set(m[1], { name: "Método " + m[1], short: m[2].trim(), unit: u.unit });
    }
    for (const m of u.text.matchAll(/(?:^|\n|•\s*)\s*Method\s+(\d?[A-Z]\d*)\s+((?:proposes|is|provides|adds|consists)[^\n]{5,400})/g)) {
      if (!methods.has(m[1])) methods.set(m[1], { name: "Método " + m[1], short: m[2].trim(), unit: u.unit });
    }
  }
  for (const u of units) {
    const lines = u.text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const h = lines[i].match(/^\s*\d+\/[\d.]+(?:\/[\d.]+)*\s+Method\s+(\d?[A-Z]\d*)\b\s*:?\s*(.*)$/);
      if (!h) continue;
      const body = [];
      for (let j = i + 1; j < lines.length && body.join(" ").length < 900; j++) {
        if (/^\s*\d+\/[\d.]+(?:\/[\d.]+)*\s+\S/.test(lines[j])) break;
        body.push(lines[j].trim());
      }
      if (methods.get(h[1])?.detail) continue;
      const prev = methods.get(h[1]) || { name: "Método " + h[1] };
      methods.set(h[1], { ...prev, heading: h[2].trim(), detail: body.join(" ").replace(/\s+/g, " ").slice(0, 900), unit: u.unit });
    }
  }
  return [...methods.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
}
