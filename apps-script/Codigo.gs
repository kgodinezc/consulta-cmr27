/**
 * Consulta CMR-27 — servidor del equipo (Google Apps Script + Hoja de Google)
 *
 * Guarda los comentarios, categorías y resúmenes del portal, y reenvía las
 * preguntas a la API de Claude con la clave guardada aquí (nunca en el sitio).
 * Cada persona entra con su código personal; los permisos de cada usuario
 * (comentar, categorizar, preguntar a Claude, moderar, administrar) se guardan
 * en la hoja Usuarios y se verifican aquí en cada llamada.
 *
 * Instalación: ver README.md del repositorio (menú "CMR-27" > "1. Configurar").
 */

var HOJAS = {
  ANOT: { nombre: 'Anotaciones', cols: ['clave', 'categoria', 'por', 'actualizado', 'resumen', 'resumenPor', 'resumenFecha'] },
  COM: { nombre: 'Comentarios', cols: ['id', 'fila', 'texto', 'autor', 'fecha'] },
  USR: { nombre: 'Usuarios', cols: ['id', 'nombre', 'codigoHash', 'comentar', 'categorizar', 'claude', 'moderar', 'admin', 'activo', 'creado', 'ultimaVez'] }
};
// Permisos por usuario (columnas de la hoja Usuarios). Todo usuario activo puede leer los documentos.
var PERMISOS = ['comentar', 'categorizar', 'claude', 'moderar', 'admin'];
var MODELO = 'claude-opus-5-5';
var LIMITE_DIARIO_PREDETERMINADO = 400; // llamadas a Claude por día (todo el equipo)

// ---------------------------------------------------------------- Menú y configuración

function onOpen() {
  SpreadsheetApp.getUi().createMenu('CMR-27')
    .addItem('1. Configurar (primera vez)', 'configurar')
    .addItem('2. Guardar clave de la API de Claude', 'guardarClave')
    .addItem('Guardar llave de datos del sitio', 'guardarLlaveDatos')
    .addItem('Crear administrador', 'crearAdministrador')
    .addItem('Ver uso de hoy', 'mostrarUso')
    .addToUi();
}

function configurar() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(HOJAS).forEach(function (k) { hoja_(ss, HOJAS[k]); });
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty('CODIGO'); // versión anterior: código compartido
  if (!props.getProperty('LIMITE_DIARIO')) props.setProperty('LIMITE_DIARIO', String(LIMITE_DIARIO_PREDETERMINADO));
  if (!props.getProperty('LLAVE_DATOS')) guardarLlaveDatos();
  if (!filas_(ss, HOJAS.USR).some(function (u) { return si_(u.admin) && si_(u.activo); })) crearAdministrador();
}

function guardarLlaveDatos() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Llave de datos del sitio', 'Pegue la llave de datos (base64) que le entregó Claude. Con ella el servidor abre los documentos cifrados para los usuarios autorizados.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var k = r.getResponseText().trim();
  if (Utilities.base64Decode(k).length !== 32) { ui.alert('La llave no es válida (deben ser 32 bytes en base64).'); return; }
  PropertiesService.getScriptProperties().setProperty('LLAVE_DATOS', k);
  ui.alert('Llave de datos guardada.');
}

function crearAdministrador() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Crear administrador', 'Nombre de la persona administradora:', ui.ButtonSet.OK_CANCEL);
  var nombre = r.getResponseText().trim();
  if (r.getSelectedButton() !== ui.Button.OK || !nombre) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var u = conBloqueo_(function () {
    return guardarUsuario_(ss, { nombre: nombre, activo: true, nuevoCodigo: true,
      permisos: { comentar: true, categorizar: true, claude: true, moderar: true, admin: true } });
  });
  ui.alert('Administrador creado.\n\nCódigo personal de ' + u.nombre + ': ' + u.codigo + '\n\nGuárdelo: no se vuelve a mostrar. Con él entra al sitio y administra los usuarios desde el botón «Equipo».');
}

function guardarClave() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Clave de la API de Claude', 'Pegue la clave (sk-ant-...). Se guarda en las propiedades del script, no en la hoja.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var k = r.getResponseText().trim();
  if (!/^sk-ant-/.test(k)) { ui.alert('La clave debe empezar con sk-ant-'); return; }
  PropertiesService.getScriptProperties().setProperty('ANTHROPIC_API_KEY', k);
  ui.alert('Clave guardada.');
}

function mostrarUso() {
  var p = PropertiesService.getScriptProperties();
  SpreadsheetApp.getUi().alert('Llamadas a Claude hoy: ' + (Number(p.getProperty('USO_' + hoy_())) || 0) + ' de ' + p.getProperty('LIMITE_DIARIO') +
    '\nClave de Claude guardada: ' + (p.getProperty('ANTHROPIC_API_KEY') ? 'sí' : 'no') +
    '\nLlave de datos guardada: ' + (p.getProperty('LLAVE_DATOS') ? 'sí' : 'no'));
}

// ---------------------------------------------------------------- Web

function doGet(e) {
  if (e && e.parameter && e.parameter.prueba) {
    // Diagnóstico sin datos sensibles: /exec?prueba=1
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var p = PropertiesService.getScriptProperties();
      var us = filas_(ss, HOJAS.USR);
      hash_('prueba-diagnostico');
      return json_({ ok: true, hoja: ss ? ss.getName() : null, usuarios: us.length,
        administradores: us.filter(function (u) { return si_(u.admin) && si_(u.activo); }).length,
        llaveDatos: !!p.getProperty('LLAVE_DATOS'), claveClaude: !!p.getProperty('ANTHROPIC_API_KEY') });
    } catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
  }
  return json_({ ok: true, servicio: 'consulta-cmr27' });
}

function doPost(e) {
  try { return json_(atender_(e)); }
  catch (err) { return json_({ ok: false, codigo: err && err.codigo || 'error_servidor', mensaje: String(err && err.message || err) }); }
}

function atender_(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return { ok: false, codigo: 'solicitud_invalida' }; }
  var props = PropertiesService.getScriptProperties();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var u = autenticar_(ss, req && req.codigo);
  if (!u) return { ok: false, codigo: 'codigo_invalido' };
  var P = u.permisos;
  var no = { ok: false, codigo: 'sin_permiso' };
  var json_ = function (o) { return o; };
  {
    switch (req.accion) {
      case 'entrar':
        marcarVisita_(ss, u.id);
        return json_({ ok: true, usuario: { id: u.id, nombre: u.nombre, permisos: P }, llave: props.getProperty('LLAVE_DATOS') || null });
      case 'estado': return json_(estado_());
      case 'anotacion': return json_(P.categorizar ? conBloqueo_(function () { return guardarAnotacion_(req, u); }) : no);
      case 'comentar': return json_(P.comentar ? conBloqueo_(function () { return comentar_(req, u); }) : no);
      case 'borrarComentario': return json_(conBloqueo_(function () { return borrarComentario_(req, u); }));
      case 'claude': return json_(P.claude ? claude_(req, props) : no);
      case 'usuarios': return json_(P.admin ? { ok: true, usuarios: listarUsuarios_(ss) } : no);
      case 'guardarUsuario': return json_(P.admin ? conBloqueo_(function () { return { ok: true, usuario: guardarUsuario_(ss, req.datos || {}, u), usuarios: listarUsuarios_(ss) }; }) : no);
      case 'borrarUsuario': return json_(P.admin ? conBloqueo_(function () { return borrarUsuario_(ss, req.id, u); }) : no);
      default: return json_({ ok: false, codigo: 'accion_desconocida' });
    }
  }
}

// ---------------------------------------------------------------- Usuarios y permisos

function hash_(codigo) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(codigo), Utilities.Charset.UTF_8));
}

function autenticar_(ss, codigo) {
  if (!codigo || String(codigo).length < 8) return null;
  var h = hash_(codigo);
  var us = filas_(ss, HOJAS.USR);
  for (var i = 0; i < us.length; i++) {
    if (us[i].codigoHash === h && si_(us[i].activo)) return publico_(us[i]);
  }
  return null;
}

function publico_(u) {
  var p = {};
  PERMISOS.forEach(function (k) { p[k] = si_(u[k]); });
  return { id: u.id, nombre: u.nombre, permisos: p, activo: si_(u.activo), creado: u.creado, ultimaVez: u.ultimaVez };
}

function listarUsuarios_(ss) {
  return filas_(ss, HOJAS.USR).map(publico_);
}

function nuevoCodigo_() {
  var abc = 'abcdefghjkmnpqrstuvwxyz23456789', out = 'cmr-';
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid());
  for (var i = 0; i < 12; i++) { out += abc[(bytes[i] + 256) % abc.length]; if (i === 3 || i === 7) out += '-'; }
  return out;
}

function guardarUsuario_(ss, d, quien) {
  var nombre = texto_(d.nombre, 80).trim();
  if (!nombre) throw { codigo: 'nombre_vacio', message: 'Falta el nombre.' };
  var us = filas_(ss, HOJAS.USR);
  var actual = null;
  for (var i = 0; i < us.length; i++) if (d.id && us[i].id === String(d.id)) actual = us[i];
  if (d.id && !actual) throw { codigo: 'no_existe', message: 'Usuario no encontrado.' };
  var p = d.permisos || {};
  var fila = {
    id: actual ? actual.id : 'u' + Utilities.getUuid().replace(/-/g, '').slice(0, 12),
    nombre: nombre,
    codigoHash: actual ? actual.codigoHash : '',
    activo: d.activo === false ? 'FALSE' : 'TRUE',
    creado: actual ? actual.creado : new Date().toISOString(),
    ultimaVez: actual ? actual.ultimaVez : ''
  };
  PERMISOS.forEach(function (k) { fila[k] = p[k] ? 'TRUE' : 'FALSE'; });
  if (quien && actual && actual.id === quien.id && (fila.admin !== 'TRUE' || fila.activo !== 'TRUE')) {
    throw { codigo: 'propio_admin', message: 'No puede quitarse a sí mismo el permiso de administrador ni desactivarse.' };
  }
  var codigo = null;
  if (!actual || d.nuevoCodigo) { codigo = nuevoCodigo_(); fila.codigoHash = hash_(codigo); }
  upsert_(ss, HOJAS.USR, fila.id, fila);
  var out = publico_(fila);
  if (codigo) out.codigo = codigo; // se muestra una sola vez
  return out;
}

function borrarUsuario_(ss, id, quien) {
  if (String(id) === quien.id) return { ok: false, codigo: 'propio_admin', mensaje: 'No puede borrarse a sí mismo.' };
  var h = hoja_(ss, HOJAS.USR);
  var v = h.getDataRange().getValues();
  for (var i = v.length - 1; i >= 1; i--) if (String(v[i][0]) === String(id)) { h.deleteRow(i + 1); break; }
  return { ok: true, usuarios: listarUsuarios_(ss) };
}

function marcarVisita_(ss, id) {
  var h = hoja_(ss, HOJAS.USR);
  var v = h.getDataRange().getValues();
  var col = HOJAS.USR.cols.indexOf('ultimaVez') + 1;
  for (var i = 1; i < v.length; i++) if (String(v[i][0]) === id) { h.getRange(i + 1, col).setValue(new Date().toISOString()); return; }
}

// ---------------------------------------------------------------- Datos compartidos

function estado_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return { ok: true, anotaciones: filas_(ss, HOJAS.ANOT), comentarios: filas_(ss, HOJAS.COM),
    personas: filas_(ss, HOJAS.USR).map(function (u) { return { id: u.id, nombre: u.nombre }; }) };
}

function guardarAnotacion_(req, u) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var clave = texto_(req.clave, 200);
  if (!/^[A-Za-z0-9_~.-]+$/.test(clave)) return { ok: false, codigo: 'clave_invalida' };
  var d = req.datos || {};
  var previo = null;
  filas_(ss, HOJAS.ANOT).forEach(function (a) { if (a.clave === clave) previo = a; });
  previo = previo || {};
  var cat = ['revisar', 'cuestionario', ''].indexOf(d.categoria || '') >= 0 ? (d.categoria || '') : '';
  var cambioCat = cat !== (previo.categoria || '');
  var resumen = texto_(d.resumen, 1500);
  var cambioRes = resumen !== (previo.resumen || '');
  upsert_(ss, HOJAS.ANOT, clave, {
    clave: clave, categoria: cat,
    por: cambioCat ? u.id : (previo.por || ''), actualizado: cambioCat ? new Date().toISOString() : (previo.actualizado || ''),
    resumen: resumen,
    resumenPor: cambioRes ? u.id : (previo.resumenPor || ''), resumenFecha: cambioRes ? new Date().toISOString() : (previo.resumenFecha || '')
  });
  return estado_();
}

function comentar_(req, u) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var d = req.datos || {};
  var t = texto_(d.texto, 4000).trim();
  if (!t || !d.fila) return { ok: false, codigo: 'comentario_vacio' };
  hoja_(ss, HOJAS.COM).appendRow(fila_(HOJAS.COM, { id: 'c' + Utilities.getUuid().replace(/-/g, '').slice(0, 16), fila: texto_(d.fila, 200), texto: t, autor: u.id, fecha: new Date().toISOString() }));
  return estado_();
}

function borrarComentario_(req, u) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var h = hoja_(ss, HOJAS.COM);
  var datos = h.getDataRange().getValues();
  for (var i = datos.length - 1; i >= 1; i--) {
    if (String(datos[i][0]) === String(req.id)) {
      var propio = String(datos[i][3]) === u.id;
      if (!(u.permisos.moderar || (propio && u.permisos.comentar))) return { ok: false, codigo: 'sin_permiso' };
      h.deleteRow(i + 1);
      break;
    }
  }
  return estado_();
}

// ---------------------------------------------------------------- Claude (API de Anthropic)

function claude_(req, props) {
  var clave = props.getProperty('ANTHROPIC_API_KEY');
  if (!clave) return { ok: false, codigo: 'sin_clave' };
  var dia = 'USO_' + hoy_();
  var uso = Number(props.getProperty(dia)) || 0;
  var limite = Number(props.getProperty('LIMITE_DIARIO')) || LIMITE_DIARIO_PREDETERMINADO;
  if (uso >= limite) return { ok: false, codigo: 'limite_diario' };
  props.setProperty(dia, String(uso + 1));

  var c = req.cuerpo || {};
  var body = {
    model: MODELO,
    max_tokens: 16000,
    output_config: { effort: c.esfuerzo === 'low' ? 'low' : 'medium' },
    messages: c.messages || []
  };
  if (c.system) body.system = String(c.system);
  if (c.tools && c.tools.length) body.tools = c.tools;
  body.fallbacks = 'default';

  var r = llamar_(clave, body, true);
  if (r.status === 400 && /fallback/i.test(r.texto)) { delete body.fallbacks; r = llamar_(clave, body, false); }
  if (r.status === 429 || r.status === 529) return { ok: false, codigo: 'rate_limited' };
  if (r.status !== 200) return { ok: false, codigo: 'error_api', estado: r.status, mensaje: r.texto.slice(0, 500) };
  var m = JSON.parse(r.texto);
  return { ok: true, content: m.content, stop_reason: m.stop_reason, usage: m.usage };
}

function llamar_(clave, body, conFallback) {
  var headers = { 'x-api-key': clave, 'anthropic-version': '2023-06-01' };
  if (conFallback) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  var resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', headers: headers,
    payload: JSON.stringify(body), muteHttpExceptions: true
  });
  return { status: resp.getResponseCode(), texto: resp.getContentText() };
}

// ---------------------------------------------------------------- Utilidades

function hoja_(ss, def) {
  var h = ss.getSheetByName(def.nombre);
  if (!h) h = ss.insertSheet(def.nombre);
  if (h.getLastRow() === 0) {
    h.appendRow(def.cols);
    h.setFrozenRows(1);
    h.getRange(1, 1, 1, def.cols.length).setFontWeight('bold').setBackground('#e8f0fe');
    h.getRange(1, 1, h.getMaxRows(), def.cols.length).setNumberFormat('@');
  }
  return h;
}

function filas_(ss, def) {
  var h = hoja_(ss, def);
  var v = h.getDataRange().getValues();
  var out = [];
  for (var i = 1; i < v.length; i++) {
    if (!v[i][0]) continue;
    var o = {};
    for (var j = 0; j < def.cols.length; j++) o[def.cols[j]] = v[i][j] === '' ? '' : String(v[i][j]);
    out.push(o);
  }
  return out;
}

function fila_(def, o) { return def.cols.map(function (c) { return o[c] == null ? '' : o[c]; }); }

function upsert_(ss, def, clave, o) {
  var h = hoja_(ss, def);
  var v = h.getDataRange().getValues();
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][0]) === clave) { h.getRange(i + 1, 1, 1, def.cols.length).setValues([fila_(def, o)]); return; }
  }
  h.appendRow(fila_(def, o));
}

function conBloqueo_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function si_(v) { return String(v).toUpperCase() === 'TRUE'; }
function texto_(v, max) { return String(v == null ? '' : v).slice(0, max); }
function hoy_() { return Utilities.formatDate(new Date(), 'America/Costa_Rica', 'yyyyMMdd'); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
