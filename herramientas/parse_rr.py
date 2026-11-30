"""Extrae del RR Vol. 3 (texto) el orden del día CMR-27 (Res. 813) y las resoluciones asociadas.
Uso: python3 -I parse_rr.py <RR-Vol3.txt> <salida rr.json>
"""
import re, sys, json

src, out = sys.argv[1], sys.argv[2]
lines = open(src, encoding="utf-8").read().splitlines()

# Cuerpo de cada resolución: desde "RESOLUCIÓN N (...)" sola en su línea (tras el índice) hasta la siguiente.
HDR = re.compile(r"^RESOLUCI[ÓO]N\s+(\d+[A-Z]?)\s+\(([^)]+)\)\s*$")
PAGE = re.compile(r"^RES\d+[A-Z]?-\d+$")
body_start = next(i for i, l in enumerate(lines) if PAGE.match(l.strip()))
res = {}
cur = None
for l in lines[body_start:]:
    s = l.rstrip()
    m = HDR.match(s.strip())
    if m:
        cur = {"num": m.group(1), "ref": f"Resolución {m.group(1)} ({m.group(2).replace('REV.', 'Rev.')})", "lines": []}
        res[m.group(1)] = cur
        continue
    if PAGE.match(s.strip()) or cur is None:
        continue
    cur["lines"].append(s)

def tidy(ls):
    # Une renglones del PDF en párrafos: un renglón nuevo empieza párrafo si el anterior termina en ; : . o
    # el nuevo empieza con a) b) 1 2 1.1 etc.
    paras, buf = [], ""
    for l in ls:
        t = l.strip()
        if not t:
            if buf: paras.append(buf); buf = ""
            continue
        starts = re.match(r"^([a-z]\)|\d+(\.\d+)*\s|considerando|reconociendo|observando|resuelve|encarga|invita|teniendo en cuenta|recordando|tomando nota|_{3,})", t)
        if buf and (starts or re.search(r"[;:.]$", buf)):
            paras.append(buf); buf = t
        else:
            buf = (buf + " " + t).strip() if buf else t
    if buf: paras.append(buf)
    return "\n".join(paras)

for r in res.values():
    ls = r.pop("lines")
    r["raw"] = ls
    # título: renglones hasta "La Conferencia Mundial..."
    title = []
    for i, l in enumerate(ls):
        if re.match(r"^\s*La Conferencia Mundial", l):
            break
        title.append(l.strip())
    r["title"] = " ".join(t for t in title if t).strip()
    r["text"] = tidy(ls)

if "813" not in res:
    sys.exit("No se encontró la Resolución 813")
raw813 = "\n".join(l for l in res["813"]["raw"] if not re.match(r"^_{3,}|^\d\s+Este subpunto|^las administraciones|^actividades del UIT-R|^puntos 1\.1-1\.19|^Reglamento de Radiocomunicaciones\.|^dificultades o incoherencias|^de las dificultades", l.strip()))
seg = raw813[raw813.index("con el siguiente orden del día:") + 31:re.search(r"(?m)^resuelve además\s*$", raw813).start()]
EXPECTED = ["1"] + [f"1.{i}" for i in range(1, 20)] + ["2", "3", "4", "5", "6", "7", "8", "9", "9.1", "9.2", "9.3", "10"]
pos, starts = 0, []
for num in EXPECTED:
    m = re.compile(r"(?m)^" + re.escape(num) + r"\s").search(seg, pos)
    if not m: sys.exit("No se encontró el punto " + num)
    starts.append((num, m.start(), m.end())); pos = m.end()
RES_REF = re.compile(r"Resoluci[óo]n(?:es)?\s+(\d+[A-Z]?)\s*\(([^)]+)\)")
items = []
for k, (num, a0, a1) in enumerate(starts):
    end = starts[k + 1][1] if k + 1 < len(starts) else len(seg)
    txt = " ".join(seg[a1:end].split())
    txt = re.sub(r"(CMR-23)\d(?=[;:])", r"\1", txt)
    refs = []
    for rm in RES_REF.finditer(txt):
        if rm.group(1) not in refs: refs.append(rm.group(1))
    items.append({"id": num, "text": txt, "resolutions": refs})

# Resoluciones relacionadas: las citadas dentro de cada resolución principal (un nivel).
needed = set()
for it in items:
    rel = []
    for r in it["resolutions"]:
        needed.add(r)
        for rm in RES_REF.finditer(res.get(r, {}).get("text", "")):
            n = rm.group(1)
            if n not in it["resolutions"] and n not in rel and n != "813" and n in res:
                rel.append(n)
    it["related"] = rel[:12]
    needed.update(it["related"])
needed.add("813")
for r in res.values(): r.pop("raw", None)
out_res = {n: res[n] for n in sorted(needed, key=lambda x: int(re.sub(r"\D", "", x))) if n in res}
json.dump({"source": "Reglamento de Radiocomunicaciones, Vol. 3 (ed. 2024), texto en español", "items": items, "resolutions": out_res},
          open(out, "w", encoding="utf-8"), ensure_ascii=False)
print(len(items), "puntos;", len(out_res), "resoluciones;", [i["id"] for i in items])
