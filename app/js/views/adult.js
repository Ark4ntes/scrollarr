// Contenu 18+ : feuilles de saisie du code PIN, panneau des réglages, écran « verrouillé » et bouton de verrouillage.
// Règles : adult.js ; état et essais : lock.js ; filtrage : api.js. Rien ici ne décide de ce qui est adulte.
import * as api from '../api.js';
import * as lock from '../lock.js';
import * as store from '../store.js';
import * as adult from '../adult.js';
import { h, icon, sheet, toast, emptyState, fill } from '../ui.js';
import { t } from '../i18n.js';
import { back, refresh } from '../router.js';

const pinInput = (label, { autocomplete = 'off' } = {}) => h('input', {
  type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: String(adult.PIN_MAX), autocomplete, required: true,
  'aria-label': label, 'data-pin': '', autocapitalize: 'off', spellcheck: 'false',
});
const secs = (ms) => Math.max(1, Math.ceil(ms / 1000));

/** Texte à montrer après un refus de lock.verify() / lock.unlock(). */
export function refusal(r) {
  if (r.reason === 'crypto') return t('Le code PIN exige une connexion sécurisée (HTTPS) : ce navigateur ne peut pas le vérifier ici.');
  if (r.reason === 'nopin') return t('Ce profil n’a pas de code PIN.');
  if (r.reason === 'mismatch') return t('Les deux codes ne correspondent pas.');
  if (r.reason === 'wait') return t('Trop d’essais. Réessayez dans {n} s.', { n: secs(r.wait) });
  return r.wait > 0 ? t('Code incorrect. Réessayez dans {n} s.', { n: secs(r.wait) }) : t('Code incorrect.');
}

/**
 * Une feuille avec une ou plusieurs saisies de code. `fields` : libellés des champs ; `run(values)` renvoie le résultat de
 * lock.* ({ ok } ou refus) ; `ok` est appelé après un succès. Le décompte d'attente est rafraîchi chaque seconde.
 * Résout vrai si la feuille a abouti, faux si elle a été fermée.
 */
function pinSheet({ title, text, fields, action, run, ok, checks = true }) {
  return new Promise((resolve) => {
    let settled = false;
    let tick = 0;
    const finish = (v) => { clearInterval(tick); if (!settled) { settled = true; resolve(v); } };
    sheet(title, (body, close) => {
      const inputs = fields.map((f) => pinInput(f.label, { autocomplete: f.autocomplete }));
      const msg = h('p.note.pin-msg', { role: 'alert' });
      const submit = h('button.btn.primary.wide', { type: 'submit' }, action);
      const waiting = () => {
        clearInterval(tick);
        const left = lock.waitLeft();
        if (left <= 0) { submit.disabled = false; return; }
        submit.disabled = true;
        msg.textContent = refusal({ reason: 'wait', wait: left });
        tick = setInterval(() => { const l = lock.waitLeft(); if (l <= 0) { clearInterval(tick); submit.disabled = false; msg.textContent = ''; } else msg.textContent = refusal({ reason: 'wait', wait: l }); }, 500);
      };
      body.append(
        text ? h('p.note.sheet-note', text) : null,
        h('form.login-form.sheet-form', {
          onsubmit: async (e) => {
            e.preventDefault();
            const values = inputs.map((i) => i.value);
            if (values.some((v) => !adult.validPin(v))) { msg.textContent = t('Le code se compose de 4 à 8 chiffres.'); return; }
            submit.disabled = true;
            msg.textContent = '';
            let r;
            try { r = await run(values); } catch { r = { ok: false, reason: 'error', wait: 0 }; }
            if (r.ok) { finish(true); close(); ok?.(); return; }
            inputs.forEach((i) => { i.value = ''; });
            inputs[0].focus();
            if (r.reason === 'error') { msg.textContent = t('Enregistrement impossible : le serveur ne répond pas.'); submit.disabled = false; return; }
            msg.textContent = refusal(r);
            if (r.wait > 0) waiting(); else submit.disabled = false;
          },
        }, ...fields.map((f, k) => h('label', h('span', f.label), inputs[k])), msg, submit));
      if (checks) waiting(); // un nouveau code ne dépend pas des essais ratés
      setTimeout(() => inputs[0].focus(), 50);
    }, { onClose: () => finish(false) });
  });
}

/** Demande le code du profil et déverrouille. Résout vrai si le contenu est déverrouillé. */
export function askPin({ title = t('Contenu 18+'), text = t('Saisissez le code PIN de ce profil pour afficher le contenu 18+.') } = {}) {
  if (lock.isUnlocked()) return Promise.resolve(true);
  if (!lock.hasPin()) { toast(t('Ce profil n’a pas de code PIN : définissez-en un dans les Réglages.'), { duration: 5000 }); return Promise.resolve(false); }
  return pinSheet({
    title, text, fields: [{ label: t('Code PIN'), autocomplete: 'one-time-code' }], action: t('Déverrouiller'),
    run: ([pin]) => lock.unlock(pin),
    ok: () => toast(t('Contenu 18+ déverrouillé')),
  });
}

const askNew = (title, extra = []) => pinSheet({
  title, text: t('4 à 8 chiffres. Le code reste valable sur tous les appareils de ce profil ; seule son empreinte est enregistrée sur les serveurs.'),
  fields: [...extra, { label: t('Nouveau code'), autocomplete: 'new-password' }, { label: t('Confirmer le nouveau code'), autocomplete: 'new-password' }],
  action: t('Enregistrer'), checks: extra.length > 0,
  run: async (values) => {
    const [a, b] = values.slice(-2);
    if (a !== b) return { ok: false, reason: 'mismatch', wait: 0 };
    if (extra.length) return lock.changePin(values[0], a);
    await lock.setPin(a);
    return { ok: true };
  },
});

/** Définit le code d'un profil qui n'en a pas. */
export const setPinSheet = () => askNew(t('Définir un code PIN'));
/** Change le code (le code actuel est demandé). */
export const changePinSheet = () => askNew(t('Changer le code PIN'), [{ label: t('Code actuel'), autocomplete: 'current-password' }]);
/** Retire le code (le code actuel est demandé). */
export const removePinSheet = () => pinSheet({
  title: t('Retirer le code PIN'),
  text: t('Sans code, ce profil ne pourra plus afficher le contenu 18+.'),
  fields: [{ label: t('Code actuel'), autocomplete: 'current-password' }], action: t('Retirer le code'),
  run: ([pin]) => lock.removePin(pin),
});

// ── Genres considérés comme 18+ ──
function genresSheet(done) {
  sheet(t('Genres considérés comme 18+'), (body, close) => {
    const box = h('textarea', { rows: '5', 'aria-label': t('Genres'), spellcheck: 'false' });
    box.value = api.adultGenres().join('\n');
    const save = (list) => {
      api.setAdultGenres(list);
      toast(t('Genres enregistrés'));
      close();
      done();
      refresh();
    };
    body.append(
      h('p.note.sheet-note', t('Un genre par ligne. Seuls les noms exacts comptent, sans tenir compte de la casse : « Ecchi » ou « Mature » n’en font pas partie par défaut. Une série classée par l’un de ces genres est masquée tant que le contenu n’est pas déverrouillé ; une décision manuelle ou le signal du serveur l’emporte.')),
      box,
      h('div.src-quick',
        h('button.btn.small', { type: 'button', onclick: () => { box.value = api.adultDefaultGenres().join('\n'); } }, t('Rétablir la liste par défaut')),
        h('button.btn.primary.small', { type: 'button', onclick: () => save(box.value.split(/[\n,;]+/)) }, t('Enregistrer'))));
  });
}

/** Panneau « Contenu 18+ » des réglages. Se redessine seul après chaque changement. */
export function adultPanel() {
  const panel = h('section.panel', { 'data-adult-panel': '' });
  const select = (label, key, choices, unit) => h('label.field', h('span.field-label', label),
    h('div.select', h('select', { onchange: (e) => { store.setSetting(key, Number(e.target.value)); lock.isUnlocked(); } },
      choices.map((n) => h('option', { value: n, selected: store.getSettings()[key] === n }, unit(n))))));
  const minutes = (n) => (n === 1 ? t('1 minute') : t('{n} minutes', { n }));
  const duration = (n) => (n % 60 === 0 ? (n === 60 ? t('1 heure') : t('{n} heures', { n: n / 60 })) : minutes(n));

  function paint() {
    const pin = lock.hasPin();
    const on = lock.isUnlocked();
    fill(panel,
      h('h2', t('Contenu 18+')),
      h('p.note', t('Les séries 18+ sont masquées partout tant que le code PIN du profil ne les a pas déverrouillées ; ce n’est qu’un rideau de confidentialité dans l’application, pas un contrôle d’accès : qui peut joindre directement les serveurs de lecture ou ouvrir les outils de développement du navigateur voit encore le contenu.')),
      !lock.cryptoAvailable() ? h('p.note', t('Le code PIN exige une connexion sécurisée (HTTPS) : à cette adresse, il ne peut pas être défini.')) : null,
      !pin
        ? [h('p.note', t('Ce profil n’a pas de code PIN : il ne peut pas afficher le contenu 18+ (un profil d’enfant n’en a pas besoin).')),
          lock.cryptoAvailable() ? h('button.btn', { type: 'button', onclick: async () => { if (await setPinSheet()) { toast(t('Code PIN défini')); paint(); } } }, t('Définir un code PIN')) : null]
        : [
          h('p.note', on ? t('Le contenu 18+ est déverrouillé.') : t('Le contenu 18+ est verrouillé.')),
          h('div.remote-actions',
            on ? h('button.btn', { type: 'button', onclick: () => { lock.lock(); toast(t('Contenu 18+ verrouillé')); } }, icon('lock', 18), t('Verrouiller maintenant'))
              : h('button.btn.primary', { type: 'button', onclick: () => askPin() }, icon('lock', 18), t('Déverrouiller')),
            h('button.btn', { type: 'button', onclick: async () => { if (await changePinSheet()) toast(t('Code PIN changé')); } }, t('Changer le code PIN')),
            h('button.btn', { type: 'button', onclick: async () => { if (await removePinSheet()) { toast(t('Code PIN retiré')); paint(); } } }, t('Retirer le code PIN'))),
          select(t('Reverrouiller après une absence de'), 'adultIdleMin', adult.IDLE_CHOICES, minutes),
          select(t('Durée maximale d’un déverrouillage'), 'adultMaxMin', adult.MAX_CHOICES, duration),
          h('button.btn', { type: 'button', onclick: async () => { if (await askPin({ text: t('Le code est demandé avant de modifier la liste des genres.') })) genresSheet(paint); } }, t('Genres considérés comme 18+')),
          h('p.note', t('Code oublié ? Il ne se réinitialise pas dans l’application : quiconque administre les serveurs peut l’effacer, la procédure est décrite dans la documentation (sécurité, « Code PIN oublié »).')),
        ]);
  }
  lock.events.addEventListener('change', paint);
  paint();
  return panel;
}

/** Écran neutre d'une série ou d'un chapitre 18+ demandé alors que le contenu est verrouillé : ni titre ni couverture. */
export function lockedScreen(retry = refresh) {
  const pin = lock.hasPin();
  return emptyState(t('Contenu verrouillé'),
    pin ? t('Ce contenu est protégé par le code PIN de ce profil.') : t('Ce contenu n’est pas disponible pour ce profil.'),
    h('div.empty-actions',
      pin ? h('button.btn.primary', { type: 'button', onclick: async () => { if (await askPin()) retry(); } }, icon('lock', 18), t('Déverrouiller')) : null,
      h('button.btn', { type: 'button', onclick: () => back('/home') }, t('Retour'))));
}

/** Bouton fixe de verrouillage, visible seulement tant que le contenu 18+ est déverrouillé. */
export function lockButton() {
  const btn = h('button.lockbtn', { type: 'button', hidden: true, 'aria-label': t('Verrouiller le contenu 18+'), title: t('Verrouiller le contenu 18+'),
    onclick: () => { lock.lock(); toast(t('Contenu 18+ verrouillé')); } }, icon('lock', 20));
  const paint = () => { btn.hidden = !lock.isUnlocked(); };
  lock.events.addEventListener('change', paint);
  paint();
  return btn;
}
