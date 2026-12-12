// Contenu adulte : classement des séries, décisions manuelles partagées, code PIN et règles de déverrouillage.
// Fonctions pures : ni navigateur ni réseau (le calcul du code PIN reçoit `subtle` de WebCrypto, l'heure est
// toujours passée en paramètre). Testées dans tests/unit_adult.mjs.
//
// C'est un rideau de confidentialité dans l'application, pas un contrôle d'accès : voir docs/fr/security.md.
import { compareStamp } from './sync.js';

// ───────────── Classement d'une série ─────────────
// Ordre de priorité :
//  1. une décision manuelle (« adult » ou « safe ») ;
//  2. sinon le serveur : Suwayomi (source signalée 18+), Komga (âge minimal >= 18), Dossiers (sous-dossier adulte) ;
//  3. sinon un genre de la liste (noms exacts, sans tenir compte de la casse).
// Les lecteurs ne fournissent que des signaux bruts (`server`, `genres`) : le calcul se fait ici, une seule fois.

/** Genres considérés adultes tant que l'installation n'a pas choisi sa liste. « Ecchi » et « Mature » n'y sont pas. */
export const DEFAULT_GENRES = Object.freeze(['Adult', 'Hentai', 'Smut', 'Pornographic', '18+']);
export const MAX_GENRES = 40;
const MAX_GENRE_LEN = 40;

export const BY = Object.freeze({ MANUAL: 'manual', SERVER: 'server', GENRE: 'genre', NONE: 'none' });

const fold = (s) => String(s ?? '').normalize('NFKC').trim().toLowerCase();

/** Liste de genres propre : textes non vides, sans doublon (casse comprise), bornée. */
export function cleanGenres(list) {
  const seen = new Set();
  const out = [];
  for (const g of Array.isArray(list) ? list : []) {
    const name = String(g ?? '').normalize('NFKC').trim().slice(0, MAX_GENRE_LEN);
    if (!name || seen.has(fold(name))) continue;
    seen.add(fold(name));
    out.push(name);
    if (out.length >= MAX_GENRES) break;
  }
  return out;
}

/** Vrai si l'un des genres de la série porte exactement le nom d'un genre de la liste. */
export function genreMatches(genres, list = DEFAULT_GENRES) {
  const wanted = new Set(list.map(fold));
  return (Array.isArray(genres) ? genres : []).some((g) => wanted.has(fold(g)));
}

/**
 * Classement d'une série à partir de ses signaux :
 *   decision : 'adult' | 'safe' | null (décision manuelle)
 *   server   : vrai si le serveur dit « adulte » (faux ou absent : il ne dit rien)
 *   genres   : genres annoncés par le serveur
 * Renvoie { adult, by } où `by` dit ce qui a décidé.
 */
export function classify({ decision = null, server = false, genres = [] } = {}, list = DEFAULT_GENRES) {
  if (decision === 'adult') return { adult: true, by: BY.MANUAL };
  if (decision === 'safe') return { adult: false, by: BY.MANUAL };
  if (server === true) return { adult: true, by: BY.SERVER };
  if (genreMatches(genres, list)) return { adult: true, by: BY.GENRE };
  return { adult: false, by: BY.NONE };
}

// ───────────── Document des décisions ─────────────
// Un seul pour l'installation, rangé dans le stockage clé-valeur des serveurs (comme matching.js) :
//   { v: 1, e: [ { k: 'adult' | 'safe', s, i, t, rev, dev, at, del? } ], g?: { l: [genres], rev, dev, at } }
// Une entrée désigne une série (serveur, identifiant natif) ; `t` est le titre au moment de la décision, pour
// l'afficher si la série n'existe plus. Chaque entrée porte une révision et l'appareil qui l'a écrite ; défaire une
// décision laisse une marque (del) pour que les autres appareils ne la ramènent pas. `g` est la liste des genres,
// une valeur unique : la plus haute estampille l'emporte.

export const KIND = Object.freeze({ ADULT: 'adult', SAFE: 'safe' });
export const MAX_LIVE = 500;   // décisions actives gardées
export const MAX_TOMBS = 200;  // marques gardées
const MAX_SERVER = 40;
const MAX_ID = 200;
const MAX_TITLE = 120;
const MAX_REV = 1e9;

const str = (v) => (typeof v === 'string' ? v : Number.isFinite(v) ? String(v) : '');
const clip = (v, max) => str(v).slice(0, max);
const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);

/** Série désignée par une décision. */
export const ref = (server, id, title = '') => ({ s: clip(server, MAX_SERVER), i: clip(id, MAX_ID), t: clip(title, MAX_TITLE) });
const valid = (r) => !!r && !!r.s && !!r.i;
/** Clé d'une série : serveur et identifiant natif, sans le titre. */
export const refKey = (r) => `${r.s}:${encodeURIComponent(r.i)}`;

export const emptyDoc = () => ({ v: 1, e: [] });

function cleanEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.k !== KIND.ADULT && raw.k !== KIND.SAFE) return null;
  const r = ref(raw.s, raw.i, raw.t);
  if (!valid(r)) return null;
  const rev = Number.isInteger(raw.rev) && raw.rev >= 0 ? Math.min(raw.rev, MAX_REV) : 0;
  const e = { k: raw.k, s: r.s, i: r.i, t: r.t, rev, dev: clip(raw.dev, MAX_SERVER), at: Number.isFinite(raw.at) && raw.at > 0 ? Math.floor(raw.at) : 0 };
  if (raw.del) { e.del = 1; e.t = ''; }
  return e;
}
const keyOf = (e) => refKey(e);

function compareEntry(x, y) {
  return compareStamp(x.rev, x.dev, y.rev, y.dev)
    || (x.del || 0) - (y.del || 0)
    || x.at - y.at
    || cmp(x.k, y.k)
    || cmp(JSON.stringify(x), JSON.stringify(y));
}
const newestFirst = (x, y) => (y.e.at - x.e.at) || cmp(x.key, y.key);

function cleanGenreEntry(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.l)) return null;
  const rev = Number.isInteger(raw.rev) && raw.rev >= 0 ? Math.min(raw.rev, MAX_REV) : 0;
  return { l: cleanGenres(raw.l), rev, dev: clip(raw.dev, MAX_SERVER), at: Number.isFinite(raw.at) && raw.at > 0 ? Math.floor(raw.at) : 0 };
}
const compareGenres = (x, y) => compareStamp(x.rev, x.dev, y.rev, y.dev) || x.at - y.at || cmp(JSON.stringify(x.l), JSON.stringify(y.l));
const betterGenres = (a, b) => (!a ? b : !b ? a : compareGenres(b, a) > 0 ? b : a);

function build(entries) {
  const byKey = new Map();
  for (const raw of entries) {
    const e = cleanEntry(raw);
    if (!e) continue;
    const key = keyOf(e);
    if (!byKey.has(key) || compareEntry(e, byKey.get(key)) > 0) byKey.set(key, e);
  }
  return byKey;
}
function finish(byKey, g) {
  const all = [...byKey].map(([key, e]) => ({ key, e }));
  const keep = (list, max) => list.sort(newestFirst).slice(0, max);
  const live = keep(all.filter((x) => !x.e.del), MAX_LIVE);
  const tombs = keep(all.filter((x) => x.e.del), MAX_TOMBS);
  const doc = { v: 1, e: [...live, ...tombs].sort((x, y) => cmp(x.key, y.key)).map((x) => x.e) };
  if (g) doc.g = g; // ordre canonique : deux appareils qui ont les mêmes données écrivent le même texte
  return doc;
}
const entriesOf = (doc) => (Array.isArray(doc?.e) ? doc.e : []);

/** Document propre à partir de n'importe quelle valeur (objet, texte déjà lu, rien). */
export const sanitize = (raw) => finish(build(entriesOf(raw)), cleanGenreEntry(raw?.g));

/** Fusion de deux documents, entrée par entrée. Commutative et idempotente ; associative tant que les bornes ne sont pas atteintes. */
export const mergeDocs = (a, b) => finish(build([...entriesOf(a), ...entriesOf(b)]), betterGenres(cleanGenreEntry(a?.g), cleanGenreEntry(b?.g)));

/** Décisions actives : { key, kind, s, i, t, rev, dev, at }. */
export function entries(doc) {
  return [...build(entriesOf(doc))].filter(([, e]) => !e.del)
    .map(([key, e]) => ({ key, kind: e.k, s: e.s, i: e.i, t: e.t, rev: e.rev, dev: e.dev, at: e.at }));
}

/** Décision active pour une série : 'adult', 'safe' ou null. */
export function decisionFor(doc, r) {
  const e = build(entriesOf(doc)).get(refKey(r));
  return e && !e.del ? e.k : null;
}

/** Liste de genres de l'installation : celle du document, sinon celle par défaut. */
export function genresOf(doc) {
  const g = cleanGenreEntry(doc?.g);
  return g ? g.l : [...DEFAULT_GENRES];
}

const stamp = (prev, ctx) => ({ rev: Math.min(MAX_REV, (prev?.rev || 0) + 1), dev: clip(ctx.device, MAX_SERVER), at: Math.floor(ctx.now ?? 0) });

/** Décision manuelle sur une série. Renvoie { ok, doc } ; refus : { ok: false, reason: 'invalid' | 'full' }. */
export function decide(doc, kind, r, ctx) {
  if (!valid(r) || (kind !== KIND.ADULT && kind !== KIND.SAFE)) return { ok: false, reason: 'invalid' };
  const byKey = build(entriesOf(doc));
  const key = refKey(r);
  const prev = byKey.get(key);
  const replacing = !!prev && !prev.del;
  if (!replacing && [...byKey.values()].filter((e) => !e.del).length >= MAX_LIVE) return { ok: false, reason: 'full' };
  byKey.set(key, cleanEntry({ k: kind, s: r.s, i: r.i, t: r.t, ...stamp(prev, ctx) }));
  return { ok: true, doc: finish(byKey, cleanGenreEntry(doc?.g)) };
}

/** Retire la décision d'une série (marque de suppression). Sans effet si elle n'en a pas. */
export function clear(doc, r, ctx) {
  const byKey = build(entriesOf(doc));
  const key = refKey(r);
  const prev = byKey.get(key);
  if (!prev || prev.del) return { ok: true, doc: sanitize(doc) };
  byKey.set(key, cleanEntry({ ...prev, del: 1, ...stamp(prev, ctx) }));
  return { ok: true, doc: finish(byKey, cleanGenreEntry(doc?.g)) };
}

/** Remplace la liste des genres (une liste vide est permise : aucun genre ne classe plus de série). */
export function setGenres(doc, list, ctx) {
  const prev = cleanGenreEntry(doc?.g);
  const g = { l: cleanGenres(list), ...stamp(prev, ctx) };
  return { ok: true, doc: finish(build(entriesOf(doc)), g) };
}

// ───────────── Code PIN ─────────────
// Seule une empreinte salée est conservée : PBKDF2-SHA256, sel aléatoire propre au profil, beaucoup d'itérations.
// Le code lui-même n'est jamais enregistré ni journalisé. Quatre à huit chiffres se devinent vite avec l'empreinte en
// main (voir docs/fr/security.md) : le calcul lent ralentit l'attaque, il ne la rend pas impossible.

export const PIN_MIN = 4;
export const PIN_MAX = 8;
export const PBKDF2_ITERATIONS = 600000;
const MAX_ITERATIONS = 5000000; // un document venu d'un serveur ne doit pas pouvoir geler l'appareil
const SALT_BYTES = 16;
const HASH_BITS = 256;

export const validPin = (pin) => typeof pin === 'string' && /^\d+$/.test(pin) && pin.length >= PIN_MIN && pin.length <= PIN_MAX;

const toB64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const isB64 = (s, n) => typeof s === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(s) && (() => { try { return fromB64(s).length === n; } catch { return false; } })();

async function derive(pin, salt, iterations, subtle) {
  if (!subtle) throw new Error('webcrypto-unavailable');
  const key = await subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, HASH_BITS));
}

/** Enregistrement à ranger dans le profil : { v, a, it, s (sel), h (empreinte) }, ou null si l'enregistrement est inutilisable. */
export function cleanPin(rec) {
  if (!rec || typeof rec !== 'object' || rec.a !== 'PBKDF2-SHA256') return null;
  if (!Number.isInteger(rec.it) || rec.it < 1 || rec.it > MAX_ITERATIONS) return null;
  if (!isB64(rec.s, SALT_BYTES) || !isB64(rec.h, HASH_BITS / 8)) return null;
  return { v: 1, a: rec.a, it: rec.it, s: rec.s, h: rec.h };
}

/** Crée l'enregistrement d'un code : `subtle` (WebCrypto), `random(n)` (octets aléatoires) et `iterations` sont injectables. */
export async function makePin(pin, { subtle = globalThis.crypto?.subtle, random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)), iterations = PBKDF2_ITERATIONS } = {}) {
  if (!validPin(pin)) throw new Error('invalid-pin');
  const salt = random(SALT_BYTES);
  const hash = await derive(pin, salt, iterations, subtle);
  return { v: 1, a: 'PBKDF2-SHA256', it: iterations, s: toB64(salt), h: toB64(hash) };
}

/** Vrai si le code correspond à l'enregistrement. Comparaison en temps constant ; faux pour un enregistrement inutilisable. */
export async function checkPin(pin, rec, { subtle = globalThis.crypto?.subtle } = {}) {
  const clean = cleanPin(rec);
  if (!clean || !validPin(pin)) return false;
  const got = await derive(pin, fromB64(clean.s), clean.it, subtle);
  const want = fromB64(clean.h);
  let diff = got.length ^ want.length;
  for (let k = 0; k < want.length; k++) diff |= (got[k] ?? 0) ^ want[k];
  return diff === 0;
}

// ───────────── Essais successifs ─────────────
// Par appareil : après plusieurs échecs, l'essai suivant n'est accepté qu'après un délai croissant. Quelqu'un qui vide
// le stockage du navigateur repart de zéro : c'est une limite assumée (voir la documentation).

/** Délai imposé après le n-ième échec consécutif (index n - 1, le dernier vaut pour les suivants), en ms. */
export const DELAYS = Object.freeze([0, 0, 5000, 15000, 30000, 60000, 300000, 900000]);
export const FORGET_FAILURES_AFTER = 24 * 3600 * 1000;

export const noAttempts = () => ({ n: 0, last: 0, until: 0 });

/** État relu depuis le stockage : champs bornés, échecs anciens oubliés. */
export function readAttempts(raw, now) {
  const n = Number.isInteger(raw?.n) && raw.n > 0 ? Math.min(raw.n, 1000) : 0;
  const last = Number.isFinite(raw?.last) ? raw.last : 0;
  const until = Number.isFinite(raw?.until) ? raw.until : 0;
  if (!n || now - last > FORGET_FAILURES_AFTER) return noAttempts();
  return { n, last, until };
}
/** Millisecondes à attendre avant le prochain essai (0 : on peut essayer). */
export const waitMs = (state, now) => Math.max(0, (state?.until || 0) - now);
export function recordFailure(state, now, delays = DELAYS) {
  const n = Math.min(1000, (state?.n || 0) + 1);
  return { n, last: now, until: now + delays[Math.min(n, delays.length) - 1] };
}
export const recordSuccess = noAttempts;

// ───────────── Durée du déverrouillage ─────────────
// L'état « déverrouillé » ne vit qu'en mémoire. Il prend fin : quand l'application reste en arrière-plan plus de
// `idleMs`, quand le profil change, quand `maxMs` s'est écoulé depuis le déverrouillage, ou sur demande.

export const LIMITS = Object.freeze({ idleMs: 5 * 60000, maxMs: 60 * 60000 });
export const IDLE_CHOICES = Object.freeze([1, 5, 15, 30]);   // minutes
export const MAX_CHOICES = Object.freeze([30, 60, 120]);     // minutes

export const unlockedAt = (now, profile) => ({ at: now, hiddenAt: null, profile });
/** Pourquoi le déverrouillage a pris fin ('max', 'idle', 'profile'), ou null s'il tient encore. */
export function expiry(state, now, profile, limits = LIMITS) {
  if (!state) return null;
  if (state.profile !== profile) return 'profile';
  if (now - state.at >= limits.maxMs) return 'max';
  if (state.hiddenAt !== null && now - state.hiddenAt > limits.idleMs) return 'idle';
  return null;
}
/** L'application passe en arrière-plan. */
export const hidden = (state, now) => (state && state.hiddenAt === null ? { ...state, hiddenAt: now } : state);
/** L'application revient au premier plan : null si le déverrouillage a pris fin entre-temps. */
export function shown(state, now, profile, limits = LIMITS) {
  if (!state) return null;
  return expiry(state, now, profile, limits) ? null : { ...state, hiddenAt: null };
}
