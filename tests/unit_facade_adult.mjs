// SAFE-001: what the facade (app/js/api.js) hides while the adult content is locked, with one test-only reader.
// No browser: the few globals the facade needs are stubbed. Run with: node tests/unit_facade_adult.mjs
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.location = new URL('http://localhost/');
try { Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true }); } catch { /* déjà défini */ }
globalThis.fetch = async (url) => {
  if (String(url).endsWith('servers.json')) return { ok: true, json: async () => ({ demo: true }) };
  throw new TypeError('network');
};

const { CAP } = await import('../app/js/connectors/contract.js');
const { READERS } = await import('../app/js/connectors/index.js');

// n1, n2: ordinary. a1: flagged by the server. a2: genre "Hentai". e1: genre "Ecchi" (not in the default list).
const SERIES = [
  { id: 'n1', metadata: { title: 'Ordinary one', genres: ['Drama'] } },
  { id: 'a1', metadata: { title: 'Adult by server', genres: ['Drama'] }, adultSignal: true },
  { id: 'a2', metadata: { title: 'Adult by genre', genres: ['hentai'] } },
  { id: 'e1', metadata: { title: 'Ecchi only', genres: ['Ecchi'] } },
  { id: 'n2', metadata: { title: 'Ordinary two', genres: [] } },
];
const BOOKS = SERIES.flatMap((s) => [1, 2, 3].map((n) => ({ id: `${s.id}c${n}`, seriesId: s.id, seriesTitle: s.metadata.title, created: `2026-01-0${n}` })));
const NEIGHBOUR = { n1c3: 'a1c1', a1c1: 'n1c3' }; // chapters whose "next" lands in another series: a trap
const byId = (id) => BOOKS.find((b) => b.id === id);
const reader = {
  id: 'demo', code: 'd', label: 'Demo', userLabel: 'User',
  capabilities: [CAP.SERIES_LIST, CAP.CHAPTER_READ],
  login: async () => {}, logout: async () => {}, libraries: async () => [], genres: async () => [...new Set(SERIES.flatMap((s) => s.metadata.genres))],
  session: async () => ({ name: 'tester' }),
  seriesList: async () => ({ content: SERIES, last: true }),
  seriesNew: async () => ({ content: SERIES }), seriesUpdated: async () => ({ content: SERIES }),
  series: async (id) => SERIES.find((s) => s.id === id) || Promise.reject(new Error('no series')),
  seriesBooks: async (id) => BOOKS.filter((b) => b.seriesId === id),
  booksLatest: async () => ({ content: BOOKS }), booksOnDeck: async () => ({ content: BOOKS }),
  booksInProgress: async () => ({ content: [] }), booksRecentlyRead: async () => ({ content: [] }),
  book: async (id) => byId(id) || Promise.reject(new Error('no book')),
  nextBook: async (id) => byId(NEIGHBOUR[id]) || null, previousBook: async (id) => byId(NEIGHBOUR[id]) || null,
  bookPages: () => [], seriesThumb: () => '', bookThumb: () => '',
};
READERS.push({ id: 'demo', path: 'demo', create: () => reader });

const api = await import('../app/js/api.js');
let unlocked = false;
await api.init();
api.setAdultGate(() => unlocked);
await api.connect();

let failed = 0;
async function test(name, run) {
  try { await run(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + e.message); }
}
const names = (r) => (r.content || r).map((s) => s.metadata?.title || s.seriesTitle);
const lock = (on) => { unlocked = !on; api.adultChanged(); };

await test('locked: lists hide server-flagged and genre-matched series, keep the near miss (Ecchi)', async () => {
  lock(true);
  assert.deepEqual(names(await api.seriesList({ size: 50 })), ['Ecchi only', 'Ordinary one', 'Ordinary two']);
  assert.deepEqual(names(await api.seriesNew(10)).sort(), ['Ecchi only', 'Ordinary one', 'Ordinary two']);
  assert.deepEqual(names(await api.seriesUpdated(10)).sort(), ['Ecchi only', 'Ordinary one', 'Ordinary two']);
});
await test('locked: pagination counts only what is shown (no empty page)', async () => {
  lock(true);
  const p0 = await api.seriesList({ page: 0, size: 2 });
  const p1 = await api.seriesList({ page: 1, size: 2 });
  assert.equal(p0.content.length, 2); assert.equal(p0.last, false);
  assert.equal(p1.content.length, 1); assert.equal(p1.last, true);
});
await test('locked: chapter lists of adult series are hidden, the others stay', async () => {
  lock(true);
  const seen = new Set((await api.booksLatest(100)).content.map((b) => b.seriesId));
  assert.deepEqual([...seen].sort(), ['d:e1', 'd:n1', 'd:n2']);
  assert.ok(!(await api.booksOnDeck(100)).content.some((b) => b.seriesId === 'd:a1' || b.seriesId === 'd:a2'));
});
await test('locked: genres of the adult list are not offered', async () => {
  lock(true);
  assert.ok(!(await api.genres()).map((g) => g.toLowerCase()).includes('hentai'));
  lock(false);
  assert.ok((await api.genres()).map((g) => g.toLowerCase()).includes('hentai'));
});
await test('locked: series(), seriesBooks() and book() of an adult series throw LockedError', async () => {
  lock(true);
  await assert.rejects(api.series('d:a1'), api.LockedError);
  await assert.rejects(api.series('d:a2'), api.LockedError);
  await assert.rejects(api.seriesBooks('d:a1'), api.LockedError);
  await assert.rejects(api.book('d:a1c1'), api.LockedError);
  assert.equal((await api.series('d:n1')).adult, false);
  assert.equal((await api.book('d:n1c1')).id, 'd:n1c1');
});
await test('locked: next/previous never lands on an adult chapter from an ordinary one', async () => {
  lock(true);
  assert.equal(await api.nextBook('d:n1c3'), null);
  assert.equal(await api.previousBook('d:n1c3'), null);
  lock(false);
  assert.equal((await api.nextBook('d:n1c3')).id, 'd:a1c1');
});
await test('unlocked: everything is back, with the adult flag and the reason', async () => {
  lock(false);
  const all = (await api.seriesList({ size: 50 })).content;
  assert.equal(all.length, 5);
  const by = Object.fromEntries(all.map((s) => [s.metadata.title, s]));
  assert.equal(by['Adult by server'].adult, true); assert.equal(by['Adult by server'].adultBy, 'server');
  assert.equal(by['Adult by genre'].adult, true); assert.equal(by['Adult by genre'].adultBy, 'genre');
  assert.equal(by['Ecchi only'].adult, false);
  assert.equal((await api.series('d:a1')).adult, true);
});
await test('library filter: adult:false hides adult series even when unlocked', async () => {
  lock(false);
  assert.deepEqual(names(await api.seriesList({ size: 50, adult: false })), ['Ecchi only', 'Ordinary one', 'Ordinary two']);
});
await test('hiddenSeries: true only for adult series and only while locked', async () => {
  lock(true);
  await api.seriesList({ size: 50 });
  assert.equal(api.hiddenSeries('d:a1'), true);
  assert.equal(api.hiddenSeries('d:n1'), false);
  lock(false);
  assert.equal(api.hiddenSeries('d:a1'), false);
});
await test('isAdultSeries ignores the lock (used to decide what the notifier may know)', async () => {
  lock(true);
  assert.equal(await api.isAdultSeries('d:a1'), true);
  assert.equal(await api.isAdultSeries('d:a2'), true);
  assert.equal(await api.isAdultSeries('d:n1'), false);
  assert.equal(await api.isAdultSeries('d:e1'), false);
  assert.equal(await api.isAdultSeries('d:zzz'), null);
});
await test('manual decisions win over the server signal and the genre, both ways', async () => {
  lock(false);
  assert.equal((await api.setAdultDecision('d:n1', 'Ordinary one', true)).ok, true);
  assert.equal((await api.setAdultDecision('d:a1', 'Adult by server', false)).ok, true);
  lock(true);
  assert.deepEqual(names(await api.seriesList({ size: 50 })), ['Adult by server', 'Ecchi only', 'Ordinary two']);
  assert.equal(await api.isAdultSeries('d:n1'), true);
  assert.equal(await api.isAdultSeries('d:a1'), false);
});
await test('an undo restores the automatic classification', async () => {
  lock(false);
  const r = await api.setAdultDecision('d:n2', 'Ordinary two', true);
  assert.equal(await api.isAdultSeries('d:n2'), true);
  r.undo();
  assert.equal(await api.isAdultSeries('d:n2'), false);
});
await test('a series missing from the inventory is hidden while locked (fail closed)', async () => {
  lock(true);
  const extra = { id: 'z9', seriesId: 'z9', seriesTitle: 'Unknown', created: '2026-02-01' };
  BOOKS.push(extra);
  try {
    api.adultChanged();
    assert.ok(!(await api.booksLatest(100)).content.some((b) => b.seriesId === 'd:z9'));
  } finally { BOOKS.pop(); }
});

if (failed) { console.log(`\n${failed} test(s) failed`); process.exit(1); }
console.log('\nAll adult facade unit tests passed');
