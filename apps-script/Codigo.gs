/**
 * Consulta CMR-27 — servidor del equipo (Google Apps Script + Hoja de Google)
 *
 * Guarda los comentarios, categorías y resúmenes del portal, y reenvía las
 * preguntas a la API de Claude con la clave guardada aquí (nunca en el sitio).
 * Todas las llamadas exigen el código de acceso del equipo.
 *
 * Instalación: ver README.md del repositorio (menú "CMR-27" > "1. Configurar").
 */

var HOJAS = {
  ANOT: { nombre: 'Anotaciones', cols: ['clave', 'categoria', 'por', 'actualizado', 'resumen', 'resumenPor', 'resumenFecha'] },
  COM: { nombre: 'Comentarios', cols: ['id', 'fila', 'texto', 'autor', 'fecha'] },
  PER: { nombre: 'Personas', cols: ['id', 'nombre', 'ultimaVez'] },
  // Una fila por cada versión guardada (historial completo); vale la más reciente de cada punto.
  POS: { nombre: 'Posiciones', cols: ['clave', 'texto', 'por', 'fecha'] }
};
var MODELO = 'claude-opus-5-5';
var LIMITE_DIARIO_PREDETERMINADO = 400; // llamadas a Claude por día (todo el equipo)

// ---------------------------------------------------------------- Menú y configuración

function onOpen() {
  SpreadsheetApp.getUi().createMenu('CMR-27')
    .addItem('1. Configurar (primera vez)', 'configurar')
    .addItem('2. Guardar clave de la API de Claude', 'guardarClave')
    .addItem('Cambiar código de acceso del equipo', 'cambiarCodigo')
    .addItem('Ver código de acceso y uso de hoy', 'mostrarCodigo')
    .addToUi();
}

function configurar() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(HOJAS).forEach(function (k) { hoja_(ss, HOJAS[k]); });
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('CODIGO')) {
    var ui = SpreadsheetApp.getUi();
    var r = ui.prompt('Código de acceso del equipo', 'Escriba el código con que se cifraron los documentos del sitio (el que le entregó Claude).', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK || r.getResponseText().trim().length < 8) { ui.alert('Configuración cancelada: el código debe tener al menos 8 caracteres.'); return; }
    props.setProperty('CODIGO', r.getResponseText().trim());
  }
  if (!props.getProperty('LIMITE_DIARIO')) props.setProperty('LIMITE_DIARIO', String(LIMITE_DIARIO_PREDETERMINADO));
  SpreadsheetApp.getUi().alert('Listo. Código de acceso del equipo: ' + props.getProperty('CODIGO') +
    '\n\nSiguiente paso: menú CMR-27 > 2. Guardar clave de la API de Claude, y luego Implementar > Nueva implementación > Aplicación web.');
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

function cambiarCodigo() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Nuevo código de acceso', 'Mínimo 8 caracteres. Debe coincidir con el código con que se cifran los documentos del sitio (pida a Claude que vuelva a cifrarlos).', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var c = r.getResponseText().trim();
  if (c.length < 8) { ui.alert('Muy corto (mínimo 8 caracteres).'); return; }
  PropertiesService.getScriptProperties().setProperty('CODIGO', c);
  ui.alert('Código cambiado.');
}

function mostrarCodigo() {
  var p = PropertiesService.getScriptProperties();
  SpreadsheetApp.getUi().alert('Código de acceso: ' + p.getProperty('CODIGO') +
    '\nLlamadas a Claude hoy: ' + (Number(p.getProperty('USO_' + hoy_())) || 0) + ' de ' + p.getProperty('LIMITE_DIARIO') +
    '\nClave de Claude guardada: ' + (p.getProperty('ANTHROPIC_API_KEY') ? 'sí' : 'no'));
}

// ---------------------------------------------------------------- Web

function doGet(e) {
  if (e && e.parameter && e.parameter.prueba) {
    // Diagnóstico sin datos sensibles: /exec?prueba=1
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var p = PropertiesService.getScriptProperties();
      Object.keys(HOJAS).forEach(function (k) { hoja_(ss, HOJAS[k]); });
      return json_({ ok: true, version: 2, posiciones: true, hoja: ss ? ss.getName() : null, codigoConfigurado: !!p.getProperty('CODIGO'), claveClaude: !!p.getProperty('ANTHROPIC_API_KEY') });
    } catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
  }
  return json_({ ok: true, servicio: 'consulta-cmr27' });
}

function doPost(e) {
  try { return atender_(e); }
  catch (err) { return json_({ ok: false, codigo: 'error_servidor', mensaje: String(err && err.message || err) }); }
}

function atender_(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, codigo: 'solicitud_invalida' }); }
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('CODIGO')) {
    return json_({ ok: false, codigo: 'sin_codigo', mensaje: 'El servidor del equipo no tiene el código configurado. En la Hoja: menú CMR-27 › 1. Configurar, y luego publique una nueva versión de la implementación.' });
  }
  if (!req || String(req.codigo || '') !== props.getProperty('CODIGO')) {
    return json_({ ok: false, codigo: 'codigo_invalido' });
  }
  {
    switch (req.accion) {
      case 'estado': return json_(estado_());
      case 'anotacion': return json_(conBloqueo_(function () { return guardarAnotacion_(req); }));
      case 'comentar': return json_(conBloqueo_(function () { return comentar_(req); }));
      case 'posicion': return json_(conBloqueo_(function () { return guardarPosicion_(req); }));
      case 'borrarComentario': return json_(conBloqueo_(function () { return borrarComentario_(req); }));
      case 'claude': return json_(claude_(req, props));
      default: return json_({ ok: false, codigo: 'accion_desconocida' });
    }
  }
}

// ---------------------------------------------------------------- Datos compartidos

function estado_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ult = {};
  filas_(ss, HOJAS.POS).forEach(function (r) { ult[r.clave] = r; }); // las filas se agregan en orden, la última gana
  var posiciones = Object.keys(ult).map(function (k) { return ult[k]; });
  return { ok: true, anotaciones: filas_(ss, HOJAS.ANOT), comentarios: filas_(ss, HOJAS.COM), personas: filas_(ss, HOJAS.PER), posiciones: posiciones };
}

function guardarAnotacion_(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var clave = texto_(req.clave, 200);
  if (!/^[A-Za-z0-9_~.-]+$/.test(clave)) return { ok: false, codigo: 'clave_invalida' };
  var d = req.datos || {};
  persona_(ss, req.yo, req.nombre);
  upsert_(ss, HOJAS.ANOT, clave, {
    clave: clave, categoria: ['revisar', 'cuestionario', ''].indexOf(d.categoria || '') >= 0 ? (d.categoria || '') : '',
    por: texto_(d.por, 64), actualizado: texto_(d.actualizado, 40), resumen: texto_(d.resumen, 1500),
    resumenPor: texto_(d.resumenPor, 64), resumenFecha: texto_(d.resumenFecha, 40)
  });
  return estado_();
}

function comentar_(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var d = req.datos || {};
  var t = texto_(d.texto, 4000).trim();
  if (!t || !d.fila) return { ok: false, codigo: 'comentario_vacio' };
  persona_(ss, req.yo, req.nombre);
  var h = hoja_(ss, HOJAS.COM);
  h.appendRow(fila_(HOJAS.COM, { id: 'c' + Utilities.getUuid().replace(/-/g, '').slice(0, 16), fila: texto_(d.fila, 200), texto: t, autor: texto_(req.yo, 64), fecha: new Date().toISOString() }));
  return estado_();
}

function borrarComentario_(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var h = hoja_(ss, HOJAS.COM);
  var datos = h.getDataRange().getValues();
  for (var i = datos.length - 1; i >= 1; i--) {
    if (String(datos[i][0]) === String(req.id)) {
      if (String(datos[i][3]) !== String(req.yo)) return { ok: false, codigo: 'no_es_suyo' };
      h.deleteRow(i + 1);
      break;
    }
  }
  return estado_();
}

function guardarPosicion_(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var clave = texto_(req.clave, 40);
  if (!/^[0-9]{1,2}(\.[0-9]{1,2})?$/.test(clave)) return { ok: false, codigo: 'clave_invalida' };
  persona_(ss, req.yo, req.nombre);
  var t = texto_((req.datos || {}).texto, 20000);
  hoja_(ss, HOJAS.POS).appendRow(fila_(HOJAS.POS, { clave: clave, texto: t, por: texto_(req.yo, 64), fecha: new Date().toISOString() }));
  return estado_();
}
function persona_(ss, id, nombre) {
  id = texto_(id, 64); nombre = texto_(nombre, 80).trim();
  if (!id || !nombre) return;
  upsert_(ss, HOJAS.PER, id, { id: id, nombre: nombre, ultimaVez: new Date().toISOString() });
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

function texto_(v, max) { return String(v == null ? '' : v).slice(0, max); }
function hoy_() { return Utilities.formatDate(new Date(), 'America/Costa_Rica', 'yyyyMMdd'); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
