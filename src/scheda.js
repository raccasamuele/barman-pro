/*
 * La scheda di calcola_lista (MCP Apps): un solo file HTML, autosufficiente.
 *
 * L'host la carica in un iframe isolato e le parla con JSON-RPC su
 * postMessage: la scheda si presenta (ui/initialize), riceve il risultato
 * dello strumento (ui/notifications/tool-result) e lo disegna. Niente rete,
 * niente font esterni: il link all'app si apre chiedendolo all'host.
 *
 * Tutto il testo che arriva dal risultato entra con textContent, mai come
 * HTML: il nome dell'evento lo scrive un modello, e non e' markup fidato.
 */
export const SCHEDA_HTML = `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Barman PRO · Lista della spesa</title>
<style>
  :root {
    color-scheme: light;
    --bg: #eaf1fc; --panel: #ffffff; --sunken: #f2f6fd; --band: #e2ecff;
    --ink: #172b4b; --ink-soft: #4f607a; --ink-faint: #596b85;
    --line: #c7d6ed; --accent: #2563eb; --accent-ink: #1d4ed8; --on-accent: #ffffff;
    --warn: #8a5a00;
    --font: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: #0b1426; --panel: #17243a; --sunken: #101b2e; --band: #1e304b;
    --ink: #edf3ff; --ink-soft: #bdcbe0; --ink-faint: #9cacbf;
    --line: #30435e; --accent: #93b4ff; --accent-ink: #b7ceff; --on-accent: #102143;
    --warn: #f3c46b;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: transparent; }
  body { font: 14px/1.45 var(--font); color: var(--ink); }
  .scheda { background: var(--panel); border-radius: 18px; padding: 16px; overflow: hidden; }
  .attesa { color: var(--ink-faint); padding: 8px 0; }
  .attesa::before { content: ""; display: inline-block; width: 10px; height: 10px; margin-right: 8px;
    border-radius: 50%; background: var(--accent); animation: pulsa 1s ease-in-out infinite alternate; }
  @keyframes pulsa { from { opacity: .25 } to { opacity: 1 } }
  @media (prefers-reduced-motion: reduce) { .attesa::before { animation: none; } }
  .marchio { font-size: 12px; color: var(--ink-faint); letter-spacing: .01em; }
  h1 { font-size: 18px; font-weight: 600; letter-spacing: -.02em; margin: 2px 0 2px; }
  .sotto { color: var(--ink-soft); font-size: 13px; }
  .budget { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    background: var(--band); border-radius: 14px; padding: 12px 14px; margin: 14px 0 4px; }
  .budget .cifra { font-size: 28px; font-weight: 600; letter-spacing: -.03em; color: var(--accent-ink); }
  .budget .quota { color: var(--ink-soft); font-size: 13px; }
  .conteggi { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 0; padding: 0; list-style: none; }
  .conteggi li { background: var(--sunken); border: 1px solid var(--line); border-radius: 999px; padding: 2px 10px; font-size: 12px; color: var(--ink-soft); }
  h2 { font-size: 13px; font-weight: 600; color: var(--ink-soft); margin: 18px 0 4px; }
  ul.righe { list-style: none; margin: 0; padding: 0; }
  ul.righe li { display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 9px 0; border-bottom: 1px solid var(--line); }
  ul.righe li:last-child { border-bottom: 0; }
  .voce { min-width: 0; overflow-wrap: anywhere; }
  .qta { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .qta strong { font-weight: 600; }
  .qta small { display: block; color: var(--ink-faint); font-size: 12px; }
  .costo { color: var(--ink-faint); font-size: 12px; font-variant-numeric: tabular-nums; }
  .garnish { color: var(--ink-soft); }
  .avvisi { margin: 14px 0 0; padding: 10px 12px; border-radius: 12px; background: var(--sunken); color: var(--warn); font-size: 13px; }
  .azioni { margin-top: 16px; display: flex; gap: 8px; flex-wrap: wrap; }
  button { font: inherit; border: 0; border-radius: 14px; min-height: 44px; padding: 0 18px; cursor: pointer; }
  .primario { background: var(--accent); color: var(--on-accent); font-weight: 600; flex: 1 1 auto; }
  .secondario { background: var(--sunken); color: var(--accent-ink); border: 1px solid var(--line); }
  button:active { transform: scale(.98); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .nota { margin-top: 12px; font-size: 12px; color: var(--ink-faint); }
  .errore { color: var(--warn); }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main class="scheda" id="scheda" aria-live="polite">
  <p class="attesa" id="attesa">Calcolo della lista in corso…</p>
  <section id="lista" hidden>
    <div class="marchio">Barman PRO</div>
    <h1 id="titolo"></h1>
    <div class="sotto" id="sottotitolo"></div>
    <div class="budget">
      <span class="cifra" id="totale"></span>
      <span class="quota" id="quota"></span>
    </div>
    <ul class="conteggi" id="conteggi"></ul>
    <div id="gruppi"></div>
    <div class="avvisi" id="avvisi" hidden></div>
    <div class="azioni">
      <button class="primario" id="apri" type="button" hidden>Apri in Barman PRO</button>
      <button class="secondario" id="copia" type="button">Copia la lista</button>
    </div>
    <p class="nota" id="nota"></p>
  </section>
</main>
<script>
(function () {
  'use strict';
  var PROTOCOLLO = '2026-01-26';
  var prossimoId = 1, inAttesa = {}, ultimo = null;
  var el = function (id) { return document.getElementById(id); };

  function invia(msg) { window.parent.postMessage(msg, '*'); }
  function richiesta(method, params) {
    var id = prossimoId++;
    invia({ jsonrpc: '2.0', id: id, method: method, params: params || {} });
    return new Promise(function (ok, ko) { inAttesa[id] = { ok: ok, ko: ko }; });
  }
  function notifica(method, params) { invia({ jsonrpc: '2.0', method: method, params: params || {} }); }

  var euro = function (v) {
    try { return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(v); }
    catch (e) { return '€ ' + Number(v).toFixed(2); }
  };
  function nodo(tag, classe, testo) {
    var n = document.createElement(tag);
    if (classe) n.className = classe;
    if (testo != null) n.textContent = String(testo);
    return n;
  }

  function applicaContesto(ctx) {
    if (!ctx) return;
    if (ctx.theme === 'dark' || ctx.theme === 'light') document.documentElement.dataset.theme = ctx.theme;
  }
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    document.documentElement.dataset.theme = 'dark';
  }

  function disegna(r) {
    ultimo = r;
    el('attesa').hidden = true;
    el('lista').hidden = false;
    var ev = r.evento || {};
    el('titolo').textContent = ev.nome || 'Lista della spesa';
    el('sottotitolo').textContent = ev.ospiti + ' ospiti · ' + ev.bevitori + ' bevono alcol · ' + ev.nazione + ', fascia ' + ev.fascia;
    el('totale').textContent = euro(r.totale);
    el('quota').textContent = r.per_persona != null ? euro(r.per_persona) + ' a persona' : '';

    var c = r.conteggi || {}, cc = el('conteggi');
    cc.textContent = '';
    [[c.cocktail, 'cocktail'], [c.mocktail, 'mocktail'], [c.shot, 'shot'], [c.ghiaccio_kg, 'kg di ghiaccio']]
      .forEach(function (x) { if (x[0] > 0) cc.appendChild(nodo('li', null, x[0] + ' ' + x[1])); });

    var g = el('gruppi');
    g.textContent = '';
    (r.gruppi || []).forEach(function (gr) {
      g.appendChild(nodo('h2', null, gr.titolo));
      var ul = nodo('ul', 'righe');
      gr.righe.forEach(function (x) {
        var li = nodo('li');
        var sx = nodo('div', 'voce');
        sx.appendChild(nodo('div', null, x.voce));
        sx.appendChild(nodo('div', 'costo', euro(x.costo)));
        var dx = nodo('div', 'qta');
        dx.appendChild(nodo('strong', null, x.quantita));
        if (x.dettaglio) dx.appendChild(nodo('small', null, x.dettaglio));
        li.appendChild(sx); li.appendChild(dx);
        ul.appendChild(li);
      });
      g.appendChild(ul);
    });
    if (r.guarnizioni && r.guarnizioni.length) {
      g.appendChild(nodo('h2', null, 'Guarnizioni'));
      g.appendChild(nodo('p', 'garnish', r.guarnizioni.join(', ')));
    }

    var av = el('avvisi');
    av.hidden = !(r.avvisi && r.avvisi.length);
    av.textContent = (r.avvisi || []).join(' ');
    el('apri').hidden = !r.link;
    el('nota').textContent = r.nota || '';
    misura();
  }

  function testoCopia(r) {
    var out = [(r.evento.nome || 'Lista della spesa') + ' · ' + r.evento.ospiti + ' ospiti', 'Budget: ' + euro(r.totale)];
    r.gruppi.forEach(function (gr) {
      out.push('', gr.titolo);
      gr.righe.forEach(function (x) { out.push('- ' + x.voce + ': ' + x.quantita + (x.dettaglio ? ' (' + x.dettaglio + ')' : '')); });
    });
    if (r.guarnizioni.length) out.push('', 'Guarnizioni: ' + r.guarnizioni.join(', '));
    if (r.link) out.push('', r.link);
    return out.join('\\n');
  }

  el('apri').addEventListener('click', function () {
    if (!ultimo || !ultimo.link) return;
    richiesta('ui/open-link', { url: ultimo.link }).catch(function () { window.open(ultimo.link, '_blank', 'noopener'); });
  });
  el('copia').addEventListener('click', function () {
    if (!ultimo) return;
    var b = el('copia'), t = testoCopia(ultimo);
    var fatto = function () { b.textContent = 'Copiata'; setTimeout(function () { b.textContent = 'Copia la lista'; }, 1600); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(fatto, function () {});
  });

  function errore(testo) {
    el('attesa').hidden = false;
    el('attesa').className = 'errore';
    el('attesa').textContent = testo;
    el('lista').hidden = true;
    misura();
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var m = ev.data;
    if (!m || m.jsonrpc !== '2.0') return;
    if (m.id != null && !m.method) {                       // risposta a una nostra richiesta
      var p = inAttesa[m.id]; delete inAttesa[m.id];
      if (p) { if (m.error) p.ko(m.error); else p.ok(m.result); }
      return;
    }
    var par = m.params || {};
    switch (m.method) {
      case 'ui/notifications/tool-input':
        if (!ultimo) { el('attesa').hidden = false; }
        break;
      case 'ui/notifications/tool-result':
        if (par.isError) errore((par.content && par.content[0] && par.content[0].text) || 'Calcolo non riuscito.');
        else if (par.structuredContent) disegna(par.structuredContent);
        break;
      case 'ui/notifications/tool-cancelled':
        errore('Calcolo annullato.');
        break;
      case 'ui/notifications/host-context-changed':
        applicaContesto(par);
        break;
      case 'ui/resource-teardown':
        if (m.id != null) invia({ jsonrpc: '2.0', id: m.id, result: {} });
        break;
      default:
        if (m.id != null) invia({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Metodo non supportato' } });
    }
  });

  var ultimaAltezza = 0;
  function misura() {
    var h = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (h && h !== ultimaAltezza) {
      ultimaAltezza = h;
      notifica('ui/notifications/size-changed', { width: Math.ceil(document.documentElement.scrollWidth), height: h });
    }
  }
  if (window.ResizeObserver) new ResizeObserver(misura).observe(document.documentElement);

  richiesta('ui/initialize', {
    protocolVersion: PROTOCOLLO,
    appInfo: { name: 'barman-pro-lista', version: '1.0.0' },
    appCapabilities: {}
  }).then(function (res) {
    applicaContesto(res && res.hostContext);
    notifica('ui/notifications/initialized');
    misura();
  }, function () { notifica('ui/notifications/initialized'); });
})();
</script>
</body>
</html>
`;
