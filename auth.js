// Registrazione, accesso e sessioni
import crypto from "crypto";
import { promisify } from "util";
import { db } from "./db.js";

const scrypt = promisify(crypto.scrypt);
const DURATA_SESSIONE_GIORNI = 30;
export const COOKIE = "nova_sessione";

async function hashPassword(password) {
  const sale = crypto.randomBytes(16);
  const chiave = await scrypt(password, sale, 64);
  return `scrypt$${sale.toString("hex")}$${chiave.toString("hex")}`;
}

async function verificaPassword(password, salvato) {
  const [, saleHex, chiaveHex] = salvato.split("$");
  const atteso = Buffer.from(chiaveHex, "hex");
  const chiave = await scrypt(password, Buffer.from(saleHex, "hex"), atteso.length);
  return crypto.timingSafeEqual(chiave, atteso);
}

const emailValida = (e) => typeof e === "string" && e.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export async function registra(email, password) {
  email = String(email ?? "").trim().toLowerCase();
  if (!emailValida(email)) throw new ErroreUtente("Email non valida");
  if (typeof password !== "string" || password.length < 8) throw new ErroreUtente("La password deve avere almeno 8 caratteri");
  if (password.length > 200) throw new ErroreUtente("Password troppo lunga");
  if (db.prepare("SELECT 1 FROM utenti WHERE email = ?").get(email)) throw new ErroreUtente("Esiste già un account con questa email");
  const hash = await hashPassword(password);
  const r = db.prepare("INSERT INTO utenti (email, password_hash) VALUES (?, ?)").run(email, hash);
  return creaSessione(Number(r.lastInsertRowid));
}

export async function accedi(email, password) {
  email = String(email ?? "").trim().toLowerCase();
  const u = db.prepare("SELECT id, password_hash FROM utenti WHERE email = ?").get(email);
  // Stesso messaggio e tempo simile se l'email non esiste, per non rivelare chi è registrato
  const ok = u ? await verificaPassword(String(password ?? ""), u.password_hash) : (await hashPassword("x"), false);
  if (!ok) throw new ErroreUtente("Email o password sbagliate");
  return creaSessione(u.id);
}

function creaSessione(utenteId) {
  const token = crypto.randomBytes(32).toString("hex");
  db.prepare(`INSERT INTO sessioni (token, utente_id, scade_il) VALUES (?, ?, datetime('now', ?))`)
    .run(token, utenteId, `+${DURATA_SESSIONE_GIORNI} days`);
  return token;
}

export function esci(token) {
  if (token) db.prepare("DELETE FROM sessioni WHERE token = ?").run(token);
}

export function utenteDaToken(token) {
  if (!token) return null;
  return db.prepare(`
    SELECT u.id, u.email, u.piano, u.stripe_customer, u.stripe_sub
    FROM sessioni s JOIN utenti u ON u.id = s.utente_id
    WHERE s.token = ? AND s.scade_il > datetime('now')`).get(token) ?? null;
}

export const opzioniCookie = () => ({
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  maxAge: DURATA_SESSIONE_GIORNI * 24 * 3600 * 1000,
  path: "/",
});

export class ErroreUtente extends Error {}

// Limite semplice ai tentativi di accesso (per IP), contro chi prova password a raffica
const tentativi = new Map();
export function troppiTentativi(ip) {
  const ora = Date.now();
  const lista = (tentativi.get(ip) ?? []).filter((t) => ora - t < 15 * 60 * 1000);
  lista.push(ora);
  tentativi.set(ip, lista);
  return lista.length > 20;
}
