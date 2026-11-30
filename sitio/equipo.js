// Conecta el portal con el servidor del equipo (Google Apps Script).
// Cada persona entra con su código personal; el servidor responde con su perfil, sus permisos
// (comentar, categorizar, claude, moderar, admin) y la llave para abrir los documentos cifrados.
// Ofrece window.claude.use("db" | "user" | "sample") con la forma que usa la página:
//   db: anotaciones y comentarios compartidos (Hoja de Google), con sondeo cada 30 s.
//   user: perfil del usuario y nombres del equipo.
//   sample: preguntas a Claude; el ciclo de herramientas corre en el navegador y cada
//           llamada a la API pasa por el servidor, que guarda la clave.
(() => {
  "use strict";
  const API = (window.CONFIG && window.CONFIG.API_URL || "").trim();
  const K = { codigo: "cmr27.codigo" };
  const ls = {
    get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
    set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} },
  };
  ls.set("cmr27.nombre", ""); ls.set("cmr27.yo", ""); // restos de la versión con código compartido
  let perfil = null; // { id, nombre, permisos }
  const P = () => perfil?.permisos || {};

  class Fallo extends Error { constructor(code, message) { super(message || code); this.code = code; } }
  const MAPA = { codigo_invalido: "not_granted", rate_limited: "rate_limited", limite_diario: "limite_diario", sin_clave: "sampling_disabled" };

  async function llamar(accion, extra = {}, signal, codigo = ls.get(K.codigo)) {
    if (!API) throw new Fallo("sin_servidor", "Falta configurar el servidor del equipo (config.js).");
    if (!codigo) throw new Fallo("not_granted");
    let r;
    try {
      r = await fetch(API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ accion, codigo, ...extra }), signal, redirect: "follow" });
    } catch (e) { if (e?.name === "AbortError") throw new Fallo("cancelled"); throw new Fallo("network", "Sin conexión con el servidor del equipo."); }
    let j; try { j = await r.json(); } catch { throw new Fallo("server", "Respuesta inválida del servidor del equipo."); }
    if (!j.ok) throw new Fallo(MAPA[j.codigo] || j.codigo || "server", j.mensaje);
    return j;
  }

  // ---------- Entrada y datos cifrados ----------
  const b64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
  let llave = null;
  async function entrar(codigo) {
    const j = await llamar("entrar", {}, undefined, codigo);
    if (!j.llave) throw new Fallo("sin_llave", "El servidor no tiene la llave de datos. Pida al administrador que la guarde (menú CMR-27 de la Hoja).");
    perfil = j.usuario;
    return crypto.subtle.importKey("raw", b64(j.llave), "AES-GCM", false, ["decrypt"]);
  }
  function obtenerLlave() {
    llave ??= (async () => {
      const c = ls.get(K.codigo);
      if (c) {
        try { const k = await entrar(c); pintar(); return k; }
        catch (e) { if (e.code === "not_granted") ls.set(K.codigo, ""); else { await dialogo("entrada", e.message); return new Promise(() => {}); } }
      }
      await dialogo("entrada"); // al validar el código, la página se recarga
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
    return JSON.parse(await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
  }

  // ---------- Estado compartido con sondeo ----------
  const subs = { anotaciones: new Set(), comentarios: new Set() };
  let ultimo = null, timer = null;
  const snap = (rows, idField) => ({ docs: rows.map((o) => { const { [idField]: id, ...rest } = o; const v = Object.fromEntries(Object.entries(rest).map(([k, x]) => [k, x === "" ? null : x])); return { id, data: () => v }; }) });
  function publicar(j) {
    ultimo = j;
    const a = snap(j.anotaciones || [], "clave"), c = snap(j.comentarios || [], "id");
    subs.anotaciones.forEach((f) => f(a)); subs.comentarios.forEach((f) => f(c));
  }
  async function refrescar() {
    clearTimeout(timer);
    try { publicar(await llamar("estado")); } catch (e) { if (e.code === "not_granted") return; }
    timer = setTimeout(refrescar, document.hidden ? 120000 : 30000);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && perfil) refrescar(); });
  async function escribir(accion, extra) { publicar(await llamar(accion, extra)); }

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
            set: (datos) => nombre === "anotaciones" ? escribir("anotacion", { clave: id, datos }) : Promise.reject(new Fallo("not_supported")),
            delete: () => nombre === "comentarios" ? escribir("borrarComentario", { id }) : Promise.reject(new Fallo("not_supported")),
          };
        },
        add: (datos) => nombre === "comentarios" ? escribir("comentar", { datos }) : Promise.reject(new Fallo("not_supported")),
      };
    },
  };

  const user = {
    id: async () => perfil?.id || null,
    me: async () => ({ id: perfil?.id, name: perfil?.nombre || "" }),
    isOwner: async () => !!P().admin,
    canEdit: async () => !!P().admin,
    can: async (n) => n === "data.write" ? !!(P().comentar || P().categorizar) : null,
    profiles: async (ids) => {
      const per = new Map((ultimo?.personas || []).map((p) => [p.id, p.nombre]));
      if (perfil) per.set(perfil.id, perfil.nombre);
      return Object.fromEntries(ids.map((id) => [id, { id, name: per.get(id) || "" }]));
    },
  };

  // ---------- Claude ----------
  async function sample(input, opts = {}) {
    let system, messages;
    if (typeof input === "string") messages = [{ role: "user", content: input }];
    else {
      messages = input.map((m) => ({ role: m.role, content: m.content }));
      // La primera instrucción larga de la página va como system.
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

  // ---------- Interfaz: entrada, perfil y panel de usuarios ----------
  const css = `#equipo{position:fixed;right:12px;bottom:12px;z-index:50;font:500 13px/1.3 var(--body,system-ui)}
#equipo>button{font:inherit;border:1px solid var(--line,#ccc);background:var(--surface,#fff);color:var(--fg,#16202b);border-radius:999px;padding:7px 12px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.12)}
.eqDlg{font:14px/1.45 var(--body,system-ui);border:1px solid var(--line,#ccc);border-radius:10px;padding:20px;max-width:380px;width:calc(100% - 32px);background:var(--surface,#fff);color:var(--fg,#16202b)}
.eqDlg.ancho{max-width:860px}
.eqDlg::backdrop{background:rgba(0,0,0,.35)}
.eqDlg h3{margin:0 0 6px;font-size:16px}
.eqDlg label.campo{display:block;margin:10px 0 4px;font-size:13px}
.eqDlg input[type=text],.eqDlg input:not([type]){width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--line,#ccc);border-radius:6px;font:inherit;background:transparent;color:inherit}
.eqDlg .acc{display:flex;gap:8px;justify-content:flex-end;margin-top:14px;flex-wrap:wrap}
.eqDlg button{padding:6px 11px;border-radius:6px;border:1px solid var(--line,#ccc);background:transparent;color:inherit;font:inherit;cursor:pointer}
.eqDlg button.pri{background:var(--accent,#0b57d0);border-color:var(--accent,#0b57d0);color:#fff}
.eqDlg button:disabled{opacity:.5;cursor:default}
.eqDlg p{margin:0;font-size:13px;color:var(--muted,#666)}
.eqDlg .err{color:#b3261e;margin-top:8px}
.eqDlg .ok{color:var(--ok,#1d7a46)}
.eqDlg .chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.eqDlg .chips span{font-size:12px;padding:2px 8px;border-radius:999px;background:var(--sunk,#eef);color:var(--fg,#222)}
.eqTabla{overflow-x:auto;margin-top:12px;border:1px solid var(--line,#ccc);border-radius:8px}
.eqTabla table{border-collapse:collapse;width:100%;font-size:13px}
.eqTabla th,.eqTabla td{padding:7px 8px;border-bottom:1px solid var(--line,#ddd);text-align:center;white-space:nowrap}
.eqTabla th:first-child,.eqTabla td:first-child{text-align:left}
.eqTabla tr.inactivo td{opacity:.55}
.eqNuevo{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px;font-size:13px}
.eqNuevo input[type=text]{flex:1 1 180px;width:auto}
.eqCodigo{margin-top:12px;padding:10px 12px;border-radius:8px;background:var(--warn-soft,#fff3dc);font-size:13px}
.eqCodigo code{font:600 14px var(--mono,monospace);user-select:all}`;
  function estilos() { if (document.getElementById("equipoCss")) return; const st = document.createElement("style"); st.id = "equipoCss"; st.textContent = css; document.head.append(st); }
  const h = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k.startsWith("on")) n[k] = v; else if (v === true) n.setAttribute(k, ""); else if (v !== false && v != null) n.setAttribute(k, v); } n.append(...kids.flat().filter((x) => x != null && x !== false)); return n; };
  const NOMBRES = { comentar: "Comentar", categorizar: "Categorizar y resumir", claude: "Preguntar a Claude", moderar: "Moderar comentarios", admin: "Administrar usuarios" };
  const CORTOS = { comentar: "Comentar", categorizar: "Categorizar", claude: "Claude", moderar: "Moderar", admin: "Admin" };
  function dlg(id, ancho) {
    estilos();
    let d = document.getElementById(id);
    if (!d) { d = h("dialog", { id, class: "eqDlg" + (ancho ? " ancho" : "") }); document.body.append(d); }
    if (d.open) d.close();
    return d;
  }

  function dialogo(modo, aviso) {
    if (modo === "admin") return panelUsuarios();
    const d = dlg("equipoDlg");
    if (modo === "entrada") {
      const inp = h("input", { id: "eqCodigo", autocomplete: "off", spellcheck: "false", placeholder: "cmr-xxxx-xxxx-xxxx" });
      const err = h("p", { class: "err" }, aviso || "");
      const ok = h("button", { class: "pri", id: "eqOk", type: "submit" }, "Entrar");
      const form = h("form", { onsubmit: async (ev) => {
        ev.preventDefault(); const c = inp.value.trim(); if (!c) return;
        ok.disabled = true; err.textContent = "Verificando…";
        try { await entrar(c); ls.set(K.codigo, c); location.reload(); }
        catch (e) { err.textContent = e.code === "not_granted" ? "Código incorrecto o usuario desactivado." : e.message; ok.disabled = false; }
      } },
        h("h3", {}, "Consulta CMR-27 · acceso del equipo"),
        h("p", { id: "eqIntro" }, "Este portal es para el equipo que prepara la CMR-27. Ingrese su código personal; si no lo tiene, pídalo al administrador."),
        h("label", { class: "campo", for: "eqCodigo" }, "Código personal"), inp, err,
        h("div", { class: "acc" }, ok));
      d.replaceChildren(form);
      d.oncancel = (ev) => ev.preventDefault();
      d.showModal(); inp.focus();
      return new Promise(() => {});
    }
    // perfil
    const permisos = Object.keys(NOMBRES).filter((k) => P()[k]);
    d.replaceChildren(h("div", {},
      h("h3", {}, perfil?.nombre || "Equipo"),
      h("p", {}, "Todo usuario puede buscar y leer los documentos. Sus permisos adicionales:"),
      h("div", { class: "chips" }, permisos.length ? permisos.map((k) => h("span", {}, NOMBRES[k])) : h("span", {}, "solo lectura")),
      h("div", { class: "acc" },
        P().admin ? h("button", { class: "pri", onclick: () => { d.close(); panelUsuarios(); } }, "Administrar usuarios") : null,
        h("button", { onclick: () => { ls.set(K.codigo, ""); location.reload(); } }, "Salir"),
        h("button", { onclick: () => d.close() }, "Cerrar"))));
    d.oncancel = null;
    d.showModal();
  }

  async function panelUsuarios() {
    const d = dlg("equipoAdmin", true);
    const estado = h("p", { "aria-live": "polite" }, "Cargando usuarios…");
    const tbody = h("tbody");
    const codigoBox = h("div");
    const mostrarCodigo = (u) => {
      const code = h("code", {}, u.codigo);
      const copiar = h("button", { type: "button", onclick: async () => { try { await navigator.clipboard.writeText(u.codigo); copiar.textContent = "Copiado"; } catch { copiar.textContent = "Selecciónelo y cópielo"; } } }, "Copiar");
      codigoBox.replaceChildren(h("div", { class: "eqCodigo" }, "Código personal de ", h("b", {}, u.nombre), ": ", code, " ", copiar,
        h("div", { style: "margin-top:4px" }, "Cópielo y envíeselo ahora: no se vuelve a mostrar. Si se pierde, genere uno nuevo.")));
    };
    const fallo = (e) => { estado.className = "err"; estado.textContent = e.message && e.message !== e.code ? e.message : "No se pudo guardar (" + e.code + ")."; };
    let lista = [];
    const pintarTabla = () => {
      tbody.replaceChildren(...lista.map((u) => {
        const propio = u.id === perfil?.id;
        const guardar = async (cambios) => {
          estado.className = ""; estado.textContent = "Guardando…";
          try {
            const j = await llamar("guardarUsuario", { datos: { id: u.id, nombre: u.nombre, activo: u.activo, permisos: u.permisos, ...cambios } });
            lista = j.usuarios; pintarTabla(); if (j.usuario.codigo) mostrarCodigo(j.usuario);
            estado.className = "ok"; estado.textContent = "Guardado.";
          } catch (e) { fallo(e); pintarTabla(); }
        };
        const casilla = (k) => h("td", {}, h("input", { type: "checkbox", "aria-label": NOMBRES[k] + " · " + u.nombre, checked: !!u.permisos[k], disabled: propio && k === "admin",
          onchange: (ev) => guardar({ permisos: { ...u.permisos, [k]: ev.target.checked } }) }));
        return h("tr", { class: u.activo ? "" : "inactivo" },
          h("td", {}, h("b", {}, u.nombre), propio ? " (usted)" : ""),
          ...Object.keys(NOMBRES).map(casilla),
          h("td", {}, h("input", { type: "checkbox", "aria-label": "Activo · " + u.nombre, checked: u.activo, disabled: propio, onchange: (ev) => guardar({ activo: ev.target.checked }) })),
          h("td", { style: "font-size:12px;color:var(--muted,#666)" }, u.ultimaVez ? new Date(u.ultimaVez).toLocaleDateString("es-CR", { day: "numeric", month: "short" }) : "nunca"),
          h("td", {},
            h("button", { type: "button", onclick: () => { if (confirm("¿Generar un código nuevo para " + u.nombre + "? El anterior dejará de funcionar.")) guardar({ nuevoCodigo: true }); } }, "Nuevo código"), " ",
            propio ? null : h("button", { type: "button", onclick: async () => {
              if (!confirm("¿Borrar a " + u.nombre + "? Sus comentarios se conservan.")) return;
              estado.textContent = "Borrando…";
              try { lista = (await llamar("borrarUsuario", { id: u.id })).usuarios; pintarTabla(); estado.className = "ok"; estado.textContent = "Usuario borrado."; } catch (e) { fallo(e); }
            } }, "Borrar")));
      }));
    };
    const nombre = h("input", { type: "text", placeholder: "Nombre de la persona", maxlength: "80", "aria-label": "Nombre del nuevo usuario" });
    const nuevos = Object.fromEntries(Object.keys(NOMBRES).map((k) => [k, h("input", { type: "checkbox", checked: k === "comentar" || k === "categorizar" || k === "claude" })]));
    const crear = h("button", { class: "pri", type: "submit" }, "Crear usuario");
    d.replaceChildren(h("div", {},
      h("h3", {}, "Usuarios y permisos"),
      h("p", {}, "Todo usuario activo puede buscar y leer. Marque qué más puede hacer cada persona; los cambios se guardan al instante y el servidor los aplica en cada acción."),
      h("div", { class: "eqTabla" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Usuario"), ...Object.keys(NOMBRES).map((k) => h("th", { title: NOMBRES[k] }, CORTOS[k])), h("th", {}, "Activo"), h("th", {}, "Última entrada"), h("th", {}, ""))),
        tbody)),
      h("form", { class: "eqNuevo", onsubmit: async (ev) => {
        ev.preventDefault(); const n = nombre.value.trim(); if (!n) { nombre.focus(); return; }
        crear.disabled = true; estado.className = ""; estado.textContent = "Creando…";
        try {
          const j = await llamar("guardarUsuario", { datos: { nombre: n, activo: true, permisos: Object.fromEntries(Object.entries(nuevos).map(([k, c]) => [k, c.checked])) } });
          lista = j.usuarios; pintarTabla(); mostrarCodigo(j.usuario); nombre.value = ""; estado.className = "ok"; estado.textContent = "Usuario creado.";
        } catch (e) { fallo(e); }
        crear.disabled = false;
      } }, nombre, ...Object.keys(NOMBRES).map((k) => h("label", { title: NOMBRES[k] }, nuevos[k], " " + CORTOS[k])), crear),
      codigoBox, h("div", { style: "margin-top:10px" }, estado),
      h("div", { class: "acc" }, h("button", { type: "button", onclick: () => d.close() }, "Cerrar"))));
    d.oncancel = null;
    d.showModal();
    try { lista = (await llamar("usuarios")).usuarios; pintarTabla(); estado.textContent = ""; } catch (e) { fallo(e); }
  }

  function pintar() {
    if (!perfil) return;
    let b = document.getElementById("equipo");
    if (!b) {
      estilos();
      b = h("div", { id: "equipo" }, h("button", { type: "button", onclick: () => dialogo("perfil") }));
      document.body.append(b);
    }
    b.firstChild.textContent = (perfil.nombre || "Equipo") + (P().admin ? " · administrar" : "");
  }

  const listo = () => obtenerLlave().then(() => true);
  window.claude = {
    use: async (n) => {
      if (!API) return null;
      await listo();
      return n === "db" ? db : n === "user" ? user : n === "sample" ? (P().claude ? sample : null) : null;
    },
  };
  window.equipo = { abrir: () => dialogo("perfil"), usuarios: () => panelUsuarios(), permisos: () => ({ ...P() }), datos };
})();
