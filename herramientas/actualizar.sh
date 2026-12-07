#!/usr/bin/env bash
# Reconstruye los datos del sitio a partir de los ZIP subidos al proyecto y los cifra en sitio/data.
# Uso: herramientas/actualizar.sh <dir_trabajo> <secretos.json>
#   dir_trabajo: carpeta con node_modules de herramientas/ (npm ci) donde se arma el espejo.
#   secretos.json: {"codigo": "...", "llaveDatos": "..."}; nunca se sube al repositorio.
# Sección según el ZIP: "Reunión ..." -> Reuniones del CCP.II; cualquier otro -> Grupos de Trabajo UIT.
# Un ZIP dentro de <ZIPS>/<Sección>/ va a esa sección. Reemplazar un ZIP (mismo nombre) reemplaza sus documentos.
set -euo pipefail
WORK="$1"; SECRETS="$2"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TOOLS="$REPO/herramientas"
SRC="${ZIPS:-/mnt/project-files}"
CACHE="${CACHE:-/mnt/project-files/consulta-cmr27/cache}"
FUENTES="${FUENTES:-/mnt/project-files/consulta-cmr27/fuentes}"
MIRROR="$WORK/espejo"; OUT="$WORK/salida"
mkdir -p "$MIRROR"
declare -A seen
add_zip() {
  local zip="$1" section="$2" base
  base="$(basename "$zip" .zip)"; base="$(basename "$base" .ZIP)"
  seen["$section/$base"]=1
  python3 -I "$TOOLS/unzip_into.py" "$zip" "$MIRROR/$section/$base" --reemplazar
}
shopt -s nullglob
for z in "$SRC"/*.zip "$SRC"/*.ZIP; do
  case "$(basename "$z")" in
    Reuni*) add_zip "$z" "Reuniones del CCP.II" ;;
    *) add_zip "$z" "Grupos de Trabajo UIT" ;;
  esac
done
for section in "Reuniones del CCP.II" "Grupos de Trabajo UIT"; do
  for z in "$SRC/$section"/*.zip "$SRC/$section"/*.ZIP; do add_zip "$z" "$section"; done
done
for section in "$MIRROR"/*/; do
  for d in "$section"*/; do
    key="$(basename "$section")/$(basename "$d")"
    [[ -n "${seen[$key]:-}" ]] || { echo "quitando $key"; rm -r -- "$d"; }
  done
done
cp "$TOOLS"/*.mjs "$WORK"/; mkdir -p "$WORK/server"; cp "$TOOLS"/server/*.js "$WORK/server/"
(cd "$WORK" && RR_JSON="$FUENTES/rr.json" node build-portal.mjs "$MIRROR" "$CACHE" "$OUT")
cp "$FUENTES/rr1.json" "$OUT/data/rr1.json"
# Resúmenes analíticos con Claude: solo documentos nuevos o modificados (caché en el proyecto).
CLAVE_CLAUDE="${CLAVE_CLAUDE:-/mnt/project-files/consulta-cmr27/privado/claude-api.txt}"
cp "$TOOLS/resumir.mjs" "$WORK"/
cp "$TOOLS/extraer-resumen.mjs" "$WORK"/
if [[ -s "$CLAVE_CLAUDE" ]]; then
  (cd "$WORK" && CLAUDE_API_KEY="$(tr -d '[:space:]' < "$CLAVE_CLAUDE")" node resumir.mjs "$OUT" "$CACHE/resumenes.json" --enviar)
else
  (cd "$WORK" && node resumir.mjs "$OUT" "$CACHE/resumenes.json")
fi
cp "$TOOLS/regiones.mjs" "$WORK"/
(cd "$WORK" && node regiones.mjs "$OUT")
node "$TOOLS/cifrar.mjs" "$OUT/data" "$REPO/sitio/data" "$SECRETS"
