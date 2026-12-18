// Nova — server principale
// Avvio: npm start   (vedi LEGGIMI.md per chiavi API e Stripe)
import express from "express";
import cookieParser from "cookie-parser";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { db } from "./db.js";
import { registra, accedi, esci, utenteDaToken, opzioniCookie, ErroreUtente, troppiTentativi, COOKIE } from "./auth.js";
import { PIANI, ORDINE_PIANI, livello, costoUsd } from "./piani.js";
import { stripe, creaCheckout, creaPortale, gestisciWebhook } from "./pagamenti.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITI_DIR = process.env.NOVA_SITI_DIR || path.join(ROOT, "siti");
const PORT = process.env.PORT || 3000;
const DEMO = !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN;
const client = DEMO ? null : new Anthropic();
// Senza Stripe e senza chiave API (tutto in prova) si può cambiare piano senza pagare.
// Appena c'è una chiave API vera questo si spegne da solo: nessuno usa i modelli costosi gratis.
const PAGAMENTI_FINTI = !stripe && DEMO;

// ─── I modelli Nova ─────────────────────────────────────────────
// Ogni modello Nova = motore Claude + personalità + strumenti + piano richiesto
const MODELLI = {
  "nova-lite": {
    nome: "Nova Lite", motore: "claude-haiku-5-5", piano: "free", effort: "low",
    descrizione: "Veloce, per chat e domande", strumenti: [],
  },
  "nova-pro": {
    nome: "Nova Pro", motore: "claude-sonnet-5-5", piano: "pro", effort: "medium",
    descrizione: "Codice e creazione di siti", strumenti: ["crea_sito"],
  },
  "nova-max": {
    nome: "Nova Max", motore: "claude-opus-5-5", piano: "max", effort: "high",
    descrizione: "Progetti grandi e agenti", strumenti: ["crea_sito"],
  },
  "nova-ultra": {
    nome: "Nova Ultra", motore: "claude-fable-5-2", piano: "ultra", effort: "high",
    descrizione: "Il più potente: tutti gli strumenti", strumenti: ["crea_sito"],
  },
};

const SYSTEM = (m) => `Sei ${m.nome}, un assistente AI della piattaforma Nova. Rispondi nella lingua dell'utente, in modo chiaro e amichevole.
Se ti chiedono chi ti ha creato o su cosa sei basato: sei Nova, costruito sui modelli Claude di Anthropic.
${m.strumenti.includes("crea_sito")
  ? `Quando l'utente chiede di creare un sito o una pagina web, usa lo strumento crea_sito: scrivi un unico file HTML completo e curato (CSS e JS inclusi nel file, design moderno e responsive), poi dai all'utente il link restituito.`
  : `Se l'utente chiede di creare un sito, spiega che questa funzione è disponibile da Nova Pro in su.`}`;

// ─── Strumenti ──────────────────────────────────────────────────
const CreaSitoInput = z.object({
  nome: z.string().min(1).max(60),
  html: z.string().min(20),
});

const STRUMENTI = {
  crea_sito: {
    definizione: {
      name: "crea_sito",
      description: "Crea e pubblica un sito web di una pagina. Restituisce l'indirizzo dove è visibile.",
      eager_input_streaming: true,
      input_schema: {
        type: "object",
        properties: {
          nome: { type: "string", description: "Nome breve del sito, es. 'pizzeria-mario'" },
          html: { type: "string", description: "Documento HTML completo, con <!DOCTYPE html>" },
        },
        required: ["nome", "html"],
      },
    },
    async esegui(input) {
      const dati = CreaSitoInput.parse(input);
      const slug = dati.nome.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "sito";
      const id = `${slug}-${crypto.randomBytes(3).toString("hex")}`;
      const dir = path.join(SITI_DIR, id); // id contiene solo [a-z0-9-]: non può uscire da SITI_DIR
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "index.html"), dati.html, "utf8");
      return { url: `/siti/${id}/` };
    },
  },
};

// ─── Conversazioni (in memoria per ora; poi database) ───────────
// ─── Conversazioni (in memoria; ognuna appartiene a un utente) ──
const conversazioni = new Map();

// ─── Consumi e budget ───────────────────────────────────────────
const spesaDelMese = (utenteId) => db.prepare(`
  SELECT COALESCE(SUM(costo_usd), 0) AS tot FROM consumi
  WHERE utente_id = ? AND creato_il >= strftime('%Y-%m-01 00:00:00', 'now')`).get(utenteId).tot;

function registraConsumo(utenteId, msg) {
  const costo = costoUsd(msg.model, msg.usage);
  db.prepare("INSERT INTO consumi (utente_id, modello, token_input, token_output, costo_usd) VALUES (?, ?, ?, ?, ?)")
    .run(utenteId, msg.model, msg.usage.input_tokens ?? 0, msg.usage.output_tokens ?? 0, costo);
}

function statoUtente(u) {
  const budget = PIANI[u.piano].budgetMensileUsd;
  return {
    email: u.email,
    piano: u.piano,
    utilizzo: Math.min(100, Math.round((spesaDelMese(u.id) / budget) * 100)),
    haAbbonamento: !!u.stripe_sub,
  };
}

// ─── Server ─────────────────────────────────────────────────────
const app = express();
app.set("trust proxy", 1);

// Il webhook di Stripe vuole il corpo "grezzo" per verificare la firma: va prima di express.json
app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), (req, res) => {
  if (!stripe) return res.status(404).end();
  try {
    gestisciWebhook(req.body, req.headers["stripe-signature"]);
    res.json({ ricevuto: true });
  } catch (err) {
    console.error("Webhook Stripe rifiutato:", err.message);
    res.status(400).send("Firma non valida");
  }
});

app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use(express.static(path.join(ROOT, "public")));
// I siti creati dall'AI girano in una "sandbox": non possono usare l'account di chi li apre
app.use("/siti", express.static(SITI_DIR, {
  setHeaders: (res) => res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-forms allow-popups allow-modals"),
}));

// Chi è l'utente? (dal cookie di sessione)
app.use((req, _res, next) => { req.utente = utenteDaToken(req.cookies[COOKIE]); next(); });
const richiediLogin = (req, res, next) => req.utente ? next() : res.status(401).json({ errore: "Devi accedere" });

const conErrori = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) {
    if (err instanceof ErroreUtente) return res.status(400).json({ errore: err.message });
    console.error(err);
    res.status(500).json({ errore: "Errore interno, riprova" });
  }
};

// ─── Account ────────────────────────────────────────────────────
app.post("/api/registrati", conErrori(async (req, res) => {
  if (troppiTentativi(req.ip)) return res.status(429).json({ errore: "Troppi tentativi, riprova tra qualche minuto" });
  const token = await registra(req.body?.email, req.body?.password);
  res.cookie(COOKIE, token, opzioniCookie()).json({ ok: true });
}));

app.post("/api/accedi", conErrori(async (req, res) => {
  if (troppiTentativi(req.ip)) return res.status(429).json({ errore: "Troppi tentativi, riprova tra qualche minuto" });
  const token = await accedi(req.body?.email, req.body?.password);
  res.cookie(COOKIE, token, opzioniCookie()).json({ ok: true });
}));

app.post("/api/esci", (req, res) => {
  esci(req.cookies[COOKIE]);
  res.clearCookie(COOKIE, { path: "/" }).json({ ok: true });
});

app.get("/api/io", (req, res) => {
  res.json({
    utente: req.utente ? statoUtente(req.utente) : null,
    demo: DEMO,
    pagamentiFinti: PAGAMENTI_FINTI,
    piani: ORDINE_PIANI.map((id) => ({ id, nome: PIANI[id].nome, prezzo: PIANI[id].prezzo })),
    modelli: Object.entries(MODELLI).map(([id, m]) => ({ id, nome: m.nome, piano: m.piano, descrizione: m.descrizione })),
  });
});

// ─── Abbonamenti ────────────────────────────────────────────────
app.post("/api/abbonati", richiediLogin, conErrori(async (req, res) => {
  const piano = req.body?.piano;
  if (!PIANI[piano] || piano === "free") throw new ErroreUtente("Piano non valido");

  if (PAGAMENTI_FINTI) {
    db.prepare("UPDATE utenti SET piano = ? WHERE id = ?").run(piano, req.utente.id);
    return res.json({ ok: true, finto: true });
  }
  if (!stripe) throw new ErroreUtente("I pagamenti non sono ancora attivi");
  // Chi ha già un abbonamento lo cambia dall'area clienti (così non paga due volte)
  if (req.utente.stripe_sub) return res.json({ url: await creaPortale(req.utente) });
  res.json({ url: await creaCheckout(req.utente, piano) });
}));

app.post("/api/portale", richiediLogin, conErrori(async (req, res) => {
  if (PAGAMENTI_FINTI) {
    db.prepare("UPDATE utenti SET piano = 'free' WHERE id = ?").run(req.utente.id);
    return res.json({ ok: true, finto: true });
  }
  if (!stripe) throw new ErroreUtente("I pagamenti non sono ancora attivi");
  res.json({ url: await creaPortale(req.utente) });
}));

// ─── Chat ───────────────────────────────────────────────────────
app.post("/api/chat", richiediLogin, async (req, res) => {
  const { messaggio, modello: modelloId, conversazione } = req.body ?? {};
  const utente = req.utente;
  const modello = MODELLI[modelloId];
  if (!modello || typeof messaggio !== "string" || !messaggio.trim() || messaggio.length > 20000) {
    return res.status(400).json({ errore: "Richiesta non valida" });
  }
  // Il piano arriva dal database, non dal browser
  if (livello(utente.piano) < livello(modello.piano)) {
    return res.status(403).json({ errore: `${modello.nome} richiede il piano ${PIANI[modello.piano].nome}` });
  }
  if (spesaDelMese(utente.id) >= PIANI[utente.piano].budgetMensileUsd) {
    return res.status(402).json({ errore: "Hai esaurito l'utilizzo del tuo piano per questo mese. Passa a un piano superiore per continuare." });
  }

  const esistente = typeof conversazione === "string" ? conversazioni.get(conversazione) : null;
  const convId = esistente && esistente.utenteId === utente.id ? conversazione : crypto.randomUUID();
  const conv = conversazioni.get(convId) ?? { utenteId: utente.id, modello: modelloId, messaggi: [] };
  if (conv.modello !== modelloId) conv.messaggi = []; // cambio modello = nuova conversazione
  conv.modello = modelloId;
  conversazioni.set(convId, conv);
  conv.messaggi.push({ role: "user", content: messaggio });

  // Streaming verso il browser (Server-Sent Events)
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  const invia = (tipo, dati) => res.write(`data: ${JSON.stringify({ tipo, ...dati })}\n\n`);
  invia("inizio", { conversazione: convId });

  try {
    if (DEMO) await rispostaDemo(modello, messaggio, invia);
    else await agente(modello, conv.messaggi, invia, (msg) => registraConsumo(utente.id, msg));
  } catch (err) {
    console.error(err);
    const testo = err instanceof Anthropic.AuthenticationError ? "Chiave API non valida."
      : err instanceof Anthropic.RateLimitError ? "Troppe richieste, riprova tra poco."
      : err instanceof Anthropic.APIError ? `Errore dell'API (${err.status}).`
      : "Errore interno.";
    invia("errore", { testo });
  }
  invia("fine", { utilizzo: statoUtente(utente).utilizzo });
  res.end();
});

// ─── Il ciclo dell'agente: pensa → usa strumenti → continua ─────
async function agente(modello, messaggi, invia, alConsumo) {
  const tools = modello.strumenti.map((n) => STRUMENTI[n].definizione);
  const conFallback = modello.motore !== "claude-haiku-5-5";
  let tentativiJson = 0;

  for (let giro = 0; giro < 10; giro++) {
    const stream = client.beta.messages.stream({
      model: modello.motore,
      max_tokens: 64000,
      system: SYSTEM(modello),
      output_config: { effort: modello.effort },
      ...(tools.length ? { tools } : {}),
      ...(conFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
      messages: messaggi,
    });
    stream.on("text", (delta) => invia("testo", { testo: delta }));
    stream.on("contentBlock", (b) => { if (b.type === "tool_use") invia("strumento", { nome: b.name, stato: "inizio" }); });

    let msg;
    try {
      msg = await stream.finalMessage();
      tentativiJson = 0;
      alConsumo(msg);
    } catch (err) {
      if (err instanceof Anthropic.APIError || tentativiJson++ >= 2) throw err;
      continue; // input dello strumento illeggibile o connessione caduta: ripeti il giro
    }

    if (msg.stop_reason === "refusal") {
      messaggi.push({ role: "assistant", content: msg.content });
      invia("testo", { testo: "\n\n_Non posso aiutarti con questa richiesta._" });
      return;
    }
    messaggi.push({ role: "assistant", content: msg.content });
    if (msg.stop_reason === "pause_turn") continue;

    const chiamate = msg.content.filter((b) => b.type === "tool_use");
    if (chiamate.length === 0) return;
    if (msg.stop_reason === "max_tokens") throw new Error("Risposta troncata (max_tokens)");

    const risultati = [];
    for (const c of chiamate) {
      const strumento = modello.strumenti.includes(c.name) ? STRUMENTI[c.name] : null;
      try {
        if (!strumento) throw new Error("Strumento non disponibile");
        const out = await strumento.esegui(c.input);
        invia("strumento", { nome: c.name, stato: "fatto", ...out });
        risultati.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(out) });
      } catch (err) {
        invia("strumento", { nome: c.name, stato: "errore" });
        risultati.push({ type: "tool_result", tool_use_id: c.id, is_error: true, content: String(err.message ?? err) });
      }
    }
    messaggi.push({ role: "user", content: risultati });
  }
}

// ─── Modalità demo (senza chiave API) ───────────────────────────
async function rispostaDemo(modello, messaggio, invia) {
  const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
  const scrivi = async (t) => { for (const parola of t.split(/(\s+)/)) { invia("testo", { testo: parola }); await pausa(25); } };
  const vuoleSito = /\bsit[oi]\b|pagina web|landing/i.test(messaggio);

  if (vuoleSito && modello.strumenti.includes("crea_sito")) {
    await scrivi(`Certo! Creo il sito per te con ${modello.nome}…\n\n`);
    invia("strumento", { nome: "crea_sito", stato: "inizio" });
    await pausa(800);
    const out = await STRUMENTI.crea_sito.esegui({ nome: "demo-nova", html: htmlDemo(messaggio) });
    invia("strumento", { nome: "crea_sito", stato: "fatto", ...out });
    await scrivi(`Fatto! Il sito è online. (Questa è la **modalità demo**: collega la chiave API e Nova costruirà siti veri su misura.)`);
  } else if (vuoleSito) {
    await scrivi(`La creazione di siti è disponibile da **Nova Pro** in su. Passa a un piano superiore per sbloccarla!`);
  } else {
    await scrivi(`Ciao! Sono **${modello.nome}** (motore: ${modello.motore}). Sono in **modalità demo**: per risposte vere serve la chiave API di Anthropic. Prova a chiedermi "creami un sito" con Nova Pro o superiore!`);
  }
}

function htmlDemo(richiesta) {
  const esc = richiesta.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  return `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Creato da Nova</title>
<style>body{margin:0;font-family:system-ui,sans-serif;background:linear-gradient(135deg,#1e1b4b,#7c3aed);color:#fff;min-height:100vh;display:grid;place-items:center;text-align:center}main{max-width:640px;padding:2rem}h1{font-size:3rem;margin:0 0 1rem}p{opacity:.85;font-size:1.15rem}</style></head>
<body><main><h1>✨ Creato da Nova</h1><p>Hai chiesto: “${esc}”</p><p>Questo è un sito di esempio (modalità demo).</p></main></body></html>`;
}


await fs.mkdir(SITI_DIR, { recursive: true });
app.listen(PORT, () => {
  console.log(`Nova è attiva su http://localhost:${PORT}`);
  if (DEMO) console.log("  • Modalità DEMO: nessuna chiave API, risposte simulate");
  if (PAGAMENTI_FINTI) console.log("  • Pagamenti FINTI: si cambia piano senza pagare (solo in prova)");
  else if (!stripe) console.log("  • Stripe non configurato: i piani a pagamento non si possono acquistare");
});
