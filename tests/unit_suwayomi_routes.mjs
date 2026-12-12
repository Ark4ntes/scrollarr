// COMPAT-002: the HTTP surface of Suwayomi that Scrollarr relies on, without a browser.
// Suwayomi-Server is reviewed at the tags v2.4.2366 / v2.4.2373 and at the development branch, where "the deprecated
// REST API" was removed (commit 97e0444d, not in any tag) but three image routes were kept. This test pins:
//   1. the only REST paths (/api/v1/...) the Suwayomi code of Scrollarr mentions;
//   2. that every URL the server hands out (fetchChapterPages, thumbnailUrl, iconUrl) and every URL the connector
//      builds is recognised by the service worker (isPage / isThumb), so pages and covers stay cached offline;
//   3. that the notifier and the check script only use /api/graphql.
// Run with: node tests/unit_suwayomi_routes.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.location = new URL('http://localhost/');
try { Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, language: 'fr-FR' }, configurable: true }); } catch { /* déjà défini */ }

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + e.stack.split('\n').slice(0, 3).join('\n  ')); }
}
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

// ───────────── Les deux expressions du service worker, telles qu'elles sont écrites dans app/sw.js ─────────────
const sw = read('app/sw.js');
const grab = (name) => {
  const line = sw.split('\n').find((l) => l.startsWith(`const ${name} = (path) => `));
  assert.ok(line, `${name} not found in app/sw.js`);
  const src = line.slice(line.indexOf('=> ') + 3).replace(/\.test\(path\);\s*$/, '');
  const re = new Function(`return ${src};`)();
  return (path) => re.test(path);
};
const isPage = grab('isPage');
const isThumb = grab('isThumb');

// Chemins que Suwayomi-Server fabrique lui-même (chemin relatif au serveur, le proxy de Scrollarr ajoute /suwayomi).
//   page : graphql/mutations/ChapterMutation.kt (fetchChapterPages), « /api/v1/manga/{mangaId}/chapter/{index}/page/{n}{?params} »
//   couverture : manga/impl/MangaList.kt (proxyThumbnailUrl), « /api/v1/manga/{mangaId}/thumbnail »
//   icône de source : manga/impl/extension/Extension.kt (proxyExtensionIconUrl), « /api/v1/extension/icon/{pkgName} »
const SERVER_PAGE = (m, c, n, q = '') => `/api/v1/manga/${m}/chapter/${c}/page/${n}${q}`;
const SERVER_THUMB = (m) => `/api/v1/manga/${m}/thumbnail`;
const pathOf = (u) => new URL(u, 'http://localhost').pathname;

await test('service worker: every page path built by Suwayomi is a page, with or without the proxy prefix and the query', () => {
  for (const prefix of ['', '/suwayomi', '/scrollarr/suwayomi'])
    for (const q of ['', '?format=png', '?updateProgress=false&format=webp'])
      for (const [m, c, n] of [[1, 0, 0], [12, 3, 41], [4096, 250, 199]]) {
        assert.ok(isPage(pathOf(prefix + SERVER_PAGE(m, c, n, q))), prefix + SERVER_PAGE(m, c, n, q));
        assert.ok(!isThumb(pathOf(prefix + SERVER_PAGE(m, c, n, q))));
      }
});
await test('service worker: every thumbnail path built by Suwayomi is a thumbnail, and never a page', () => {
  for (const prefix of ['', '/suwayomi', '/scrollarr/suwayomi']) {
    assert.ok(isThumb(pathOf(prefix + SERVER_THUMB(7))));
    assert.ok(!isPage(pathOf(prefix + SERVER_THUMB(7))));
  }
});
await test('service worker: the Komga shapes still match, and unrelated paths do not', () => {
  assert.ok(isPage('/komga/api/v1/books/abc/pages/3'));
  assert.ok(isThumb('/komga/api/v1/series/abc/thumbnail'));
  assert.ok(isThumb('/komga/api/v1/books/abc/thumbnail'));
  assert.ok(!isPage('/suwayomi/api/graphql'));
  assert.ok(!isThumb('/suwayomi/api/graphql'));
  assert.ok(!isPage('/suwayomi/api/v1/extension/icon/eu.kanade.tachiyomi.extension.fr.demo'));
  assert.ok(!isPage('/suwayomi/api/v1/chapter/5/download'), 'the CBZ route is not used and not cached as a page');
});

// ───────────── Les URL que le connecteur fabrique ou transmet ─────────────
const { createSuwayomi } = await import('../app/js/connectors/readers/suwayomi.js');
const { toResult, toSource } = await import('../app/js/connectors/collectors/suwayomi.js');
const BASE = '/suwayomi';

await test('reader: cover URLs are the thumbnail route of the manga, and the service worker caches them', () => {
  const r = createSuwayomi({ base: BASE });
  assert.equal(r.seriesThumb('12'), `${BASE}${SERVER_THUMB(12)}`);
  assert.equal(r.bookThumb('12.345'), `${BASE}${SERVER_THUMB(12)}`, 'a chapter has no cover of its own: the manga cover is used');
  assert.ok(isThumb(pathOf(r.seriesThumb('12'))) && isThumb(pathOf(r.bookThumb('12.345'))));
});

await test('reader: page URLs are exactly what fetchChapterPages returned, prefixed by the proxy path (offline copies keep the same key)', async () => {
  const served = [SERVER_PAGE(12, 3, 0), SERVER_PAGE(12, 3, 1, '?format=png')];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.operationName, 'Pages');
    return new Response(JSON.stringify({ data: { fetchChapterPages: { pages: served, chapter: {} } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const pages = await createSuwayomi({ base: BASE }).bookPages('12.345');
  assert.deepEqual(pages.map((p) => p.url), served.map((p) => BASE + p));
  assert.deepEqual(pages.map((p) => p.number), [1, 2]);
  for (const p of pages) assert.ok(isPage(pathOf(p.url)), p.url);
});

await test('collector: covers of search results use the thumbnail route; source icons use the icon route and are left to the network', () => {
  const source = { id: '1', label: 'S', language: 'fr' };
  const res = toResult(BASE, source, { id: 100, title: 'Lune', thumbnailUrl: SERVER_THUMB(100), inLibrary: false });
  assert.equal(res.cover, `${BASE}${SERVER_THUMB(100)}`);
  assert.ok(isThumb(pathOf(res.cover)));
  assert.equal(toResult(BASE, source, { id: 5, title: 'x', thumbnailUrl: null, inLibrary: false }).cover, null);
  const icon = toSource(BASE, { id: '1', name: 'S', lang: 'fr', iconUrl: '/api/v1/extension/icon/pkg.demo', isNsfw: false }).icon;
  assert.equal(icon, `${BASE}/api/v1/extension/icon/pkg.demo`);
  assert.ok(!isThumb(pathOf(icon)) && !isPage(pathOf(icon)));
});

// ───────────── Aucune autre route REST n'est utilisée ─────────────
// Les routes /api/v1/ restantes de Suwayomi (branche de développement, MangaAPI.kt et GlobalAPI.kt) sont : manga/{id}/thumbnail,
// manga/{id}/chapter/{n}/page/{n}, extension/icon/{pkg}, chapter/{id}/download, track/{id}/thumbnail et, pour la page de
// l'interface, settings/about et webview. Scrollarr n'a le droit d'en citer que les trois premières.
const ALLOWED = new Set([
  '/api/v1/manga/{}/thumbnail',
  '/api/v1/manga/{}/chapter/{}/page/{}',
  '/api/v1/extension/icon/{}',
]);
const norm = (s) => s.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '{}').replace(/\b\d+\b/g, '{}');
const SUWAYOMI_FILES = [
  'app/js/connectors/readers/suwayomi.js', 'app/js/connectors/collectors/suwayomi.js', 'app/js/connectors/suwayomi-client.js',
  'app/js/connectors/suwayomi-queries.js', 'app/js/views/reader.js', 'app/js/views/series.js', 'app/js/views/search.js', 'app/js/downloads.js',
  'dev/check-suwayomi.mjs', // le notifier n'est pas listé : il parle aussi à Komga (/api/v1/books), et il n'appelle Suwayomi que par GraphQL (test suivant)
];
await test('the Suwayomi code of Scrollarr mentions no REST path other than the three image routes', () => {
  const seen = new Set();
  for (const f of SUWAYOMI_FILES) {
    const code = read(f);
    for (const m of code.matchAll(/\/api\/v1\/[^`'"\s]*/g)) {
      // Komga a aussi des /api/v1/ : seuls les fichiers de Suwayomi sont examinés, et le connecteur Komga n'en fait pas partie.
      seen.add(norm(m[0]));
      assert.ok(ALLOWED.has(norm(m[0])), `${f}: ${m[0]}`);
    }
  }
  assert.ok(seen.has('/api/v1/manga/{}/thumbnail'), 'the cover route is used');
});
await test('the notifier and the check script talk to Suwayomi through /api/graphql only', () => {
  const notifier = read('notifier/server.js');
  assert.ok(/\$\{SUWAYOMI_URL\}\/api\/graphql/.test(notifier));
  assert.ok(!/SUWAYOMI_URL\}\/api\/v1/.test(notifier));
  assert.ok(/base \+ '\/api\/graphql'/.test(read('dev/check-suwayomi.mjs')));
});
await test('every request body to /api/graphql is JSON with a Content-Type of application/json (Suwayomi v2.4.2372 refuses other types with 400)', () => {
  assert.match(read('app/js/net.js'), /'Content-Type': 'application\/json'/);
  assert.match(read('notifier/server.js'), /'Content-Type': 'application\/json', Accept/);
  assert.match(read('dev/check-suwayomi.mjs'), /'Content-Type': 'application\/json'/);
});

console.log(failed ? `\n${failed} test(s) failed` : '\nAll Suwayomi route tests passed');
process.exit(failed ? 1 : 0);
