import { test, expect } from '@playwright/test';
import { openApp, toNumber } from './helpers.js';
import { calcolaLista } from '../src/mcp.js';
import { SCHEDA_HTML } from '../src/scheda.js';

/**
 * Il server MCP visto dall'utente.
 *
 * Due promesse da mantenere. Il link "Apri in Barman PRO" deve aprire nell'app
 * lo STESSO evento, con lo stesso totale che l'agente ha mostrato in chat. E
 * la scheda deve disegnarsi dentro un host MCP Apps, che qui si simula: un
 * iframe isolato che le parla con JSON-RPC su postMessage, come fa un client
 * vero.
 */

const ARGOMENTI = {
  ospiti: 70, nome_evento: 'Laurea di Marta',
  cocktail: { Negroni: 2, Spritz: 4, Mojito: 2 },
  mocktail: { 'Virgin Mojito': 1 },
  shot: { Sambuca: 1 },
  vini_birre: { bollicine: 1 },
  percentuale_bevitori: 85, nazione: 'Francia', fascia: 'alta',
};

test('il link dello strumento apre lo stesso evento, con lo stesso totale', async ({ page }) => {
  const r = calcolaLista(ARGOMENTI, 'http://127.0.0.1:8099');
  expect(r.link).toContain('#e=v1.');

  await openApp(page);
  page.on('dialog', (d) => d.accept());
  await page.evaluate((u) => window.bpChiediApriLink(u.split('#e=')[1]), r.link);
  await page.waitForTimeout(400);

  const app = await page.evaluate(() => {
    window.calcolaSpesa(true);
    return {
      nome: bpCfgNomeEvento,
      ospiti: document.getElementById('ospiti').value,
      totale: document.getElementById('budget-amount').textContent,
    };
  });
  expect(app.nome).toBe('Laurea di Marta');
  expect(app.ospiti).toBe('70');
  expect(toNumber(app.totale), `in chat ${r.totale}, nell'app ${app.totale}`).toBe(r.totale);
});

/* Un host minimo: carica la scheda in un iframe sandbox, risponde a
   ui/initialize, manda il risultato e registra cosa la scheda chiede. */
async function host(page, { tema = 'light', risultato }) {
  /* Una pagina con un'origine vera: un srcdoc sandbox dentro about:blank fa
     chiudere la pagina a Chromium, e comunque un host vero non e' about:blank. */
  await page.route('https://host.prova/', (r) => r.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><body style="margin:0;background:#888"><iframe id="f" sandbox="allow-scripts" style="width:420px;height:900px;border:0"></iframe></body>',
  }));
  await page.goto('https://host.prova/');
  await page.evaluate(({ html, tema, risultato }) => {
    window.ricevuti = [];
    const f = document.getElementById('f');
    window.addEventListener('message', (ev) => {
      if (ev.source !== f.contentWindow) return;
      const m = ev.data;
      window.ricevuti.push(m);
      const rispondi = (result) => f.contentWindow.postMessage({ jsonrpc: '2.0', id: m.id, result }, '*');
      if (m.method === 'ui/initialize') {
        rispondi({ protocolVersion: '2026-01-26', hostInfo: { name: 'host-di-prova', version: '0' }, hostCapabilities: { openLinks: {} }, hostContext: { theme: tema } });
      } else if (m.method === 'ui/notifications/initialized') {
        f.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: risultato }, '*');
      } else if (m.method === 'ui/open-link') {
        rispondi({});
      }
    });
    f.srcdoc = html;
  }, { html: SCHEDA_HTML, tema, risultato });
  return page.frameLocator('#f');
}

const risultatoDi = (args) => {
  const r = calcolaLista(args);
  return { content: [{ type: 'text', text: '' }], structuredContent: r };
};

test('la scheda si presenta all\'host e disegna lista e budget', async ({ page }) => {
  const res = risultatoDi(ARGOMENTI);
  const f = await host(page, { risultato: res });

  await expect(f.locator('#titolo')).toHaveText('Laurea di Marta');
  await expect(f.locator('#sottotitolo')).toContainText('70 ospiti');
  const totale = await f.locator('#totale').textContent();
  expect(toNumber(totale)).toBe(res.structuredContent.totale);

  // Un gruppo per ogni gruppo del risultato, una riga per ogni voce.
  const gruppi = res.structuredContent.gruppi;
  await expect(f.locator('h2')).toHaveCount(gruppi.length + 1);   // + guarnizioni
  await expect(f.locator('ul.righe li')).toHaveCount(gruppi.reduce((n, g) => n + g.righe.length, 0));
  await expect(f.locator('ul.righe li', { hasText: 'Aperol' }).locator('small')).toHaveText(/× 1 L/);

  const metodi = await page.evaluate(() => window.ricevuti.map((m) => m.method));
  expect(metodi[0]).toBe('ui/initialize');
  expect(metodi).toContain('ui/notifications/initialized');
  expect(metodi, 'la scheda non dice all\'host quanto e\' alta').toContain('ui/notifications/size-changed');
});

test('"Apri in Barman PRO" chiede all\'host di aprire il link dell\'evento', async ({ page }) => {
  const res = risultatoDi(ARGOMENTI);
  const f = await host(page, { risultato: res });
  await f.locator('#apri').click();
  await expect.poll(() => page.evaluate(() => window.ricevuti.filter((m) => m.method === 'ui/open-link').map((m) => m.params.url)))
    .toEqual([res.structuredContent.link]);
});

test('il nome dell\'evento entra come testo, non come HTML', async ({ page }) => {
  const res = risultatoDi({ ospiti: 20, cocktail: { Negroni: 1 }, nome_evento: '<img src=x onerror="parent.colpito=1">Festa' });
  const f = await host(page, { risultato: res });
  await expect(f.locator('#titolo')).toHaveText('<img src=x onerror="parent.colpito=1">Festa');
  await expect(f.locator('#titolo img')).toHaveCount(0);
});

test('segue il tema scuro dell\'host', async ({ page }) => {
  const f = await host(page, { tema: 'dark', risultato: risultatoDi({ ospiti: 20, cocktail: { Negroni: 1 } }) });
  await expect(f.locator('#titolo')).toBeVisible();
  const fondo = await f.locator('#scheda').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(fondo).toBe('rgb(23, 36, 58)');   // --bp-panel scuro di DESIGN.md
});

test('un errore dello strumento si legge nella scheda', async ({ page }) => {
  const f = await host(page, { risultato: { isError: true, content: [{ type: 'text', text: '"Negronii" non e\' una ricetta di Barman PRO.' }] } });
  await expect(f.locator('#attesa')).toHaveText(/Negronii/);
  await expect(f.locator('#lista')).toBeHidden();
});

/* Il percorso vero: il link arriva nell'indirizzo, l'app parte da zero e
   deve finire sulla lista. Il test qui sopra chiama bpChiediApriLink ad app
   gia' avviata, e cosi' non vedeva che l'avvio, subito dopo aver aperto il
   link, riportava tutti alla Home. */
async function apriDaIndirizzo(page, link, { bozza } = {}) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.addInitScript(({ bozza }) => {
    if (sessionStorage.getItem('seminato')) return;
    sessionStorage.setItem('seminato', '1');
    localStorage.setItem('bp_onboarded', '1');
    localStorage.setItem('bp_settings', JSON.stringify({ lingua: 'it' }));
    if (bozza) localStorage.setItem('barmanProState_v8', JSON.stringify(bozza));
  }, { bozza });
  page.on('dialog', (d) => d.accept());
  await page.goto('/index.html#e=' + link.split('#e=')[1], { waitUntil: 'load' });
  await page.waitForFunction(() => typeof window.calcolaSpesa === 'function');
  await page.waitForTimeout(600);
}

test('aperto dall\'indirizzo, il link porta alla lista dell\'evento, non alla Home', async ({ page }) => {
  const r = calcolaLista(ARGOMENTI, 'http://127.0.0.1:8099');
  await apriDaIndirizzo(page, r.link);

  const app = await page.evaluate(() => ({
    rotta: bpRottaCorrente(),
    nome: bpCfgNomeEvento,
    ospiti: document.getElementById('ospiti').value,
    drink: Object.keys(menuSerataDrink).length,
  }));
  expect(app.rotta, 'dopo il link l\'app e\' tornata alla Home').toBe('evento');
  expect(app.nome).toBe('Laurea di Marta');
  expect(app.ospiti).toBe('70');
  expect(app.drink).toBe(3);
  await expect(page.locator('#budget-amount')).toBeVisible();
  expect(toNumber(await page.locator('#budget-amount').textContent())).toBe(r.totale);
});
