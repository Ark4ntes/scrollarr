// Unit tests for the adult-content rules (app/js/adult.js): classification precedence, genre matching, decision
// document merge, PIN hashing and checking, attempt delays, unlock expiry. No browser, no network; the clock is
// always injected. Run with: node tests/unit_adult.mjs
import assert from 'node:assert/strict';
import * as a from '../app/js/adult.js';

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + e.stack.split('\n').slice(0, 3).join('\n  ')); }
}

// ───────────── Classification ─────────────
await test('precedence: a manual decision beats the server, which beats the genres', () => {
  const g = ['Hentai'];
  assert.deepEqual(a.classify({ decision: 'safe', server: true, genres: g }), { adult: false, by: 'manual' });
  assert.deepEqual(a.classify({ decision: 'adult', server: false, genres: [] }), { adult: true, by: 'manual' });
  assert.deepEqual(a.classify({ decision: null, server: true, genres: [] }), { adult: true, by: 'server' });
  assert.deepEqual(a.classify({ decision: null, server: false, genres: g }), { adult: true, by: 'genre' });
  assert.deepEqual(a.classify({ server: true, genres: g }), { adult: true, by: 'server' }, 'server wins over genre when both say adult');
  assert.deepEqual(a.classify({}), { adult: false, by: 'none' });
});

await test('a server that says nothing (false) does not cancel a genre match', () => {
  assert.equal(a.classify({ server: false, genres: ['Smut'] }).adult, true);
});

await test('genre matching: exact names, case-insensitive, not substrings, not Ecchi or Mature by default', () => {
  assert.equal(a.genreMatches(['hentai']), true);
  assert.equal(a.genreMatches(['ADULT']), true);
  assert.equal(a.genreMatches([' Smut ']), true);
  assert.equal(a.genreMatches(['18+']), true);
  assert.equal(a.genreMatches(['Pornographic']), true);
  assert.equal(a.genreMatches(['Adulthood']), false);
  assert.equal(a.genreMatches(['Young Adult']), false);
  assert.equal(a.genreMatches(['Ecchi']), false);
  assert.equal(a.genreMatches(['Mature']), false);
  assert.equal(a.genreMatches([]), false);
  assert.equal(a.genreMatches(undefined), false);
  assert.equal(a.genreMatches(['Ecchi'], ['ecchi']), true, 'the list is editable');
  assert.deepEqual([...a.DEFAULT_GENRES], ['Adult', 'Hentai', 'Smut', 'Pornographic', '18+']);
});

await test('the genre list is cleaned: trimmed, de-duplicated without case, bounded', () => {
  assert.deepEqual(a.cleanGenres([' Hentai ', 'hentai', '', null, 'Smut']), ['Hentai', 'Smut']);
  assert.equal(a.cleanGenres(Array.from({ length: 100 }, (_, i) => 'g' + i)).length, a.MAX_GENRES);
  assert.deepEqual(a.cleanGenres('nope'), []);
});

// ───────────── Decisions ─────────────
const R = (s, i, t = '') => a.ref(s, i, t);
const X = R('suwayomi', '12', 'Série X'), Y = R('komga', '0AB', 'Série Y');
let clock = 1000;
const ctx = (device = 'dev1') => ({ device, now: ++clock });
const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.doc; };

await test('decide, read back, replace, clear', () => {
  let d = ok(a.decide(a.emptyDoc(), 'adult', X, ctx()));
  assert.equal(a.decisionFor(d, X), 'adult');
  assert.equal(a.decisionFor(d, Y), null);
  d = ok(a.decide(d, 'safe', X, ctx()));
  assert.equal(a.decisionFor(d, X), 'safe');
  assert.equal(a.entries(d).length, 1);
  d = ok(a.clear(d, X, ctx()));
  assert.equal(a.decisionFor(d, X), null);
  assert.equal(a.entries(d).length, 0);
  assert.equal(d.e.length, 1, 'a tombstone stays');
  assert.equal(d.e[0].t, '', 'a tombstone keeps no title');
});

await test('an identifier is only meaningful with its server', () => {
  const d = ok(a.decide(a.emptyDoc(), 'adult', R('suwayomi', '5'), ctx()));
  assert.equal(a.decisionFor(d, R('komga', '5')), null);
  assert.notEqual(a.refKey(R('s', 'x:y')), a.refKey(R('s:x', 'y')));
});

await test('invalid references and kinds are refused', () => {
  assert.equal(a.decide(a.emptyDoc(), 'adult', R('', '1'), ctx()).reason, 'invalid');
  assert.equal(a.decide(a.emptyDoc(), 'adult', R('komga', ''), ctx()).reason, 'invalid');
  assert.equal(a.decide(a.emptyDoc(), 'maybe', X, ctx()).reason, 'invalid');
});

await test('merge is commutative, idempotent and associative (below the bounds)', () => {
  const d1 = ok(a.decide(a.emptyDoc(), 'adult', X, ctx('dev1')));
  const d2 = ok(a.decide(ok(a.decide(a.emptyDoc(), 'safe', Y, ctx('dev2'))), 'adult', R('folders', 'f1'), ctx('dev2')));
  const d3 = ok(a.setGenres(a.emptyDoc(), ['Ecchi'], ctx('dev3')));
  const J = (x) => JSON.stringify(x);
  assert.equal(J(a.mergeDocs(d1, d2)), J(a.mergeDocs(d2, d1)));
  assert.equal(J(a.mergeDocs(d1, d1)), J(d1));
  assert.equal(J(a.mergeDocs(a.mergeDocs(d1, d2), d3)), J(a.mergeDocs(d1, a.mergeDocs(d2, d3))));
  assert.equal(J(a.mergeDocs(d1, d2)), J(a.mergeDocs(a.mergeDocs(d1, d2), d2)));
  assert.equal(a.entries(a.mergeDocs(d1, d2)).length, 3);
});

await test('same revision from two devices: the same winner everywhere, whatever the order', () => {
  const base = { v: 1, e: [] };
  const mine = { ...base, e: [{ k: 'adult', s: 'komga', i: '1', t: 'T', rev: 3, dev: 'aaa', at: 10 }] };
  const theirs = { ...base, e: [{ k: 'safe', s: 'komga', i: '1', t: 'T', rev: 3, dev: 'bbb', at: 5 }] };
  const ab = a.mergeDocs(mine, theirs), ba = a.mergeDocs(theirs, mine);
  assert.equal(JSON.stringify(ab), JSON.stringify(ba));
  assert.equal(a.decisionFor(ab, R('komga', '1')), 'safe', 'the higher device id wins the tie');
});

await test('a higher revision wins; a tombstone survives a merge with an older live entry', () => {
  let d = ok(a.decide(a.emptyDoc(), 'adult', X, ctx('dev1')));
  const old = d;
  d = ok(a.clear(d, X, ctx('dev1')));
  assert.equal(a.decisionFor(a.mergeDocs(d, old), X), null, 'merge in one order');
  assert.equal(a.decisionFor(a.mergeDocs(old, d), X), null, 'merge in the other');
  const again = ok(a.decide(d, 'adult', X, ctx('dev2')));
  assert.equal(a.decisionFor(a.mergeDocs(again, d), X), 'adult', 'deciding again after the tombstone wins');
});

await test('same revision: a tombstone beats a live entry', () => {
  const live = { v: 1, e: [{ k: 'adult', s: 'komga', i: '1', t: 'T', rev: 2, dev: 'a', at: 1 }] };
  const dead = { v: 1, e: [{ k: 'adult', s: 'komga', i: '1', t: '', rev: 2, dev: 'a', at: 1, del: 1 }] };
  assert.equal(a.decisionFor(a.mergeDocs(live, dead), R('komga', '1')), null);
  assert.equal(a.decisionFor(a.mergeDocs(dead, live), R('komga', '1')), null);
});

await test('the genre list travels with the document: highest stamp wins, default when absent', () => {
  assert.deepEqual(a.genresOf(a.emptyDoc()), [...a.DEFAULT_GENRES]);
  let d1 = ok(a.setGenres(a.emptyDoc(), ['Ecchi', 'Hentai'], ctx('dev1')));
  const d2 = ok(a.setGenres(d1, [], ctx('dev2')));
  assert.deepEqual(a.genresOf(d1), ['Ecchi', 'Hentai']);
  assert.deepEqual(a.genresOf(d2), [], 'an empty list is a choice');
  assert.deepEqual(a.genresOf(a.mergeDocs(d1, d2)), []);
  assert.deepEqual(a.genresOf(a.mergeDocs(d2, d1)), []);
  // decisions and genres do not disturb each other
  const d3 = ok(a.decide(d2, 'adult', X, ctx()));
  assert.deepEqual(a.genresOf(d3), []);
  assert.equal(a.decisionFor(d3, X), 'adult');
});

await test('bounds: live decisions are capped, a replacement still works when full, garbage is dropped', () => {
  let d = a.emptyDoc();
  for (let n = 0; n < a.MAX_LIVE; n++) d = ok(a.decide(d, 'adult', R('komga', 'id' + n), ctx()));
  assert.equal(a.entries(d).length, a.MAX_LIVE);
  assert.equal(a.decide(d, 'adult', R('komga', 'extra'), ctx()).reason, 'full');
  assert.equal(a.decide(d, 'safe', R('komga', 'id3'), ctx()).ok, true);
  const dirty = a.sanitize({ v: 1, e: [null, 3, { k: 'x', s: 'a', i: 'b' }, { k: 'adult', s: '', i: 'b' }, { k: 'adult', s: 'a', i: 'b', rev: -4, dev: 7 }], g: 'no' });
  assert.equal(dirty.e.length, 1);
  assert.equal(dirty.e[0].rev, 0);
  assert.equal(a.sanitize('garbage').e.length, 0);
  assert.equal(a.sanitize(null).g, undefined);
});

// ───────────── PIN ─────────────
const subtle = globalThis.crypto.subtle;
const fastRandom = (() => { let n = 0; return (len) => Uint8Array.from({ length: len }, (_, i) => (i * 7 + ++n) & 255); })();
const opts = { subtle, random: fastRandom, iterations: 1000 };

await test('PIN format: 4 to 8 digits, nothing else', () => {
  for (const ok of ['1234', '123456', '12345678', '0000']) assert.equal(a.validPin(ok), true, ok);
  for (const bad of ['', '123', '123456789', '12a4', '12 34', '１２３４', 1234, null, undefined, '-123', '12.3']) assert.equal(a.validPin(bad), false, String(bad));
});

await test('a PIN is stored as a salted PBKDF2 hash, never as itself; verification accepts only the right code', async () => {
  const rec = await a.makePin('4821', opts);
  assert.equal(rec.a, 'PBKDF2-SHA256');
  assert.equal(rec.it, 1000);
  assert.ok(!JSON.stringify(rec).includes('4821'));
  assert.deepEqual(Object.keys(rec).sort(), ['a', 'h', 'it', 's', 'v']);
  assert.equal(await a.checkPin('4821', rec, { subtle }), true);
  assert.equal(await a.checkPin('4822', rec, { subtle }), false);
  assert.equal(await a.checkPin('482', rec, { subtle }), false);
  assert.equal(await a.checkPin('', rec, { subtle }), false);
});

await test('two records for the same PIN differ (random salt); the default cost is high', async () => {
  const r1 = await a.makePin('4821', { subtle, iterations: 1000 });
  const r2 = await a.makePin('4821', { subtle, iterations: 1000 });
  assert.notEqual(r1.s, r2.s);
  assert.notEqual(r1.h, r2.h);
  assert.equal(a.PBKDF2_ITERATIONS >= 600000, true);
  assert.equal(atob(r1.s).length, 16);
  assert.equal(atob(r1.h).length, 32);
});

await test('the hash is the real PBKDF2-SHA256 of the PIN (checked against node:crypto)', async () => {
  const { pbkdf2Sync } = await import('node:crypto');
  const rec = await a.makePin('90210', opts);
  const want = pbkdf2Sync('90210', Buffer.from(rec.s, 'base64'), rec.it, 32, 'sha256').toString('base64');
  assert.equal(rec.h, want);
});

await test('unusable records never verify and never throw: wrong algorithm, bad sizes, absurd cost', async () => {
  const rec = await a.makePin('4821', opts);
  for (const bad of [null, undefined, 'x', {}, { ...rec, a: 'MD5' }, { ...rec, it: 0 }, { ...rec, it: 1e12 }, { ...rec, it: 1.5 }, { ...rec, s: 'AA==' }, { ...rec, h: '!!!' }, { ...rec, h: rec.h.slice(4) }]) {
    assert.equal(await a.checkPin('4821', bad, { subtle }), false);
    assert.equal(a.cleanPin(bad), null);
  }
  assert.deepEqual(a.cleanPin({ ...rec, extra: 'x' }), rec, 'unknown fields are dropped');
  await assert.rejects(a.makePin('12', opts), /invalid-pin/);
  await assert.rejects(a.makePin('1234', { subtle: null, iterations: 10 }), /webcrypto/);
});

// ───────────── Essais successifs ─────────────
await test('attempt delays grow with failures and are capped', () => {
  let s = a.noAttempts();
  const t0 = 1_000_000;
  const waits = [];
  for (let n = 1; n <= 10; n++) { s = a.recordFailure(s, t0, a.DELAYS); waits.push(a.waitMs(s, t0)); }
  assert.deepEqual(waits.slice(0, 3), [0, 0, 5000]);
  for (let n = 1; n < waits.length; n++) assert.ok(waits[n] >= waits[n - 1], 'never decreasing');
  assert.equal(waits[waits.length - 1], a.DELAYS[a.DELAYS.length - 1], 'capped');
  assert.ok(a.DELAYS[a.DELAYS.length - 1] >= 5 * 60000);
});

await test('the wait runs down with the injected clock, success resets, old failures are forgotten', () => {
  const t0 = 5_000_000;
  let s = a.noAttempts();
  for (let n = 0; n < 3; n++) s = a.recordFailure(s, t0);
  assert.equal(a.waitMs(s, t0), 5000);
  assert.equal(a.waitMs(s, t0 + 2000), 3000);
  assert.equal(a.waitMs(s, t0 + 5000), 0);
  assert.equal(a.waitMs(s, t0 + 99999), 0);
  assert.deepEqual(a.recordSuccess(), a.noAttempts());
  assert.equal(a.readAttempts(s, t0 + 1000).n, 3);
  assert.equal(a.readAttempts(s, t0 + a.FORGET_FAILURES_AFTER + 1).n, 0, 'a day later the count starts over');
  assert.deepEqual(a.readAttempts({ n: 'x', last: 'y', until: null }, t0), a.noAttempts());
  assert.deepEqual(a.readAttempts(null, t0), a.noAttempts());
});

// ───────────── Déverrouillage ─────────────
await test('unlock expiry: maximum duration, profile change, time in the background', () => {
  const lim = { idleMs: 5 * 60000, maxMs: 60 * 60000 };
  const t0 = 10_000_000;
  const s = a.unlockedAt(t0, 'main');
  assert.equal(a.expiry(s, t0 + 1000, 'main', lim), null);
  assert.equal(a.expiry(s, t0 + 59 * 60000, 'main', lim), null);
  assert.equal(a.expiry(s, t0 + 60 * 60000, 'main', lim), 'max');
  assert.equal(a.expiry(s, t0 + 1000, 'p1', lim), 'profile');
  assert.equal(a.expiry(null, t0, 'main', lim), null);
  assert.equal(a.expiry(s, t0 + 3 * 3600000, 'p1', lim), 'profile', 'the profile is checked first');
});

await test('background: a short absence keeps the unlock, a long one ends it, the delay is configurable', () => {
  const lim = { idleMs: 5 * 60000, maxMs: 60 * 60000 };
  const t0 = 20_000_000;
  const away = a.hidden(a.unlockedAt(t0, 'main'), t0 + 1000);
  assert.equal(away.hiddenAt, t0 + 1000);
  assert.equal(a.hidden(away, t0 + 9999).hiddenAt, t0 + 1000, 'hiding twice keeps the first time');
  assert.notEqual(a.shown(away, t0 + 1000 + 4 * 60000, 'main', lim), null);
  assert.equal(a.shown(away, t0 + 1000 + 4 * 60000, 'main', lim).hiddenAt, null);
  assert.equal(a.shown(away, t0 + 1000 + 5 * 60000, 'main', lim) === null, false, 'exactly the delay is still fine');
  assert.equal(a.shown(away, t0 + 1000 + 5 * 60000 + 1, 'main', lim), null);
  assert.equal(a.expiry(away, t0 + 1000 + 2 * 60000, 'main', { ...lim, idleMs: 60000 }), 'idle', 'one minute setting');
  assert.equal(a.expiry(away, t0 + 1000 + 20 * 60000, 'main', { ...lim, idleMs: 30 * 60000 }), null, 'thirty minute setting');
  // coming back never extends the maximum duration
  assert.equal(a.shown(away, t0 + 61 * 60000, 'main', { ...lim, idleMs: 3 * 3600000 }), null);
  assert.equal(a.shown(null, t0, 'main', lim), null);
});

await test('defaults: 5 minutes in the background, 1 hour in all', () => {
  assert.equal(a.LIMITS.idleMs, 300000);
  assert.equal(a.LIMITS.maxMs, 3600000);
  assert.ok(a.IDLE_CHOICES.includes(5) && a.MAX_CHOICES.includes(60));
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('ALL PASS');
