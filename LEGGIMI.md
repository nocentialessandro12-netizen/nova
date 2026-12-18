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

## Metterla online su Render

Il file `render.yaml` contiene già tutta la configurazione: servizio web in Europa e disco permanente per database e siti.
1. Su **render.com** accedi con GitHub.
2. **New → Blueprint**, scegli il repository `nova` e premi **Apply**.
3. Inserisci le variabili richieste. `URL_SITO` è l'indirizzo che ti dà Render, per esempio `https://nova-xxxx.onrender.com`.

Serve il piano **Starter** (circa 7 $/mese) per avere il disco permanente: con il piano gratuito il database si cancella a ogni riavvio.

## Come attivare i pagamenti (Stripe)

1. Crea un account su **stripe.com**. Prima usa la **modalità test**: si paga con carte finte, per esempio `4242 4242 4242 4242`.
2. In **Prodotti**, crea 3 prodotti con un prezzo **ricorrente mensile**: Nova Pro (19,99 €), Nova Max (49,99 €) e Nova Ultra (99,99 €). Per ognuno copia il **Price ID**, quello che inizia con `price_...`.
3. In **Sviluppatori → Chiavi API**, copia la **chiave segreta** (`sk_test_...`).
4. In **Sviluppatori → Webhook**, aggiungi un endpoint:
   - URL: `https://IL-TUO-SITO/api/stripe/webhook`
   - Eventi: `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`
   - Copia il **segreto di firma** (`whsec_...`).
5. In **Impostazioni → Billing → Portale clienti**, attiva il portale: è dove gli utenti cambiano piano, carta o disdicono.
6. Avvia Nova con tutte le chiavi:

```bash
ANTHROPIC_API_KEY=... \
STRIPE_SECRET_KEY=sk_test_... \
STRIPE_WEBHOOK_SECRET=whsec_... \
STRIPE_PRICE_PRO=price_... \
STRIPE_PRICE_MAX=price_... \
STRIPE_PRICE_ULTRA=price_... \
URL_SITO=https://il-tuo-sito.it \
NODE_ENV=production \
npm start
```

Per provare i webhook sul tuo computer usa la Stripe CLI: `stripe listen --forward-to localhost:3000/api/stripe/webhook`.

**Modalità prova:** se non c'è né la chiave Anthropic né Stripe, i piani si attivano senza pagare, così puoi provare tutto. Appena metti la chiave Anthropic questa modalità si spegne da sola.

## Limiti di utilizzo (per non andare in perdita)

Ogni piano ha un **budget mensile** di spesa API per utente, in `piani.js`: Free 0,30 $, Pro 8 $, Max 22 $, Ultra 45 $. Nova conta il costo reale di ogni risposta. Quando un utente arriva al 100% viene bloccato fino al mese dopo, oppure finché non passa a un piano superiore. Prezzi e budget sono stime iniziali: controllali con i consumi reali (tabella `consumi` nel database).

## Cosa c'è dentro

- `server.js`: il cervello. Contiene i modelli Nova, gli strumenti (per ora `crea_sito`), il ciclo dell'agente e le pagine API.
- `auth.js`: registrazione, accesso e sessioni. Le password sono cifrate con scrypt.
- `pagamenti.js`: Stripe, cioè pagina di pagamento, area clienti e webhook.
- `piani.js`: prezzi, budget e costi dei modelli.
- `db.js`: il database (SQLite, nel file `dati/nova.db`).
- `public/`: le pagine `index.html` (chat), `accedi.html` (login) e `piani.html` (abbonamenti).
- `siti/`: qui finiscono i siti creati da Nova (visibili su `/siti/nome/`).

Per creare un nuovo "modello Nova", aggiungi una voce in `MODELLI` dentro `server.js`.

## Prossimi passi

- [x] Login degli utenti e database
- [x] Pagamenti con Stripe: il piano viene dal database, non dal browser
- [x] Limiti di utilizzo per piano, per controllare i costi
- [ ] Conversazioni salvate nel database (ora si perdono al riavvio)
- [ ] Recupero password via email
- [x] Configurazione per Render (`render.yaml`)
- [ ] Dominio personalizzato
- [ ] Strumento Discord (bot che crea server, canali e ruoli)
- [ ] Pubblicazione dei siti su un dominio vero
- [ ] Ricerca sul web
