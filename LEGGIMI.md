# ✦ Nova

La tua piattaforma AI con 4 modelli e piani in abbonamento.

| Modello Nova | Motore | Piano | Può creare siti |
|---|---|---|---|
| Nova Lite | Claude Haiku 5.5 | Free | No |
| Nova Pro | Claude Sonnet 5.5 | Pro | Sì |
| Nova Max | Claude Opus 5.5 | Max | Sì |
| Nova Ultra | Claude Fable 5.2 (il più potente) | Ultra | Sì |

## Come avviarla

Serve Node.js versione 20 o più recente.

```bash
npm install
npm start          # modalità demo, risposte simulate
```

Apri http://localhost:3000

## Come attivare l'AI vera

1. Crea un account su **console.anthropic.com** e aggiungi un metodo di pagamento.
2. In "API Keys" crea una chiave.
3. Avvia così:

```bash
ANTHROPIC_API_KEY=la-tua-chiave npm start
```

⚠️ Non pubblicare mai la chiave e non metterla nel codice.

## Cosa c'è dentro

- `server.js`: il cervello. Contiene i modelli Nova, gli strumenti (per ora `crea_sito`) e il ciclo dell'agente.
- `public/index.html`: il sito con la chat.
- `siti/`: qui finiscono i siti creati da Nova (visibili su `/siti/nome/`).

Per creare un nuovo "modello Nova", aggiungi una voce in `MODELLI` dentro `server.js`.

## Prossimi passi

- [ ] Login degli utenti e database (conversazioni salvate)
- [ ] Pagamenti con Stripe: il piano viene dal database, non dal browser
- [ ] Limiti di messaggi per piano, per controllare i costi
- [ ] Strumento Discord (bot che crea server, canali e ruoli)
- [ ] Pubblicazione dei siti su un dominio vero
- [ ] Ricerca sul web
