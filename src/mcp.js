/*
 * Server MCP di Barman PRO: lo stesso calcolo dell'app, per gli agenti AI.
 *
 * Vive sul Worker a /mcp, nel trasporto "Streamable HTTP" senza sessione:
 * ogni POST porta un messaggio JSON-RPC (o un lotto) e riceve la risposta in
 * JSON. Non c'e' stato da tenere: il calcolo e' una funzione pura, e un evento
 * si consegna come link #e=, lo stesso che l'app gia' sa aprire.
 *
 * I numeri NON si rifanno qui: vengono da public/motore.js, il file che il
 * browser carica. Se un giorno cambia il calcolo, cambiano tutti e due.
 *
 * La scheda in chat (MCP Apps) e' una risorsa ui:// collegata a calcola_lista:
 * gli host che la supportano la mostrano, gli altri leggono il testo.
 */
import '../public/motore.js';
import { SCHEDA_HTML } from './scheda.js';

const M = globalThis.BarmanMotore;

export const VERSIONI_PROTOCOLLO = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const URI_SCHEDA = 'ui://barman-pro/lista-della-spesa.html';
const MIME_SCHEDA = 'text/html;profile=mcp-app';
const ORIGINE_APP = 'https://barmanpro.raccasamuele.it';

const LINK_PREFISSO = 'v1.';
const LINK_MAX = 4000;      // lo stesso tetto di bpValidaLink in app.js
const PESO_MAX = 5;         // oltre, bpValidaLink scarta il drink
const VOCI_MAX = 60;        // voci per menu: un evento vero ne ha una decina

/* Limiti di chi chiama. Il server e' pubblico e senza login: questi tetti
   tengono basso il costo di una richiesta e il numero di richieste.
   I connettori di Claude chiamano dai server di Anthropic, quindi molti
   utenti diversi arrivano dallo stesso IP: il tetto per IP va tenuto largo
   (lo imposta wrangler.jsonc, binding MCP_LIMITE_IP), quello globale
   (MCP_LIMITE_TUTTI) e' la rete di sicurezza contro chi martella. */
const CORPO_MAX = 32 * 1024; // byte: la richiesta piu' grande sensata sta in 2-3 KB
const LOTTO_MAX = 10;        // messaggi in un lotto JSON-RPC

const ISTRUZIONI = [
    "Barman PRO calcola la lista della spesa e il budget per il bar di un evento: quanti litri e bottiglie comprare, ghiaccio, bicchieri, e quanto si spende.",
    "Flusso: usa cerca_ricette per trovare i nomi esatti dei cocktail, dei mocktail e degli shot; poi calcola_lista con il numero di ospiti e il menu.",
    "I pesi del menu (da 1 a 5) dicono quanto un drink sara' richiesto rispetto agli altri: non sono quantita'.",
    "I prezzi sono stime in euro per fascia (bassa, media, alta), corrette per il costo della vita del paese. Dillo all'utente: sono un ordine di grandezza, non un preventivo.",
    "Ogni risultato ha un link che apre l'evento nell'app, dove l'utente puo' spuntare la lista, correggere quantita' e prezzi e salvarlo."
].join('\n');

/* ── Nomi leggibili per le righe che il motore etichetta con una chiave ── */
const ETICHETTE = {
    ghiaccio: 'Ghiaccio a cubi', bicchieriCocktail: 'Bicchieri da cocktail',
    bicchieriniShot: 'Bicchierini da shot', cannucce: 'Cannucce',
    lblVinoRosso: 'Vino rosso', lblVinoBianco: 'Vino bianco',
    lblBollicine: 'Bollicine', lblBirra: 'Birra'
};
const GRUPPI = [
    { id: 'alcolici', titolo: 'Alcolici' },
    { id: 'analcolici', titolo: 'Analcolici e filler' },
    { id: 'fermentati', titolo: 'Vini e birre' },
    { id: 'extra', titolo: 'Ghiaccio e materiale' }
];

const numIt = (v, dec = 2) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: dec }).format(v);
const euro = v => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(v);

/* ── Il catalogo, calcolato una volta ── */
let _catalogo = null;
function catalogo() {
    if (_catalogo) return _catalogo;
    const ricette = M.ricetteIniziali();
    const voci = Object.keys(ricette).sort((a, b) => a.localeCompare(b, 'it')).map(nome => {
        const ing = ricette[nome];
        const alcolico = ing.some(i => M.ingAlcolico(i));
        return {
            nome, tipo: alcolico ? 'cocktail' : 'mocktail',
            ingredienti: ing.map(i => ({ nome: M.normalizzaIngrediente(i.nome), ml: i.ml }))
        };
    });
    /* Uno shot e' un distillato o un liquore servito liscio: gli amari
       dell'app piu' ogni ingrediente alcolico delle ricette. */
    const shot = new Set(M.dati.BP_AMARI_DEFAULT);
    Object.values(ricette).forEach(ing => ing.forEach(i => {
        if (M.ingAlcolico(i)) shot.add(M.normalizzaIngrediente(i.nome));
    }));
    _catalogo = {
        ricette, voci,
        shot: Array.from(shot).sort((a, b) => a.localeCompare(b, 'it')),
        paesi: Object.keys(M.dati.indiciGeo).sort((a, b) => a.localeCompare(b, 'it'))
    };
    return _catalogo;
}

const piega = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function trovaNome(nome, elenco) {
    const k = piega(nome);
    return elenco.find(n => piega(n) === k) || null;
}
function suggerisci(nome, elenco) {
    const k = piega(nome);
    const parole = k.split(/\s+/).filter(p => p.length > 2);
    return elenco.filter(n => {
        const v = piega(n);
        return v.includes(k) || k.includes(v) || parole.some(p => v.includes(p));
    }).slice(0, 5);
}

/* ── Definizione degli strumenti ── */
const MENU_SCHEMA = desc => ({
    type: 'object', description: desc,
    additionalProperties: { type: 'number', minimum: 1, maximum: PESO_MAX }
});

export function strumenti() {
    return [
        {
            name: 'calcola_lista',
            title: 'Calcola lista della spesa',
            description: "Calcola la lista della spesa e il budget del bar di un evento: litri e bottiglie di ogni alcolico e analcolico, vini e birre, ghiaccio, bicchieri e guarnizioni, con il costo stimato. Restituisce anche un link che apre l'evento nell'app Barman PRO. I nomi dei drink devono essere quelli di cerca_ricette.",
            inputSchema: {
                type: 'object',
                properties: {
                    ospiti: { type: 'integer', minimum: 1, maximum: 100000, description: 'Numero di ospiti.' },
                    nome_evento: { type: 'string', maxLength: 120, description: 'Facoltativo, es. "Matrimonio Giulia e Marco".' },
                    cocktail: MENU_SCHEMA('Cocktail alcolici in menu: nome esatto -> peso da 1 a 5 (quanto sara\' richiesto rispetto agli altri).'),
                    mocktail: MENU_SCHEMA('Mocktail per chi non beve alcol: nome esatto -> peso da 1 a 5.'),
                    shot: MENU_SCHEMA('Shot: nome del distillato o liquore -> peso da 1 a 5.'),
                    vini_birre: {
                        type: 'object', additionalProperties: false,
                        description: 'Vini e birre per ogni ospite che beve alcol: calici a testa per i vini (5 calici a bottiglia), bottiglie da 33 cl a testa per la birra.',
                        properties: {
                            rosso: { type: 'number', minimum: 0, maximum: 20 },
                            bianco: { type: 'number', minimum: 0, maximum: 20 },
                            bollicine: { type: 'number', minimum: 0, maximum: 20 },
                            birra: { type: 'number', minimum: 0, maximum: 20 }
                        }
                    },
                    drink_a_testa: { type: 'number', minimum: 0, maximum: 50, default: 3, description: 'Cocktail (o mocktail) per ospite nella serata.' },
                    shot_a_testa: { type: 'number', minimum: 0, maximum: 50, description: 'Shot per ospite che beve. Predefinito: 1 se ci sono shot in menu, altrimenti 0.' },
                    percentuale_bevitori: { type: 'integer', minimum: 0, maximum: 100, default: 80, description: "Percentuale di ospiti che beve alcol; gli altri prendono i mocktail." },
                    scarto: { type: 'number', minimum: 0, maximum: 100, default: 15, description: 'Margine di sicurezza in percentuale.' },
                    nazione: { type: 'string', default: 'Italia', description: "Paese dell'evento, in italiano (vedi valori_predefiniti): corregge i prezzi." },
                    fascia: { type: 'string', enum: ['bassa', 'media', 'alta'], default: 'media', description: 'Fascia di prezzo dei prodotti.' },
                    fascia_vini: { type: 'string', enum: ['bassa', 'media', 'alta'], description: 'Fascia di prezzo per vini e birre, se diversa.' },
                    servizio: { type: 'string', enum: ['bar', 'festa'], default: 'bar', description: '"festa" usa dosi piu\' generose per i long drink (es. Gin Tonic), come si servono a una festa.' }
                },
                required: ['ospiti']
            },
            annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
            _meta: { ui: { resourceUri: URI_SCHEDA }, 'ui/resourceUri': URI_SCHEDA }
        },
        {
            name: 'cerca_ricette',
            title: 'Cerca ricette',
            description: 'Cerca tra le ricette di Barman PRO (cocktail IBA e mocktail) e gli shot disponibili. Serve per avere i nomi esatti da passare a calcola_lista.',
            inputSchema: {
                type: 'object',
                properties: {
                    testo: { type: 'string', description: 'Parte del nome, es. "spritz". Vuoto: tutte.' },
                    ingrediente: { type: 'string', description: 'Solo le ricette con questo ingrediente, es. "gin".' },
                    tipo: { type: 'string', enum: ['cocktail', 'mocktail', 'shot'] },
                    limite: { type: 'integer', minimum: 1, maximum: 200, default: 40 }
                }
            },
            annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false }
        },
        {
            name: 'valori_predefiniti',
            title: 'Valori predefiniti',
            description: 'I valori che calcola_lista usa quando non li indichi, i paesi riconosciuti con il loro indice dei prezzi, e come leggere pesi e fasce.',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false }
        }
    ];
}

/* ── Errori che il modello deve poter correggere ── */
class ErroreInput extends Error {}

function leggiMenu(grezzo, elenco, tipo, avvisi, accettaSconosciuti) {
    const menu = {};
    if (grezzo == null) return menu;
    if (typeof grezzo !== 'object' || Array.isArray(grezzo)) throw new ErroreInput(`"${tipo}" deve essere un oggetto nome -> peso.`);
    if (Object.keys(grezzo).length > VOCI_MAX) throw new ErroreInput(`"${tipo}" puo' avere al massimo ${VOCI_MAX} voci.`);
    for (const [nome, peso] of Object.entries(grezzo)) {
        let p = Number(peso);
        if (!isFinite(p) || p <= 0) throw new ErroreInput(`Il peso di "${nome}" deve essere un numero da 1 a ${PESO_MAX}.`);
        if (p > PESO_MAX) { avvisi.push(`Il peso di "${nome}" e' stato portato a ${PESO_MAX}, il massimo.`); p = PESO_MAX; }
        const esatto = trovaNome(nome, elenco);
        if (esatto) { menu[esatto] = p; continue; }
        if (accettaSconosciuti) {
            menu[String(nome).trim()] = p;
            avvisi.push(`"${nome}" non e' nell'elenco degli shot: e' calcolato a un prezzo medio.`);
            continue;
        }
        const s = suggerisci(nome, elenco);
        throw new ErroreInput(`"${nome}" non e' una ricetta di Barman PRO.` + (s.length ? ` Forse: ${s.join(', ')}.` : ' Usa cerca_ricette per i nomi esatti.'));
    }
    return menu;
}

const numero = (v, min, max, dflt, campo) => {
    if (v == null || v === '') return dflt;
    const n = Number(v);
    if (!isFinite(n) || n < min || n > max) throw new ErroreInput(`"${campo}" deve essere tra ${min} e ${max}.`);
    return n;
};
const scelta = (v, valori, dflt, campo) => {
    if (v == null || v === '') return dflt;
    if (!valori.includes(v)) throw new ErroreInput(`"${campo}" deve essere uno tra: ${valori.join(', ')}.`);
    return v;
};

/* Il link nel formato di bpCreaLink (app.js): JSON piano in base64url. */
function b64url(testo) {
    const bytes = new TextEncoder().encode(testo);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function creaLink(p, origine = ORIGINE_APP) {
    const st = {
        o: p.ospiti, d: p.drinkTesta, s: p.shotTesta, sc: p.scarto, p: p.pct,
        n: p.nazione, f: p.fascia, sv: p.servizio,
        /* Sempre esplicita: con "ff" vuoto l'app lascerebbe la sua tendina
           dei vini su "media", e il totale nell'app non sarebbe quello in chat. */
        ff: p.fasciaFerm || p.fascia,
        fe: { r: p.ferm.rosso, b: p.ferm.bianco, bo: p.ferm.bollicine, bi: p.ferm.birra },
        dr: p.drink, mo: p.mocktail, sh: p.shot
    };
    if (p.nome) st.nm = p.nome;
    const payload = LINK_PREFISSO + b64url(JSON.stringify(st));
    return payload.length > LINK_MAX ? null : origine + '/#e=' + payload;
}

function quantita(r) {
    if (r.roundedPurchaseQty == null) return { testo: '', dettaglio: '' };
    if (r.baseUnit === 'ml') {
        const b = r.gruppo === 'alcolici' ? M.bottiglie(r) : null;
        return {
            testo: numIt(r.roundedPurchaseQty / 1000) + ' L',
            dettaglio: b ? `${b.n} × ${numIt(b.formato)} L` : ''
        };
    }
    if (r.baseUnit === 'bottiglie') {
        const n = r.roundedPurchaseQty;
        return { testo: n + (n === 1 ? ' bottiglia' : ' bottiglie'), dettaglio: r.packSize ? `da ${numIt(r.packSize)} L` : '' };
    }
    return { testo: r.roundedPurchaseQty + ' ' + (r.baseUnit === 'pz' ? 'pz' : r.baseUnit), dettaglio: '' };
}

export function calcolaLista(args, origine) {
    const a = args || {};
    const cat = catalogo();
    const avvisi = [];
    const nomiRicette = cat.voci.map(v => v.nome);

    const ospiti = numero(a.ospiti, 1, 100000, undefined, 'ospiti');
    if (ospiti === undefined) throw new ErroreInput('Serve il numero di ospiti.');
    const drink = leggiMenu(a.cocktail, nomiRicette, 'cocktail', avvisi, false);
    const mocktail = leggiMenu(a.mocktail, nomiRicette, 'mocktail', avvisi, false);
    const shot = leggiMenu(a.shot, cat.shot, 'shot', avvisi, true);
    const fe = a.vini_birre || {};
    const ferm = {
        rosso: numero(fe.rosso, 0, 20, 0, 'vini_birre.rosso'),
        bianco: numero(fe.bianco, 0, 20, 0, 'vini_birre.bianco'),
        bollicine: numero(fe.bollicine, 0, 20, 0, 'vini_birre.bollicine'),
        birra: numero(fe.birra, 0, 20, 0, 'vini_birre.birra')
    };

    let nazione = a.nazione == null || a.nazione === '' ? 'Italia' : trovaNome(a.nazione, cat.paesi);
    if (!nazione) {
        const s = suggerisci(a.nazione, cat.paesi);
        throw new ErroreInput(`Paese "${a.nazione}" non riconosciuto.` + (s.length ? ` Forse: ${s.join(', ')}.` : ' Vedi valori_predefiniti.'));
    }

    const p = {
        nome: typeof a.nome_evento === 'string' ? a.nome_evento.trim().slice(0, 120) : '',
        ospiti: Math.round(ospiti),
        drinkTesta: numero(a.drink_a_testa, 0, 50, 3, 'drink_a_testa'),
        shotTesta: numero(a.shot_a_testa, 0, 50, Object.keys(shot).length ? 1 : 0, 'shot_a_testa'),
        scarto: numero(a.scarto, 0, 100, 15, 'scarto'),
        pct: Math.round(numero(a.percentuale_bevitori, 0, 100, 80, 'percentuale_bevitori')),
        nazione,
        fascia: scelta(a.fascia, ['bassa', 'media', 'alta'], 'media', 'fascia'),
        fasciaFerm: scelta(a.fascia_vini, ['bassa', 'media', 'alta'], '', 'fascia_vini'),
        servizio: scelta(a.servizio, ['bar', 'festa'], 'bar', 'servizio'),
        drink, mocktail, shot, ferm
    };

    if (!Object.keys(drink).length && !Object.keys(mocktail).length && !Object.keys(shot).length
        && !(ferm.rosso + ferm.bianco + ferm.bollicine + ferm.birra)) {
        throw new ErroreInput('Il menu e\' vuoto: indica almeno un cocktail, un mocktail, uno shot o vini e birre.');
    }
    if (Object.keys(drink).length && p.pct === 0) avvisi.push('Con 0% di bevitori i cocktail alcolici non entrano nella lista.');
    if (Object.keys(mocktail).length && p.pct === 100) avvisi.push('Con 100% di bevitori i mocktail non entrano nella lista.');

    const m = M.calcolaModello({
        ospiti: p.ospiti, drinkTesta: p.drinkTesta, shotTesta: p.shotTesta, scarto: p.scarto, pct: p.pct,
        nazione: p.nazione, fascia: p.fascia, fasciaFerm: p.fasciaFerm || p.fascia, servizio: p.servizio,
        drink, mocktail, shot, ferm
    }, { ricette: cat.ricette });
    if (!m.ok) throw new ErroreInput('Con questi valori non c\'e\' niente da comprare: controlla drink e shot a testa e il menu.');

    const gruppi = GRUPPI.map(g => ({
        id: g.id, titolo: g.titolo,
        righe: m.righe.filter(r => r.gruppo === g.id && r.roundedPurchaseQty > 0).map(r => {
            const q = quantita(r);
            return {
                voce: ETICHETTE[r.labelKey] || r.ingrediente,
                quantita: q.testo, dettaglio: q.dettaglio,
                costo: r.costo
            };
        })
    })).filter(g => g.righe.length);
    const guarnizioni = m.righe.filter(r => r.gruppo === 'garnish').map(r => r.garnish);

    const link = creaLink(p, origine);
    if (!link) avvisi.push("Il menu e' troppo lungo per un link: l'evento va ricreato nell'app.");

    return {
        evento: {
            nome: p.nome || null, ospiti: p.ospiti,
            bevitori: Math.round(p.ospiti * p.pct / 100),
            nazione: p.nazione, fascia: p.fascia, fascia_vini: p.fasciaFerm || p.fascia,
            servizio: p.servizio, drink_a_testa: p.drinkTesta, shot_a_testa: p.shotTesta, scarto: p.scarto,
            cocktail: drink, mocktail, shot
        },
        gruppi, guarnizioni,
        conteggi: {
            cocktail: m.contatori.drinkMostrati, mocktail: m.contatori.mocktailMostrati,
            shot: m.contatori.shotMostrati, ghiaccio_kg: m.contatori.kgGhiaccio
        },
        totale: m.totale,
        per_persona: m.perPersona,
        valuta: 'EUR',
        link, avvisi,
        nota: 'Prezzi stimati per fascia e paese: un ordine di grandezza, non un preventivo.'
    };
}

export function testoLista(r) {
    const righe = [];
    righe.push((r.evento.nome ? r.evento.nome + ' · ' : '') + `${r.evento.ospiti} ospiti, ${r.evento.bevitori} bevono alcol`);
    righe.push(`Budget stimato: ${euro(r.totale)}` + (r.per_persona != null ? ` (${euro(r.per_persona)} a persona)` : ''));
    r.gruppi.forEach(g => {
        righe.push('', g.titolo + ':');
        g.righe.forEach(x => righe.push(`- ${x.voce}: ${x.quantita}${x.dettaglio ? ' (' + x.dettaglio + ')' : ''} · ${euro(x.costo)}`));
    });
    if (r.guarnizioni.length) righe.push('', 'Guarnizioni: ' + r.guarnizioni.join(', '));
    if (r.avvisi.length) righe.push('', 'Avvisi: ' + r.avvisi.join(' '));
    righe.push('', r.nota);
    if (r.link) righe.push('', 'Apri in Barman PRO: ' + r.link);
    return righe.join('\n');
}

export function cercaRicette(args) {
    const a = args || {};
    const cat = catalogo();
    const limite = Math.max(1, Math.min(200, parseInt(a.limite) || 40));
    const testo = a.testo ? piega(a.testo) : '';
    const ing = a.ingrediente ? piega(a.ingrediente) : '';
    let risultati = [];
    if (!a.tipo || a.tipo !== 'shot') {
        risultati = cat.voci.filter(v =>
            (!a.tipo || v.tipo === a.tipo)
            && (!testo || piega(v.nome).includes(testo))
            && (!ing || v.ingredienti.some(i => piega(i.nome).includes(ing))));
    }
    if ((!a.tipo || a.tipo === 'shot') && !ing) {
        risultati = risultati.concat(cat.shot
            .filter(n => !testo || piega(n).includes(testo))
            .map(nome => ({ nome, tipo: 'shot', ingredienti: [{ nome, ml: 40 }] })));
    }
    return { totale: risultati.length, risultati: risultati.slice(0, limite) };
}

export function valoriPredefiniti() {
    const cat = catalogo();
    return {
        predefiniti: { drink_a_testa: 3, shot_a_testa: '1 con shot in menu, altrimenti 0', percentuale_bevitori: 80, scarto: 15, nazione: 'Italia', fascia: 'media', servizio: 'bar' },
        pesi: `Da 1 a ${PESO_MAX}: la quota di un drink e' il suo peso diviso la somma dei pesi del suo gruppo.`,
        fasce: { bassa: 'prodotti da discount', media: 'marche comuni da supermercato', alta: 'etichette premium' },
        vini_birre: 'Vini: calici a testa per chi beve, 5 calici a bottiglia da 75 cl. Birra: bottiglie da 33 cl a testa.',
        dosi: 'Cocktail con le dosi IBA; shot da 40 ml; ghiaccio 100 g per bicchiere.',
        ricette: cat.voci.length,
        paesi: Object.fromEntries(cat.paesi.map(n => [n, M.dati.indiciGeo[n]]))
    };
}

/* ── JSON-RPC ── */
const risultato = (id, result) => ({ jsonrpc: '2.0', id, result });
const errore = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

function chiamaStrumento(nome, args, origine) {
    try {
        if (nome === 'calcola_lista') {
            const r = calcolaLista(args, origine);
            return { content: [{ type: 'text', text: testoLista(r) }], structuredContent: r };
        }
        if (nome === 'cerca_ricette') {
            const r = cercaRicette(args);
            const testo = r.risultati.length
                ? r.risultati.map(v => `${v.nome} (${v.tipo})` + (v.tipo !== 'shot' ? ': ' + v.ingredienti.map(i => `${i.nome} ${i.ml} ml`).join(', ') : '')).join('\n')
                  + (r.totale > r.risultati.length ? `\n…e altre ${r.totale - r.risultati.length}.` : '')
                : 'Nessuna ricetta trovata.';
            return { content: [{ type: 'text', text: testo }], structuredContent: r };
        }
        if (nome === 'valori_predefiniti') {
            const r = valoriPredefiniti();
            return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }], structuredContent: r };
        }
    } catch (e) {
        if (e instanceof ErroreInput) return { content: [{ type: 'text', text: e.message }], isError: true };
        throw e;
    }
    return null;
}

export function gestisciMessaggio(msg, origine) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
        return errore(msg && msg.id !== undefined ? msg.id : null, -32600, 'Richiesta non valida');
    }
    const { id, method } = msg;
    const params = msg.params || {};
    if (id === undefined) return null;   // notifica: niente risposta

    switch (method) {
        case 'initialize': {
            const chiesta = params.protocolVersion;
            return risultato(id, {
                protocolVersion: VERSIONI_PROTOCOLLO.includes(chiesta) ? chiesta : VERSIONI_PROTOCOLLO[0],
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'barman-pro', title: 'Barman PRO', version: '1.0.0', websiteUrl: ORIGINE_APP },
                instructions: ISTRUZIONI
            });
        }
        case 'ping':
            return risultato(id, {});
        case 'tools/list':
            return risultato(id, { tools: strumenti() });
        case 'tools/call': {
            const r = chiamaStrumento(params.name, params.arguments, origine);
            return r ? risultato(id, r) : errore(id, -32602, `Strumento sconosciuto: ${params.name}`);
        }
        case 'resources/list':
            return risultato(id, { resources: [{
                uri: URI_SCHEDA, name: 'lista-della-spesa', title: 'Lista della spesa',
                description: 'Scheda con la lista della spesa e il budget, mostrata accanto a calcola_lista.',
                mimeType: MIME_SCHEDA
            }] });
        case 'resources/templates/list':
            return risultato(id, { resourceTemplates: [] });
        case 'resources/read':
            if (params.uri !== URI_SCHEDA) return errore(id, -32002, `Risorsa sconosciuta: ${params.uri}`);
            return risultato(id, { contents: [{
                uri: URI_SCHEDA, mimeType: MIME_SCHEDA, text: SCHEDA_HTML,
                /* Nessuna origine esterna: la scheda e' autosufficiente, e il
                   link all'app si apre chiedendolo all'host (ui/open-link). */
                _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } }
            }] });
        default:
            return errore(id, -32601, `Metodo non supportato: ${method}`);
    }
}

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id',
    'Access-Control-Expose-Headers': 'Mcp-Protocol-Version'
};
const json = (corpo, status = 200) => new Response(corpo == null ? null : JSON.stringify(corpo), {
    status, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS)
});

/* Rate limit con i binding di Cloudflare (wrangler.jsonc). Senza binding
   (test in Node, wrangler dev senza config) non limita. Se il servizio di
   rate limit non risponde, lascia passare: meglio servire che rompersi. */
async function superaLimite(request, env) {
    if (!env) return false;
    const ip = request.headers.get('CF-Connecting-IP') || 'sconosciuto';
    try {
        if (env.MCP_LIMITE_IP && !(await env.MCP_LIMITE_IP.limit({ key: 'ip:' + ip })).success) return true;
        if (env.MCP_LIMITE_TUTTI && !(await env.MCP_LIMITE_TUTTI.limit({ key: 'tutti' })).success) return true;
    } catch (e) { return false; }
    return false;
}

const troppe = () => new Response(JSON.stringify(errore(null, -32000, 'Troppe richieste: riprova tra un minuto.')), {
    status: 429,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' }, CORS)
});

/* Legge il corpo fermandosi a CORPO_MAX, anche se Content-Length manca o mente. */
async function leggiCorpo(request) {
    const dichiarata = Number(request.headers.get('Content-Length'));
    if (dichiarata > CORPO_MAX) return null;
    if (!request.body) return '';
    const lettore = request.body.getReader();
    const pezzi = [];
    let totale = 0;
    for (;;) {
        const { done, value } = await lettore.read();
        if (done) break;
        totale += value.byteLength;
        if (totale > CORPO_MAX) { lettore.cancel().catch(() => {}); return null; }
        pezzi.push(value);
    }
    const tutto = new Uint8Array(totale);
    let pos = 0;
    for (const p of pezzi) { tutto.set(p, pos); pos += p.byteLength; }
    return new TextDecoder().decode(tutto);
}

export async function gestisciMcp(request, origine = ORIGINE_APP, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    /* Niente flusso SSE dal server: non c'e' niente da notificare. */
    if (request.method !== 'POST') {
        return new Response('Barman PRO MCP: usa POST con JSON-RPC.', { status: 405, headers: Object.assign({ Allow: 'POST, OPTIONS' }, CORS) });
    }
    if (await superaLimite(request, env)) return troppe();

    const testo = await leggiCorpo(request);
    if (testo === null) return json(errore(null, -32600, `Richiesta troppo grande (massimo ${CORPO_MAX / 1024} KB)`), 413);
    let corpo;
    try { corpo = JSON.parse(testo); }
    catch (e) { return json(errore(null, -32700, 'JSON non valido'), 400); }

    try {
        if (Array.isArray(corpo)) {
            if (!corpo.length) return json(errore(null, -32600, 'Lotto vuoto'), 400);
            if (corpo.length > LOTTO_MAX) return json(errore(null, -32600, `Lotto troppo grande (massimo ${LOTTO_MAX} messaggi)`), 400);
            const risposte = corpo.map(m => gestisciMessaggio(m, origine)).filter(Boolean);
            return risposte.length ? json(risposte) : new Response(null, { status: 202, headers: CORS });
        }
        const r = gestisciMessaggio(corpo, origine);
        return r ? json(r) : new Response(null, { status: 202, headers: CORS });
    } catch (e) {
        return json(errore(corpo && corpo.id !== undefined ? corpo.id : null, -32603, 'Errore interno'), 500);
    }
}
