// Verrou du contenu adulte, côté navigateur : état « déverrouillé » en mémoire seulement (un rechargement reverrouille),
// code PIN du profil actif, essais limités par appareil. Les règles elles-mêmes (durées, délais, empreinte) sont dans
// adult.js, sans navigateur ; la façade (api.js) n'apprend ici que « le contenu adulte peut-il s'afficher ? ».
//
// C'est un rideau de confidentialité dans l'application, pas un contrôle d'accès (voir docs/fr/security.md).
import * as api from './api.js';
import * as profiles from './profiles.js';
import * as adult from './adult.js';
import { getSettings } from './store.js';

/** Événement « change » à chaque verrouillage ou déverrouillage. */
export const events = new EventTarget();

let state = null;       // adult.unlockedAt(...) ou null
let maxTimer = 0;
let idleTimer = 0;

const readJson = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
// Réservé aux tests (docs/fr/development.md) : la clé `scrollarr.dev.adult` ({ idleMs, maxMs, delays }) n'est écrite par aucun
// écran. Une valeur invalide est ignorée.
function dev() {
  const o = readJson('scrollarr.dev.adult');
  const ms = (n) => (Number.isFinite(n) && n >= 0 ? n : undefined);
  return { idleMs: ms(o?.idleMs), maxMs: ms(o?.maxMs), delays: Array.isArray(o?.delays) && o.delays.every((n) => Number.isFinite(n) && n >= 0) && o.delays.length ? o.delays : null };
}
/** Durées en vigueur : réglages de cet appareil (5 minutes en arrière-plan, 1 heure au plus par défaut). */
export function limits() {
  const cfg = getSettings();
  const d = dev();
  return { idleMs: d.idleMs ?? cfg.adultIdleMin * 60000, maxMs: d.maxMs ?? cfg.adultMaxMin * 60000 };
}

const profileId = () => profiles.active().id;
/** Le profil actif a-t-il un code PIN ? Sans code, il ne peut pas déverrouiller. */
export const hasPin = () => !!profiles.pinOf();
/** WebCrypto n'existe qu'en contexte sécurisé (HTTPS, ou localhost) : sans lui, aucun code ne peut être défini ni vérifié. */
export const cryptoAvailable = () => !!globalThis.crypto?.subtle;

function emit() {
  api.adultChanged();
  events.dispatchEvent(new Event('change'));
}
function release() {
  clearTimeout(maxTimer); clearTimeout(idleTimer);
  if (!state) return;
  state = null;
  emit();
}
/** Le contenu adulte est-il déverrouillé ? Vérifie au passage les règles d'expiration. */
export function isUnlocked() {
  if (!state) return false;
  if (!hasPin() || adult.expiry(state, Date.now(), profileId(), limits())) { release(); return false; }
  return true;
}
function arm() {
  clearTimeout(maxTimer);
  if (!state) return;
  const left = Math.max(0, state.at + limits().maxMs - Date.now());
  maxTimer = setTimeout(isUnlocked, Math.min(left + 50, 2 ** 31 - 1));
}

// Passage en arrière-plan : l'heure est notée ; au retour, ou à l'échéance si le navigateur laisse tourner les minuteries,
// le déverrouillage prend fin quand l'absence a duré plus que le délai.
document.addEventListener('visibilitychange', () => {
  if (!state) return;
  const now = Date.now();
  if (document.hidden) {
    state = adult.hidden(state, now);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(isUnlocked, Math.min(limits().idleMs + 50, 2 ** 31 - 1));
  } else {
    clearTimeout(idleTimer);
    const next = adult.shown(state, now, profileId(), limits());
    if (next) state = next; else release();
  }
});
api.setAdultGate(isUnlocked);

/** Verrouille tout de suite. */
export const lock = release;

// ── Essais successifs (par appareil, par profil) ──
const attemptKey = () => `scrollarr.adult.attempts.${profileId()}`;
const attempts = () => adult.readAttempts(readJson(attemptKey()), Date.now());
const saveAttempts = (a) => { try { localStorage.setItem(attemptKey(), JSON.stringify(a)); } catch { /* stockage refusé : le délai ne tiendra que cette fois */ } };
/** Millisecondes à attendre avant le prochain essai. */
export const waitLeft = () => adult.waitMs(attempts(), Date.now());

/**
 * Vérifie un code contre l'empreinte du profil, en comptant les échecs. Renvoie { ok: true } ou
 * { ok: false, reason: 'wait' | 'wrong' | 'nopin' | 'crypto', wait } (`wait` : millisecondes avant le prochain essai).
 */
export async function verify(pin) {
  const rec = profiles.pinOf();
  if (!rec) return { ok: false, reason: 'nopin', wait: 0 };
  const wait = waitLeft();
  if (wait > 0) return { ok: false, reason: 'wait', wait };
  let good;
  try { good = await adult.checkPin(pin, rec); } catch { return { ok: false, reason: 'crypto', wait: 0 }; }
  if (good) { saveAttempts(adult.recordSuccess()); return { ok: true }; }
  const next = adult.recordFailure(attempts(), Date.now(), dev().delays || adult.DELAYS);
  saveAttempts(next);
  return { ok: false, reason: 'wrong', wait: adult.waitMs(next, Date.now()) };
}

/** Déverrouille si le code est bon. Même réponse que verify(). */
export async function unlock(pin) {
  const r = await verify(pin);
  if (r.ok) { state = adult.unlockedAt(Date.now(), profileId()); arm(); emit(); }
  return r;
}

// ── Définir, changer, retirer le code ──
/** Définit le code d'un profil qui n'en a pas (la page demande le code actuel avant tout changement). */
export async function setPin(pin) {
  if (!adult.validPin(pin)) throw new Error('invalid-pin');
  await profiles.setPin(profileId(), await adult.makePin(pin));
  emit();
}
/** Change le code : l'ancien est vérifié (et compté) d'abord. */
export async function changePin(current, next) {
  const v = await verify(current);
  if (!v.ok) return v;
  await setPin(next);
  return { ok: true };
}
/** Retire le code : l'ancien est vérifié d'abord, puis le profil se reverrouille et ne peut plus déverrouiller. */
export async function removePin(current) {
  const v = await verify(current);
  if (!v.ok) return v;
  await profiles.setPin(profileId(), null);
  release();
  emit();
  return { ok: true };
}
