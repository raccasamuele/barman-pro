/**
 * Il server MCP (src/mcp.js), in Node e senza browser.
 *
 * Il server non ha un calcolo suo: traduce gli argomenti degli strumenti nei
 * parametri di public/motore.js. Quindi la prova principale e' la stessa del
 * motore: sui casi del golden, calcola_lista deve dare il totale che l'app
 * disegna. Poi il protocollo: handshake, elenchi, errori, la scheda.
 *
 * Gira con `npm run test:motore`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASI } from './cases.js';
import {
  gestisciMessaggio, gestisciMcp, calcolaLista, creaLink, strumenti,
  URI_SCHEDA, VERSIONI_PROTOCOLLO,
} from '../src/mcp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = JSON.parse(fs.readFileSync(path.join(__dirname, 'golden', 'calc.json'), 'utf8'));
const euro = (s) => parseFloat(String(s).replace(/[^\d,]/g, '').replace(',', '.'));

const rpc = (method, params, id = 1) => gestisciMessaggio({ jsonrpc: '2.0', id, method, params });
const chiama = (name, args) => rpc('tools/call', { name, arguments: args }).result;

const argomenti = (c) => ({
  ospiti: c.ospiti, drink_a_testa: c.drinkTesta, shot_a_testa: c.shotTesta, scarto: c.scarto,
  percentuale_bevitori: c.pct, nazione: c.nazione, fascia: c.fascia, fascia_vini: c.fasciaFerm,
  cocktail: c.drink, mocktail: c.mocktail, shot: c.shot, vini_birre: c.ferm,
});

/* Fuori dal confronto solo cio' che lo strumento rifiuta di proposito:
   0 ospiti (l'app ha min="1") e pesi oltre 5, che il link non porterebbe. */
const confrontabile = (c) => c.ospiti >= 1
  && [c.drink, c.mocktail, c.shot].every((m) => !m || Object.values(m).every((p) => p <= 5));

for (const caso of CASI.filter(confrontabile)) {
  test(`calcola_lista dà il totale del golden · ${caso.nome}`, () => {
    const atteso = GOLDEN[caso.nome];
    assert.ok(atteso && atteso.budgetAmount, `golden senza totale: ${caso.nome}`);
    const r = chiama('calcola_lista', argomenti(caso));
    assert.ok(!r.isError, r.content && r.content[0].text);
    assert.equal(r.structuredContent.totale, euro(atteso.budgetAmount));
  });
}

test('initialize sceglie la versione del client se la conosce, altrimenti la piu\' recente', () => {
  const r = rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }).result;
  assert.equal(r.protocolVersion, '2025-06-18');
  assert.equal(r.serverInfo.name, 'barman-pro');
  assert.ok(r.capabilities.tools && r.capabilities.resources);
  assert.equal(rpc('initialize', { protocolVersion: '1999-01-01' }).result.protocolVersion, VERSIONI_PROTOCOLLO[0]);
});

test('tools/list: tre strumenti in sola lettura, e calcola_lista porta la scheda', () => {
  const t = rpc('tools/list').result.tools;
  assert.deepEqual(t.map((x) => x.name), ['calcola_lista', 'cerca_ricette', 'valori_predefiniti']);
  t.forEach((x) => assert.equal(x.annotations.readOnlyHint, true));
  assert.equal(t[0]._meta.ui.resourceUri, URI_SCHEDA);
});

test('la scheda e\' una risorsa MCP App autosufficiente', () => {
  const l = rpc('resources/list').result.resources;
  assert.equal(l[0].uri, URI_SCHEDA);
  const c = rpc('resources/read', { uri: URI_SCHEDA }).result.contents[0];
  assert.equal(c.mimeType, 'text/html;profile=mcp-app');
  assert.match(c.text, /^<!doctype html>/);
  assert.match(c.text, /ui\/initialize/);
  // Niente risorse esterne: l'host la carica senza rete.
  assert.doesNotMatch(c.text, /<(script|link)[^>]+(src|href)=["']https?:/);
  assert.equal(rpc('resources/read', { uri: 'ui://altro' }).error.code, -32002);
});

test('un nome sbagliato torna come errore dello strumento, con un suggerimento', () => {
  const r = chiama('calcola_lista', { ospiti: 40, cocktail: { 'Negronii': 2 } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Forse: Negroni/);
});

test('i nomi si riconoscono senza badare a maiuscole e accenti', () => {
  const r = chiama('calcola_lista', { ospiti: 40, cocktail: { 'negroni': 2, 'SPRITZ': 3 }, nazione: 'francia' });
  assert.ok(!r.isError);
  assert.deepEqual(r.structuredContent.evento.cocktail, { Negroni: 2, Spritz: 3 });
  assert.equal(r.structuredContent.evento.nazione, 'Francia');
});

test('menu vuoto e ospiti mancanti sono rifiutati, non calcolati a zero', () => {
  assert.equal(chiama('calcola_lista', { ospiti: 40 }).isError, true);
  assert.equal(chiama('calcola_lista', { cocktail: { Negroni: 1 } }).isError, true);
});

test('il link apre lo stesso evento: stesso formato di bpCreaLink', () => {
  const r = calcolaLista({ ospiti: 60, nome_evento: 'Festa di Lucia', cocktail: { Negroni: 2 }, shot: { Sambuca: 1 }, vini_birre: { birra: 2 } });
  const [base, payload] = r.link.split('#e=');
  assert.equal(base, 'https://barmanpro.raccasamuele.it/');
  assert.ok(payload.startsWith('v1.'));
  const st = JSON.parse(Buffer.from(payload.slice(3), 'base64url').toString('utf8'));
  assert.equal(st.o, 60);
  assert.equal(st.nm, 'Festa di Lucia');
  assert.deepEqual(st.dr, { Negroni: 2 });
  assert.deepEqual(st.sh, { Sambuca: 1 });
  assert.equal(st.fe.bi, 2);
  assert.equal(st.s, 1, 'con shot in menu, uno a testa per default');
});

test('il link segue l\'origine dell\'anteprima', () => {
  const r = calcolaLista({ ospiti: 10, cocktail: { Negroni: 1 } }, 'https://staging-barman-pro.example.workers.dev');
  assert.ok(r.link.startsWith('https://staging-barman-pro.example.workers.dev/#e=v1.'));
});

test('le righe in litri dicono anche quante bottiglie', () => {
  const r = calcolaLista({ ospiti: 50, cocktail: { Spritz: 1 } });
  const aperol = r.gruppi.find((g) => g.id === 'alcolici').righe.find((x) => x.voce === 'Aperol');
  assert.match(aperol.quantita, /^\d+(,\d+)? L$/);
  assert.match(aperol.dettaglio, /^\d+ × 1 L$/);
});

test('HTTP: POST risponde in JSON, una notifica riceve 202, GET 405', async () => {
  const post = (corpo) => gestisciMcp(new Request('https://x/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
  }));
  const r = await post({ jsonrpc: '2.0', id: 7, method: 'ping' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { jsonrpc: '2.0', id: 7, result: {} });
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const lotto = await (await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'boh' }])).json();
  assert.equal(lotto[1].error.code, -32601);
  assert.equal((await gestisciMcp(new Request('https://x/mcp'))).status, 405);
  const rotto = await gestisciMcp(new Request('https://x/mcp', { method: 'POST', body: '{' }));
  assert.equal((await rotto.json()).error.code, -32700);
});

test('gli schemi degli strumenti sono JSON Schema validi per un client', () => {
  for (const s of strumenti()) {
    assert.equal(s.inputSchema.type, 'object');
    assert.ok(s.description.length > 20);
  }
});

test('creaLink rinuncia oltre il tetto invece di produrre un link che l\'app rifiuterebbe', () => {
  const tanti = Object.fromEntries(Array.from({ length: 400 }, (_, i) => ['Drink molto lungo numero ' + i, 1]));
  const p = { ospiti: 1, drinkTesta: 3, shotTesta: 0, scarto: 15, pct: 80, nazione: 'Italia', fascia: 'media', servizio: 'bar', ferm: {}, drink: tanti, mocktail: {}, shot: {} };
  assert.equal(creaLink(p), null);
});
