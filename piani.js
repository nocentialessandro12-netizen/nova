// Piani, prezzi e budget di Nova.
// Il budget è quanto Nova può spendere in API per ogni utente al mese (in dollari):
// così un utente non può mai costarti più di quanto paga.
export const ORDINE_PIANI = ["free", "pro", "max", "ultra"];

export const PIANI = {
  free:  { nome: "Free",  prezzo: "0 €",       budgetMensileUsd: 0.30, stripePrice: null },
  pro:   { nome: "Pro",   prezzo: "19,99 €/mese", budgetMensileUsd: 8,    stripePrice: process.env.STRIPE_PRICE_PRO },
  max:   { nome: "Max",   prezzo: "49,99 €/mese", budgetMensileUsd: 22,   stripePrice: process.env.STRIPE_PRICE_MAX },
  ultra: { nome: "Ultra", prezzo: "99,99 €/mese", budgetMensileUsd: 45,   stripePrice: process.env.STRIPE_PRICE_ULTRA },
};

// Prezzi API in dollari per milione di token (input / output)
export const PREZZI_MODELLI = {
  "claude-haiku-5-5":  { input: 0.10, output: 0.50 },
  "claude-sonnet-5-5": { input: 2,    output: 10 },
  "claude-opus-5-5":   { input: 4,    output: 20 },
  "claude-fable-5-2":  { input: 8,    output: 40 },
};

export const livello = (piano) => ORDINE_PIANI.indexOf(piano);

export function pianoDaPriceId(priceId) {
  return ORDINE_PIANI.find((p) => PIANI[p].stripePrice && PIANI[p].stripePrice === priceId) ?? null;
}

// Costo di una risposta. Prende il modello che ha risposto davvero (con un fallback può essere un altro).
export function costoUsd(motore, usage) {
  const prezzo = PREZZI_MODELLI[motore] ?? PREZZI_MODELLI["claude-fable-5-2"]; // modello sconosciuto: stima prudente
  const input = (usage.input_tokens ?? 0)
    + (usage.cache_creation_input_tokens ?? 0) * 1.25
    + (usage.cache_read_input_tokens ?? 0) * 0.1;
  return (input * prezzo.input + (usage.output_tokens ?? 0) * prezzo.output) / 1e6;
}
