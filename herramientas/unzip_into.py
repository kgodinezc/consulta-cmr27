"""Descomprime un zip de Windows dentro de la copia espejo de CMR-27.

Uso: python3 -I unzip_into.py <archivo.zip> <carpeta_espejo> [--reemplazar]
 - Conserva nombres con tildes (UTF-8 o cp850 de Windows) y la fecha de cada archivo.
 - Si el zip tiene una sola carpeta raíz llamada CMR-27, la quita.
 - --reemplazar: el zip es la carpeta completa; se borra del espejo lo que ya no esté.
"""
import os, sys, zipfile, time, shutil, io, unicodedata

src, dest = sys.argv[1], sys.argv[2]
replace = "--reemplazar" in sys.argv
dest = os.path.abspath(dest)
os.makedirs(dest, exist_ok=True)

def fix_name(info):
    name = info.filename
    if not info.flag_bits & 0x800:
        raw = name.encode("cp437", errors="replace")
        try:
            name = raw.decode("utf-8")  # nombres UTF-8 sin la marca (macOS, 7-Zip)
        except UnicodeDecodeError:
            name = raw.decode("cp850", errors="replace")  # Explorador de Windows
    def repair(part):  # componentes ya dañados (UTF-8 leído como cp437)
        if any("\u2500" <= ch <= "\u257f" for ch in part):
            try:
                return part.encode("cp437").decode("utf-8")
            except (UnicodeEncodeError, UnicodeDecodeError):
                pass
        return part
    name = "/".join(repair(p) for p in name.split("/"))
    return unicodedata.normalize("NFC", name)

SKIP_EXT = {".ds_store", ".jpg", ".jpeg", ".png", ".gif", ".mp4", ".mov", ".tmp", ".ini", ".db"}

def extract(z, dest, prefix_parts, written, depth=0):
    count = 0
    for info in z.infolist():
        if info.is_dir():
            continue
        name = fix_name(info).replace("\\", "/")
        parts = [p for p in name.split("/") if p not in ("", ".")]
        if not parts or ".." in parts or parts[-1].startswith(("~$", "._")) or "__MACOSX" in parts:
            continue
        ext = os.path.splitext(parts[-1])[1].lower()
        if ext in SKIP_EXT or not ext:
            continue
        if ext == ".zip" and depth < 2:
            # ZIP dentro del ZIP: se extrae en una carpeta con su nombre
            with z.open(info) as fi:
                inner = zipfile.ZipFile(io.BytesIO(fi.read()))
            count += extract(inner, dest, prefix_parts + parts[:-1] + [parts[-1][:-4]], written, depth + 1)
            continue
        out = os.path.join(dest, *(prefix_parts + parts))
        if not os.path.abspath(out).startswith(dest + os.sep):
            continue
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with z.open(info) as fi, open(out, "wb") as fo:
            shutil.copyfileobj(fi, fo)
        ts = time.mktime(info.date_time + (0, 0, -1))
        os.utime(out, (ts, ts))
        written.add(os.path.abspath(out))
        count += 1
    return count

written = set()
with zipfile.ZipFile(src) as z:
    names = [fix_name(i).replace("\\", "/") for i in z.infolist()]
    tops = {n.split("/", 1)[0] for n in names if n.strip("/")}
    strip = None
    if len(tops) == 1 and all("/" in n for n, i in zip(names, z.infolist()) if not i.is_dir()):
        strip = next(iter(tops))
        # quitar la carpeta raíz: se renombran los nombres al vuelo
        for i in z.infolist():
            n = fix_name(i)
            i.filename = n[len(strip) + 1:] if n.startswith(strip + "/") else n
            i.flag_bits |= 0x800
    count = extract(z, dest, [], written)

removed = 0
if replace:
    for root, _, files in os.walk(dest):
        for f in files:
            p = os.path.abspath(os.path.join(root, f))
            if p not in written:
                os.remove(p)
                removed += 1
print(f"extraidos={count} eliminados={removed} raiz_quitada={strip!r}")
