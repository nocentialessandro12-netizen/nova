// Database di Nova (SQLite integrato in Node: nessun server da installare)
import { DatabaseSync } from "node:sqlite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.NOVA_DATA_DIR || path.join(ROOT, "dati");
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, "nova.db"));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS utenti (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    email           TEXT NOT NULL UNIQUE,
    password_hash   TEXT NOT NULL,
    piano           TEXT NOT NULL DEFAULT 'free',
    stripe_customer TEXT UNIQUE,
    stripe_sub      TEXT,
    creato_il       TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessioni (
    token      TEXT PRIMARY KEY,
    utente_id  INTEGER NOT NULL REFERENCES utenti(id) ON DELETE CASCADE,
    scade_il   TEXT NOT NULL
  );

  -- Consumo di ogni risposta: serve a rispettare il budget del piano e a vedere i costi
  CREATE TABLE IF NOT EXISTS consumi (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    utente_id    INTEGER NOT NULL REFERENCES utenti(id) ON DELETE CASCADE,
    modello      TEXT NOT NULL,
    token_input  INTEGER NOT NULL,
    token_output INTEGER NOT NULL,
    costo_usd    REAL NOT NULL,
    creato_il    TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS consumi_utente_data ON consumi(utente_id, creato_il);

  -- Eventi Stripe già elaborati (Stripe può inviare lo stesso evento più volte)
  CREATE TABLE IF NOT EXISTS eventi_stripe (
    id TEXT PRIMARY KEY
  );
`);
