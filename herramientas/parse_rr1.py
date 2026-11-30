"""Indexa el RR Vol. 1 (Artículos, texto en español) por número de disposición.
Uso: python3 -I parse_rr1.py <RR-Vol1.txt> <salida rr1.json>
Salida: {source, articles: {N: {title, chapter}}, prov: {"5.502": {a, t}}, tables: [{id, band, t}]}
"""
import re, sys, json
src, out = sys.argv[1], sys.argv[2]
L = open(src, encoding="utf-8").read().splitlines()
start = next(i for i, l in enumerate(L) if l.strip() == "ARTÍCULOS" and i > 150)
ART = re.compile(r"^ARTÍCULO\s+(\d+[A-Z]?)\b\s*(.*)$")
PAGE = re.compile(r"^(RR\d+[A-Z]?-\d+\b.*|.*\bRR\d+[A-Z]?-\d+)$")
CAP = re.compile(r"^CAP[ÍI]TULO\s+[IVX]+\s*[−–-]\s*(.+?)(\s+RR\d+[A-Z]?-\d+)?$")
FOOT = re.compile(r"^(_{5,}|\d{1,3}\s+(Nota de la Secretaría|[A-Z]))")
articles, prov, tables = {}, {}, []
art, chapter, cur, tab, want_title = None, "", None, None, False
for raw in L[start + 1:]:
    s = raw.strip()
    if not s: continue
    m = CAP.match(s)
    if m and ("RR" in s or len(s) < 120):
        chapter = m.group(1).strip()
        if PAGE.match(s): continue
    if PAGE.match(s): continue
    m = ART.match(s)
    if m:
        art = m.group(1); articles[art] = {"title": m.group(2).strip(), "chapter": chapter}
        want_title = not m.group(2).strip(); cur = None; tab = None; continue
    if want_title:
        articles[art]["title"] = s; want_title = False; continue
    if art is None: continue
    if s.startswith("Atribución a los servicios"):
        cur = None; tab = {"id": f"T{len(tables)+1}", "a": art, "band": "", "t": []}; tables.append(tab); continue
    pm = re.match(r"^(" + re.escape(art) + r"\.\d+[A-Z]*(?:\.\d+)?)\s+(.*)$", s)
    if pm and pm.group(1) not in prov and not re.match(r"^[\d.,A-Z]+(\s|$)", pm.group(2)) and not re.match(r"^\d+\.\d", pm.group(2)):
        body = pm.group(2)
        if art == "1" or body[:1].isupper() or body[:1] in "–−§(«" or re.match(r"^(\d+[A-Z]?\)|[a-z]\))", body):
            cur = {"a": art, "t": [body]}; prov[pm.group(1)] = cur; tab = None; continue
    if tab is not None:
        if not tab["band"]:
            bm = re.match(r"^(\d[\d ,]*-[\d ,]+)", s)
            if bm: tab["band"] = bm.group(1).strip()
        tab["t"].append(s); continue
    if re.match(r"^Secci[óo]n\s+[IVX]+[A-Z]?\s*[–−-]", s): continue
    if cur is not None:
        if FOOT.match(s) and not s.startswith(("1 ", "2 ", "3 ")) or s.startswith("_____"): continue
        cur["t"].append(s)

def join(ls):
    out = ""
    for t in ls:
        if not out: out = t
        elif re.search(r"[;:.]$", out) or re.match(r"^([a-z]\)|[–−•]|\d+\)|§)", t): out += "\n" + t
        elif out.endswith("-") and not out.endswith(" -"): out += t
        else: out += " " + t
    return out
for k, v in prov.items(): v["t"] = join(v["t"])
for t in tables: t["t"] = "\n".join(t["t"])
# unidades de los cuadros: kHz < 30 MHz < ... se infieren por el encabezado "xx-yy kHz/MHz/GHz" de la página: se deja en la banda
json.dump({"source": "Reglamento de Radiocomunicaciones, Vol. 1 Artículos (ed. 2024), texto en español", "articles": articles, "prov": prov, "tables": tables},
          open(out, "w", encoding="utf-8"), ensure_ascii=False)
import collections
c = collections.Counter(v["a"] for v in prov.values())
print(len(articles), "artículos;", len(prov), "disposiciones;", len(tables), "cuadros;", dict(list(c.items())[:12]))
