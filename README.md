# Consulta CMR-27

Portal del equipo de Costa Rica para preparar la CMR-27. Permite buscar en los documentos de las reuniones del
CITEL CCP.II y en los informes de presidentes de los grupos de trabajo UIT-R. También incluye el orden del día de
la CMR-27 (Res. 813), los métodos CPM y el avance del GT-CMR, y enlaza el Reglamento de Radiocomunicaciones.
Los documentos se pueden comentar y categorizar en equipo, y se pueden hacer preguntas a Claude con citas.

```
Navegador (GitHub Pages)
  ├─ sitio/data/*.bin  ← documentos cifrados (AES-256-GCM). Se abren con el código del equipo.
  └─ POST ──► Google Apps Script + Hoja «Consulta CMR-27»
               ├─ Anotaciones / Comentarios / Personas (datos compartidos del equipo)
               └─ API de Claude (la clave se guarda solo en el script)
```

- **Acceso:** al entrar, cada persona escribe el código del equipo y su nombre. No hace falta crear una cuenta.
  Sin el código no se pueden leer los documentos, porque en GitHub solo hay datos cifrados.
- **Comentarios y categorías** («Revisar» o «Cuestionario»): quedan en la Hoja de Google y todos los ven. Cada
  persona puede borrar solo sus propios comentarios.
- **Preguntar a Claude:** el navegador busca en los documentos y la Hoja reenvía cada consulta a la API de
  Claude (`claude-opus-5-5`). Hay un límite diario de consultas para todo el equipo, que se cambia en las
  propiedades del script (`LIMITE_DIARIO`).

## Instalación (una sola vez)

1. **Publicar el sitio**
   - En GitHub, abra *Settings › General › Danger zone* y cambie la visibilidad del repositorio a **Public**.
     GitHub Pages gratuito solo funciona con repositorios públicos; los documentos siguen cifrados.
   - Abra *Settings › Pages* y en *Source* elija **GitHub Actions**.
   - El flujo «Publicar sitio» deja el portal en `https://<usuario>.github.io/consulta-cmr27/`.
2. **Crear el servidor del equipo**
   - Cree una Hoja de Google llamada «Consulta CMR-27» y abra *Extensiones › Apps Script*.
   - Pegue `apps-script/Codigo.gs`. En *Configuración del proyecto*, marque «Mostrar el archivo de manifiesto
     appsscript.json» y pegue `apps-script/appsscript.json`.
   - Recargue la hoja y use el menú **CMR-27**:
     - «1. Configurar»: escriba el código del equipo, el mismo con que se cifraron los datos.
     - «2. Guardar clave de la API de Claude»: pegue una clave de https://platform.claude.com (con saldo).
   - Abra *Implementar › Nueva implementación*, elija el tipo **Aplicación web**, con «Ejecutar como: yo» y
     «Quién tiene acceso: cualquier usuario». Copie la URL que termina en `/exec`.
3. Ponga esa URL en `sitio/config.js` (`API_URL`) y suba el cambio. Si no hay URL, el portal funciona solo para
   buscar y leer.

## Actualizar documentos

Los ZIP de reuniones («Reunión NN (XXX).zip») y de informes UIT («4A Informe Oct26.zip») se procesan con
`herramientas/actualizar.sh`. Este script extrae el texto (PDF, Word y Excel), agrupa los duplicados, extrae los
metadatos CITEL y los métodos CPM, y cifra el resultado en `sitio/data/`. Después basta con hacer commit y push.

Si se cambia el código del equipo, hay que cambiarlo en los dos lados para que coincidan:
- en la Hoja: menú CMR-27 › «Cambiar código de acceso»;
- en los datos: vuelva a cifrar con el código nuevo en `secretos.json`.

`secretos.json` (el código y la llave de datos) nunca se sube al repositorio.

## Carpetas

| Carpeta | Contenido |
|---|---|
| `sitio/` | Página (`index.html`), conexión con el servidor (`equipo.js`), `config.js` y datos cifrados |
| `apps-script/` | Servidor del equipo para Google Apps Script |
| `herramientas/` | Extracción y metadatos (Node), análisis del RR (`parse_rr*.py`), cifrado (`cifrar.mjs`) |
