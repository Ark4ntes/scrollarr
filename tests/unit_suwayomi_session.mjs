// AUTH-001: what Scrollarr does with its Suwayomi session when the server refuses (or cannot answer) the Refresh mutation.
// Suwayomi answers an invalid / expired / foreign / orphan refresh token with HTTP 200 and errors[] (never a 401).
// No browser: fetch, localStorage and document.cookie are simulated. Run with: node tests/unit_suwayomi_session.mjs
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.location = new URL('http://localhost/');
const jar = new Map();
Object.defineProperty(globalThis, 'document', { value: { get cookie() { return [...jar].map(([k, v]) => `${k}=${v}`).join('; '); }, set cookie(c) {
  const [pair, ...attrs] = c.split(';'); const i = pair.indexOf('=');
  if (attrs.some((a) => a.trim() === 'Max-Age=0')) jar.delete(pair.slice(0, i)); else jar.set(pair.slice(0, i), pair.slice(i + 1));
} }, configurable: true });
try { Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, language: 'fr-FR' }, configurable: true }); } catch { /* déjà défini */ }

const { suwayomiClient, TOKEN_COOKIE, REFRESH_KEY } = await import('../app/js/connectors/suwayomi-client.js');
const { AuthError, OfflineError, events, retryNow } = await import('../app/js/net.js');

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + e.stack.split('\n').slice(0, 3).join('\n  ')); }
}

const json = (body, status = 200) => ({ status, ok: status < 400, headers: new Headers(), json: async () => body });
const unauthorizedBody = { errors: [{ message: 'Unauthorized' }], data: null };
let n = 0;
/** Un client neuf, connecté (jeton d'accès périmé + jeton de renouvellement), face à un faux serveur `server(op)`. */
function setup(server) {
  store.clear(); jar.clear(); retryNow();
  store.set(REFRESH_KEY, 'old-refresh'); jar.set(TOKEN_COOKIE, 'old-access');
  const ops = [];
  globalThis.fetch = async (url, init) => {
    const op = JSON.parse(init.body).operationName;
    ops.push(op);
    const r = await server(op, ops.filter((o) => o === op).length);
    if (r instanceof Error) throw r;
    return r;
  };
  const unauth = []; const on = (e) => unauth.push(e.detail); events.addEventListener('unauthorized', on);
  return { client: suwayomiClient('http://test/' + n++), ops, unauth, done: () => events.removeEventListener('unauthorized', on) };
}
// Le serveur refuse le jeton d'accès tant qu'il n'a pas été renouvelé, puis répond normalement.
const server = (refresh) => (op, count) => {
  if (op === 'Refresh') return refresh();
  return count === 1 ? json(unauthorizedBody) : json({ data: { categories: { totalCount: 3 } } });
};

for (const [name, refresh] of [
  ['erreur GraphQL « signature invalide »', () => json({ errors: [{ message: "The Token's Signature resulted invalid when verified using the Algorithm: HmacSHA256" }], data: null })],
  ['erreur GraphQL « jeton expiré »', () => json({ errors: [{ message: "The Token has expired on 2026-01-01T00:00:00Z." }], data: null })],
  ['erreur GraphQL « utilisateur inconnu »', () => json({ errors: [{ message: 'NoSuchElementException: Sequence is empty.' }], data: null })],
  ['erreur GraphQL « Unauthorized »', () => json(unauthorizedBody)],
  ['HTTP 401', () => json('x', 401)],
  ['HTTP 400', () => json('x', 400)],
]) {
  await test(`Refresh refusé (${name}) : jeton effacé, retour à l'écran de connexion`, async () => {
    const t = setup(server(refresh));
    await assert.rejects(t.client.gql('Probe'), AuthError);
    assert.equal(store.get(REFRESH_KEY), undefined);
    assert.equal(jar.has(TOKEN_COOKIE), false);
    assert.deepEqual(t.unauth, ['suwayomi']);
    t.done();
  });
}

await test('Panne réseau pendant le renouvellement : jeton de renouvellement conservé, pas de retour à la connexion', async () => {
  const t = setup(server(() => new TypeError('network')));
  await assert.rejects(t.client.gql('Probe'), OfflineError);
  assert.equal(store.get(REFRESH_KEY), 'old-refresh');
  assert.deepEqual(t.unauth, []);
  t.done();
});

for (const status of [502, 503, 504, 500, 429]) {
  await test(`HTTP ${status} pendant le renouvellement : jeton de renouvellement conservé`, async () => {
    const t = setup(server(() => json('x', status)));
    await assert.rejects(t.client.gql('Probe'), (e) => !(e instanceof AuthError));
    assert.equal(store.get(REFRESH_KEY), 'old-refresh');
    assert.deepEqual(t.unauth, []);
    t.done();
  });
}

await test('Renouvellement réussi : la requête est rejouée avec le nouveau jeton', async () => {
  const t = setup(server(() => json({ data: { refreshToken: { accessToken: 'a.b.c' } } })));
  const data = await t.client.gql('Probe');
  assert.equal(data.categories.totalCount, 3);
  assert.deepEqual(t.ops, ['Probe', 'Refresh', 'Probe']);
  assert.equal(store.get(REFRESH_KEY), 'old-refresh');
  assert.equal(jar.get(TOKEN_COOKIE), 'a.b.c');
  assert.deepEqual(t.unauth, []);
  t.client.clearAuth(); t.done();
});

await test('Minuteur de renouvellement : même règle (refus effacé, réseau conservé)', async () => {
  const realSet = globalThis.setTimeout; const fired = [];
  globalThis.setTimeout = (fn) => { fired.push(fn); return 0; };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const tok = 'h.' + Buffer.from(JSON.stringify({ exp })).toString('base64url') + '.s';
  try {
    let t = setup(server(() => json({ errors: [{ message: 'invalid token' }], data: null })));
    t.client.scheduleRefresh(tok);
    await fired.pop()(); await new Promise((r) => realSet(r, 10));
    assert.equal(store.get(REFRESH_KEY), undefined); t.done();
    t = setup(server(() => new TypeError('network')));
    t.client.scheduleRefresh(tok);
    await fired.pop()(); await new Promise((r) => realSet(r, 10));
    assert.equal(store.get(REFRESH_KEY), 'old-refresh'); t.done();
  } finally { globalThis.setTimeout = realSet; }
});

console.log(failed ? `\n${failed} test(s) FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);
