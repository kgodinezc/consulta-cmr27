// Conecta el portal con el servidor del equipo (Google Apps Script).
// Ofrece window.claude.use("db" | "user" | "sample") con la misma forma que usa la página:
//   db: anotaciones y comentarios compartidos (Hoja de Google), con sondeo cada 30 s.
//   user: identidad local (id aleatorio de este navegador + nombre que escribe la persona).
//   sample: preguntas a Claude; el ciclo de herramientas corre en el navegador y cada
//           llamada a la API pasa por el servidor, que guarda la clave.
(() => {
  "use strict";
  const API = (window.CONFIG && window.CONFIG.API_URL || "").trim();
  const K = { codigo: "cmr27.codigo", nombre: "cmr27.nombre", yo: "cmr27.yo" };
  const ls = {
    get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
    set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} },
  };
  let yo = ls.get(K.yo);
  if (!yo) { yo = "b" + Math.random().toString(36).slice(2, 12) + Date.now().toString(36); ls.set(K.yo, yo); }

  class Fallo extends Error { constructor(code, message) { super(message || code); this.code = code; } }
  const MAPA = { codigo_invalido: "not_granted", rate_limited: "rate_limited", limite_diario: "limite_diario", sin_clave: "sampling_disabled" };

  async function llamar(accion, extra = {}, signal) {
    const codigo = ls.get(K.codigo);
    if (!API || !codigo) throw new Fallo("not_granted");
    let r;
    try {
      r = await fetch(API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ accion, codigo, yo, nombre: ls.get(K.nombre), ...extra }), signal, redirect: "follow" });
    } catch (e) { if (e?.name === "AbortError") throw new Fallo("cancelled"); throw new Fallo("network", "Sin conexión con el servidor del equipo."); }
    let j; try { j = await r.json(); } catch { throw new Fallo("server", "Respuesta inválida del servidor del equipo."); }
    if (!j.ok) {
      throw new Fallo(MAPA[j.codigo] || j.codigo || "server", j.mensaje);
    }
    return j;
  }

  // ---------- Datos cifrados (data/*.bin + data/llave.json) ----------
  const b64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
  let meta = null;
  async function abrirLlave(codigo) {
    meta ??= await fetch("data/llave.json", { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error("sin llave"); return r.json(); });
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(codigo), "PBKDF2", false, ["deriveKey"]);
    const kek = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: b64(meta.salt), iterations: meta.iter }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const w = b64(meta.llave);
    const raw = await crypto.subtle.decrypt({ name: "AES-GCM", iv: w.slice(0, 12) }, kek, w.slice(12)); // falla si el código es incorrecto
    return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  }
  let llave = null;
  function obtenerLlave() {
    llave ??= (async () => {
      const c = ls.get(K.codigo);
      if (c) { try { return await abrirLlave(c); } catch { ls.set(K.codigo, ""); } }
      await dialogo("entrada"); // no vuelve: recarga la página al validar el código
      return new Promise(() => {});
    })();
    return llave;
  }
  async function datos(u) {
    const key = await obtenerLlave();
    const r = await fetch(u.replace(/\.json$/, ".bin"), { cache: "no-cache" });
    if (!r.ok) throw new Error(u);
    const buf = new Uint8Array(await r.arrayBuffer());
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf.slice(0, 12) }, key, buf.slice(12));
    const txt = await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
    return JSON.parse(txt);
  }

  // ---------- Estado compartido con sondeo ----------
  const subs = { anotaciones: new Set(), comentarios: new Set(), posiciones: new Set() };
  let ultimo = null, timer = null;
  const snap = (rows, idField) => ({ docs: rows.map((o) => { const { [idField]: id, ...rest } = o; const v = Object.fromEntries(Object.entries(rest).map(([k, x]) => [k, x === "" ? null : x])); return { id, data: () => v }; }) });
  function publicar(j) {
    ultimo = j;
    const a = snap(j.anotaciones || [], "clave"), c = snap(j.comentarios || [], "id"), po = snap(j.posiciones || [], "clave");
    po.soportado = Array.isArray(j.posiciones); // un Apps Script anterior no envía posiciones
    subs.anotaciones.forEach((f) => f(a)); subs.comentarios.forEach((f) => f(c)); subs.posiciones.forEach((f) => f(po));
  }
  async function refrescar() {
    clearTimeout(timer);
    try { publicar(await llamar("estado")); } catch (e) { if (e.code === "not_granted") return; }
    timer = setTimeout(refrescar, document.hidden ? 120000 : 30000);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && ls.get(K.codigo)) refrescar(); });
  async function escribir(accion, extra) {
    if (!ls.get(K.nombre)) await pedirNombre();
    publicar(await llamar(accion, extra));
  }

  const db = {
    collection(nombre) {
      return {
        onSnapshot(fn, onErr) {
          const set = subs[nombre]; if (!set) { onErr?.(new Fallo("not_found")); return () => {}; }
          set.add(fn);
          if (ultimo) setTimeout(() => publicar(ultimo), 0); else if (!timer) refrescar();
          return () => set.delete(fn);
        },
        doc(id) {
          return {
            set: (datos) => nombre === "anotaciones" ? escribir("anotacion", { clave: id, datos }) : nombre === "posiciones" ? escribir("posicion", { clave: id, datos }) : Promise.reject(new Fallo("not_supported")),
            delete: () => nombre === "comentarios" ? escribir("borrarComentario", { id }) : Promise.reject(new Fallo("not_supported")),
          };
        },
        add: (datos) => nombre === "comentarios" ? escribir("comentar", { datos }) : Promise.reject(new Fallo("not_supported")),
      };
    },
  };

  const user = {
    id: async () => yo,
    me: async () => ({ id: yo, name: ls.get(K.nombre) }),
    isOwner: async () => false,
    canEdit: async () => false,
    can: async (n) => n === "data.write" ? !!ls.get(K.codigo) : null,
    profiles: async (ids) => {
      const per = new Map((ultimo?.personas || []).map((p) => [p.id, p.nombre]));
      if (ls.get(K.nombre)) per.set(yo, ls.get(K.nombre));
      return Object.fromEntries(ids.map((id) => [id, { id, name: per.get(id) || "" }]));
    },
  };

  // ---------- Claude ----------
  async function sample(input, opts = {}) {
    let system, messages;
    if (typeof input === "string") messages = [{ role: "user", content: input }];
    else {
      messages = input.map((m) => ({ role: m.role, content: m.content }));
      // La primera instrucción larga de la página va como system (se cachea mejor y tiene más autoridad).
      if (messages.length > 1 && messages[0].role === "user" && messages[1].role === "user") system = messages.shift().content;
    }
    const tools = (opts.tools || []).map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema || { type: "object", properties: {} } }));
    const porNombre = new Map((opts.tools || []).map((t) => [t.name, t]));
    let texto = "";
    for (let paso = 0; paso < 14; paso++) {
      if (opts.signal?.aborted) throw Object.assign(new Fallo("cancelled"), { text: texto });
      let r;
      try { r = await llamar("claude", { cuerpo: { system, messages, tools, esfuerzo: opts.modelTier === "quick" ? "low" : "medium" } }, opts.signal); }
      catch (e) { e.text = texto; throw e; }
      const content = r.content || [];
      messages.push({ role: "assistant", content }); // se devuelve tal cual (incluye bloques de razonamiento)
      const parte = content.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (parte) { texto = texto ? texto + "\n\n" + parte : parte; opts.onText?.({ text: texto, delta: parte }); }
      if (r.stop_reason === "refusal") throw Object.assign(new Fallo("refused", "Claude no respondió esta consulta."), { text: texto });
      if (r.stop_reason !== "tool_use") return { text: texto, truncated: r.stop_reason === "max_tokens" };
      const usos = content.filter((b) => b.type === "tool_use");
      const resultados = await Promise.all(usos.map(async (u) => {
        const t = porNombre.get(u.name);
        try {
          if (!t) throw new Error("herramienta desconocida: " + u.name);
          const out = await t.execute(u.input || {});
          return { type: "tool_result", tool_use_id: u.id, content: typeof out === "string" ? out : JSON.stringify(out) };
        } catch (e) { return { type: "tool_result", tool_use_id: u.id, content: String(e?.message || e), is_error: true }; }
      }));
      messages.push({ role: "user", content: resultados });
    }
    return { text: texto, truncated: true };
  }
  sample.json = async (input, opts) => JSON.parse((await sample(input, opts)).text);
  sample.limits = async () => ({ images: false });

  // ---------- Acceso del equipo (código y nombre) ----------
  const css = `#equipo{position:fixed;right:12px;bottom:12px;z-index:50;font:500 13px/1.3 var(--body,system-ui)}
#equipo button{font:inherit;border:1px solid var(--line,#ccc);background:var(--surface,#fff);color:var(--fg,#16202b);border-radius:999px;padding:7px 12px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.12)}
#equipoDlg{font:14px/1.45 var(--body,system-ui);border:1px solid var(--line,#ccc);border-radius:10px;padding:20px;max-width:380px;width:calc(100% - 32px);background:var(--surface,#fff);color:var(--fg,#16202b)}
#equipoDlg::backdrop{background:rgba(0,0,0,.35)}
#equipoDlg label{display:block;margin:10px 0 4px;font-size:13px}
#equipoDlg input{width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--line,#ccc);border-radius:6px;font:inherit;background:transparent;color:inherit}
#equipoDlg .acc{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}
#equipoDlg .acc button{padding:7px 12px;border-radius:6px;border:1px solid var(--line,#ccc);background:transparent;color:inherit;font:inherit;cursor:pointer}
#equipoDlg .acc button.pri{background:var(--accent,#0b57d0);border-color:var(--accent,#0b57d0);color:#fff}
#equipoDlg p{margin:0;font-size:13px;color:var(--muted,#666)}`;
  function estilos() { if (document.getElementById("equipoCss")) return; const st = document.createElement("style"); st.id = "equipoCss"; st.textContent = css; document.head.append(st); }
  let dlgResolver = null;
  // modo: "entrada" (obligatorio para ver el portal), "nombre" (solo el nombre), "completo"
  function dialogo(modo) {
    let d = document.getElementById("equipoDlg");
    if (!d) {
      estilos();
      d = document.createElement("dialog"); d.id = "equipoDlg";
      d.innerHTML = `<form method="dialog"><h3 style="margin:0 0 6px;font-size:16px">Consulta CMR-27 · acceso del equipo</h3>
<p id="eqIntro"></p>
<div id="eqBloqueCodigo"><label for="eqCodigo">Código de acceso</label><input id="eqCodigo" autocomplete="off" spellcheck="false"></div>
<label for="eqNombre">Su nombre (visible en sus comentarios)</label><input id="eqNombre" autocomplete="name" maxlength="80">
<p id="eqError" style="color:#b3261e;margin-top:8px"></p>
<div class="acc"><button id="eqSalir" type="button">Salir</button><button type="button" id="eqCancel">Cancelar</button><button class="pri" id="eqOk">Entrar</button></div></form>`;
      document.body.append(d);
      d.addEventListener("cancel", (ev) => { if (d.dataset.modo === "entrada") ev.preventDefault(); else { dlgResolver?.(false); dlgResolver = null; } });
      d.querySelector("#eqCancel").onclick = () => { d.close(); dlgResolver?.(false); dlgResolver = null; };
      d.querySelector("#eqSalir").onclick = () => { ls.set(K.codigo, ""); location.reload(); };
      d.querySelector("form").onsubmit = async (ev) => {
        ev.preventDefault();
        const c = d.querySelector("#eqCodigo").value.trim(), n = d.querySelector("#eqNombre").value.trim();
        const err = d.querySelector("#eqError"); err.textContent = "";
        if (!n) { err.textContent = "Escriba su nombre."; return; }
        ls.set(K.nombre, n);
        if (d.dataset.modo !== "nombre" && c !== ls.get(K.codigo)) {
          d.querySelector("#eqOk").disabled = true; err.textContent = "Verificando…";
          try { await abrirLlave(c); } catch { err.textContent = "Código incorrecto."; d.querySelector("#eqOk").disabled = false; return; }
          ls.set(K.codigo, c); location.reload(); return;
        }
        d.close(); pintar(); dlgResolver?.(true); dlgResolver = null;
      };
    }
    d.dataset.modo = modo;
    d.querySelector("#eqIntro").textContent = modo === "entrada" ? "Este portal es para el equipo que prepara la CMR-27. Ingrese el código de acceso que le compartieron." : modo === "nombre" ? "Antes de guardar, indique su nombre para que el equipo sepa quién comenta." : "Puede cambiar su nombre o el código de acceso.";
    d.querySelector("#eqBloqueCodigo").hidden = modo === "nombre";
    d.querySelector("#eqCodigo").value = ls.get(K.codigo);
    d.querySelector("#eqNombre").value = ls.get(K.nombre);
    d.querySelector("#eqError").textContent = "";
    d.querySelector("#eqOk").disabled = false;
    d.querySelector("#eqOk").textContent = modo === "entrada" ? "Entrar" : "Guardar";
    d.querySelector("#eqCancel").hidden = modo === "entrada";
    d.querySelector("#eqSalir").hidden = modo !== "completo" || !ls.get(K.codigo);
    if (!d.open) d.showModal();
    return new Promise((res) => { dlgResolver = res; });
  }
  function pedirNombre() { return dialogo("nombre").then((ok) => { if (!ok) throw new Fallo("cancelled", "Se necesita su nombre para guardar."); }); }
  function pintar() {
    if (!ls.get(K.codigo)) return;
    let b = document.getElementById("equipo");
    if (!b) {
      estilos();
      b = document.createElement("div"); b.id = "equipo"; b.innerHTML = `<button type="button"></button>`;
      document.body.append(b); b.firstChild.onclick = () => dialogo("completo");
    }
    b.firstChild.textContent = "Equipo: " + (ls.get(K.nombre) || "sin nombre");
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", pintar); else pintar();

  const tiene = () => !!(API && ls.get(K.codigo));
  window.claude = {
    use: async (n) => {
      if (!tiene()) return null;
      return n === "db" ? db : n === "user" ? user : n === "sample" ? sample : null;
    },
  };
  window.equipo = { abrir: () => dialogo("completo"), conectado: tiene, datos };
})();
