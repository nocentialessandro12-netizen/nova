// Pagamenti e abbonamenti con Stripe
import Stripe from "stripe";
import { db } from "./db.js";
import { PIANI, livello, pianoDaPriceId } from "./piani.js";

export const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const URL_SITO = (process.env.URL_SITO || "http://localhost:3000").replace(/\/$/, "");

async function clienteStripe(utente) {
  if (utente.stripe_customer) return utente.stripe_customer;
  const cliente = await stripe.customers.create({ email: utente.email, metadata: { nova_utente_id: String(utente.id) } });
  db.prepare("UPDATE utenti SET stripe_customer = ? WHERE id = ?").run(cliente.id, utente.id);
  return cliente.id;
}

// Pagina di pagamento di Stripe per un nuovo abbonamento
export async function creaCheckout(utente, piano) {
  const price = PIANI[piano]?.stripePrice;
  if (!price) throw new Error(`Manca il prezzo Stripe per il piano ${piano}`);
  const sessione = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: await clienteStripe(utente),
    line_items: [{ price, quantity: 1 }],
    client_reference_id: String(utente.id),
    allow_promotion_codes: true,
    success_url: `${URL_SITO}/?pagamento=ok`,
    cancel_url: `${URL_SITO}/piani.html?pagamento=annullato`,
  });
  return sessione.url;
}

// Area clienti di Stripe: cambiare piano, carta, fatture, disdetta
export async function creaPortale(utente) {
  const sessione = await stripe.billingPortal.sessions.create({
    customer: await clienteStripe(utente),
    return_url: `${URL_SITO}/piani.html`,
  });
  return sessione.url;
}

// Stripe ci avvisa (webhook) quando un abbonamento nasce, cambia o finisce
export function gestisciWebhook(corpoGrezzo, firma) {
  const evento = stripe.webhooks.constructEvent(corpoGrezzo, firma, process.env.STRIPE_WEBHOOK_SECRET);

  const giaVisto = db.prepare("INSERT OR IGNORE INTO eventi_stripe (id) VALUES (?)").run(evento.id).changes === 0;
  if (giaVisto) return;

  if (evento.type.startsWith("customer.subscription.")) {
    aggiornaDaAbbonamento(evento.data.object);
  }
}

const STATI_ATTIVI = new Set(["active", "trialing", "past_due"]);

function aggiornaDaAbbonamento(sub) {
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const utente = db.prepare("SELECT id, stripe_sub FROM utenti WHERE stripe_customer = ?").get(customer);
  if (!utente) return console.warn("Webhook Stripe: cliente sconosciuto", customer);

  const attivo = STATI_ATTIVI.has(sub.status);
  // Un evento vecchio di un altro abbonamento non deve sovrascrivere quello attuale
  if (!attivo && utente.stripe_sub && utente.stripe_sub !== sub.id) return;

  let piano = "free";
  if (attivo) {
    const piani = sub.items.data.map((i) => pianoDaPriceId(i.price.id)).filter(Boolean);
    piano = piani.sort((a, b) => livello(b) - livello(a))[0] ?? "free";
  }
  db.prepare("UPDATE utenti SET piano = ?, stripe_sub = ? WHERE id = ?").run(piano, attivo ? sub.id : null, utente.id);
  console.log(`Piano aggiornato: utente ${utente.id} → ${piano}`);
}
