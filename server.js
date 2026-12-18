// Nova — server principale
// Avvio: ANTHROPIC_API_KEY=... npm start   (senza chiave parte in "modalità demo")
import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITI_DIR = path.join(ROOT, "siti");
const PORT = process.env.PORT || 3000;
const DEMO = !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN;
const client = DEMO ? null : new Anthropic();

// ─── I modelli Nova ─────────────────────────────────────────────
// Ogni modello Nova = motore Claude + personalità + strumenti + piano richiesto
const PIANI = ["free", "pro", "max", "ultra"];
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
const conversazioni = new Map();

// ─── Server ─────────────────────────────────────────────────────
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(ROOT, "public")));
app.use("/siti", express.static(SITI_DIR));

app.get("/api/modelli", (_req, res) => {
  res.json({
    demo: DEMO,
    modelli: Object.entries(MODELLI).map(([id, m]) => ({ id, nome: m.nome, piano: m.piano, descrizione: m.descrizione })),
  });
});

app.post("/api/chat", async (req, res) => {
  const { messaggio, modello: modelloId, piano, conversazione } = req.body ?? {};
  const modello = MODELLI[modelloId];
  if (!modello || typeof messaggio !== "string" || !messaggio.trim()) {
    return res.status(400).json({ errore: "Richiesta non valida" });
  }
  // Controllo del piano (per ora il piano arriva dal browser: con login e Stripe arriverà dal database)
  if (PIANI.indexOf(piano) < PIANI.indexOf(modello.piano)) {
    return res.status(403).json({ errore: `${modello.nome} richiede il piano ${modello.piano.toUpperCase()}` });
  }

  const convId = typeof conversazione === "string" && conversazioni.has(conversazione) ? conversazione : crypto.randomUUID();
  const conv = conversazioni.get(convId) ?? { modello: modelloId, messaggi: [] };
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
    else await agente(modello, conv.messaggi, invia);
  } catch (err) {
    console.error(err);
    const testo = err instanceof Anthropic.AuthenticationError ? "Chiave API non valida."
      : err instanceof Anthropic.RateLimitError ? "Troppe richieste, riprova tra poco."
      : err instanceof Anthropic.APIError ? `Errore dell'API (${err.status}).`
      : "Errore interno.";
    invia("errore", { testo });
  }
  invia("fine", {});
  res.end();
});

// ─── Il ciclo dell'agente: pensa → usa strumenti → continua ─────
async function agente(modello, messaggi, invia) {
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
  console.log(`Nova è attiva su http://localhost:${PORT}${DEMO ? "  (modalità DEMO: nessuna chiave API)" : ""}`);
});
