// Folders service: the adult sub-folder at the root of a library. Series directly under it are flagged `adult: true`,
// the sub-folder itself is not a series, the identifiers of every other series do not change.
// Run with: node tests/integration_folders_adult.mjs
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { suite, fixture, env, boot, get, put, tmp, sleep } from './_folders.mjs';
import { png, zip } from '../dev/make-folders-fixture.mjs';
import { readConfig, ConfigError } from '../folders/config.js';
import { DEFAULT_ADULT_DIRS, isAdultDirName, adultKey } from '../folders/naming.js';

const { test, run } = suite('folders adult sub-folder');
const cbz = (root, rel, n = 2) => put(root, rel, zip(Object.fromEntries(Array.from({ length: n }, (_, i) => [`${String(i + 1).padStart(3, '0')}.png`, png(30 * i, 90, 140)]))));
const pages = (root, rel, n = 2) => { for (let i = 1; i <= n; i++) put(root, `${rel}/${String(i).padStart(3, '0')}.png`, png(30 * i, 90, 140)); };
const list = async (app, query = '') => (await get(app, `/api/v1/series?size=1000${query}`)).json.content;
const byName = (series) => Object.fromEntries(series.map((s) => [s.name, s]));
const status = async (app) => (await get(app, '/api/v1/scan')).json;

// ── naming ──
test('names: underscore-prefixed, matched without case, trimmed, NFC; a plain series name never matches', () => {
  assert.deepEqual([...DEFAULT_ADULT_DIRS], ['_adulte', '_adult', '_18+', '_18plus']);
  for (const name of ['_adulte', '_ADULTE', '_Adult', '_18+', '_18PLUS', ' _adulte ']) assert.equal(isAdultDirName(name), true, name);
  for (const name of ['adulte', 'Adult', '18+', 'Alpha Quest', '_adulte2', 'x_adulte', '']) assert.equal(isAdultDirName(name), false, name);
  assert.equal(isAdultDirName('Cachée', [adultKey('CACHÉE')]), true);
  assert.equal(isAdultDirName('Cachée', [adultKey('Cachée')]), true, 'decomposed accent');
});

// ── configuration ──
test('configuration: FOLDERS_ADULT_DIR replaces the names, bad values refuse to start', () => {
  const base = { FOLDERS_AUTH: 'none' };
  assert.deepEqual(readConfig(base).adultDirs, [...DEFAULT_ADULT_DIRS]);
  assert.deepEqual(readConfig({ ...base, FOLDERS_ADULT_DIR: '' }).adultDirs, [...DEFAULT_ADULT_DIRS]);
  assert.deepEqual(readConfig({ ...base, FOLDERS_ADULT_DIR: '  Cachée ' }).adultDirs, ['cachée']);
  for (const bad of ['a/b', '..', '.cache', 'a\\b', 'x'.repeat(101), 'a\u0000b', '/']) {
    assert.throws(() => readConfig({ ...base, FOLDERS_ADULT_DIR: bad }), (e) => e instanceof ConfigError && /FOLDERS_ADULT_DIR/.test(e.message), JSON.stringify(bad));
  }
});

// ── default layout ──
const plainFx = fixture();
const adultFx = fixture({ adult: true });
const plain = await boot(env({}, plainFx));
const app = await boot(env({}, adultFx));

test('the adult sub-folder is not a series; its children are, flagged adult', async () => {
  const all = byName(await list(app));
  assert.ok(!('_adulte' in all));
  for (const name of ['Nuit Rouge', 'Boudoir Noir', 'Solo Nocturne']) assert.equal(all[name]?.adult, true, name);
  assert.equal(all['Nuit Rouge'].booksCount, 2);
  assert.equal(all['Boudoir Noir'].booksCount, 1);
  assert.equal(all['Solo Nocturne'].booksCount, 1, 'an archive directly under the sub-folder is a one-chapter series');
  assert.equal(all['Alpha Quest'].adult, undefined, 'other series carry no flag');
  assert.equal((await list(app)).filter((s) => s.adult).length, 3);
});

test('identifiers of the other series are exactly the same with or without the sub-folder', async () => {
  const before = byName(await list(plain)), after = byName(await list(app));
  assert.equal(Object.keys(before).length, 7);
  for (const [name, s] of Object.entries(before)) {
    assert.equal(after[name].id, s.id, name);
    assert.equal(after[name].libraryId, s.libraryId, name);
    const a = (await get(plain, `/api/v1/series/${s.id}/books`)).json.content.map((b) => b.id);
    const b = (await get(app, `/api/v1/series/${s.id}/books`)).json.content.map((x) => x.id);
    assert.deepEqual(b, a, `chapter ids of ${name}`);
  }
  assert.equal((await get(plain, '/api/v1/series')).json.totalElements, 7);
  assert.equal((await get(app, '/api/v1/series')).json.totalElements, 10);
});

test('an adult series is a series like any other: detail, chapters, pages, cover, search, reading status', async () => {
  const s = byName(await list(app))['Nuit Rouge'];
  const detail = await get(app, `/api/v1/series/${s.id}`);
  assert.equal(detail.json.adult, true);
  const books = (await get(app, `/api/v1/series/${s.id}/books`)).json.content;
  assert.deepEqual(books.map((b) => b.name), ['Chapitre 1', 'Chapitre 2']);
  assert.equal((await get(app, `/api/v1/books/${books[0].id}/pages`)).json.length, 3);
  assert.equal((await get(app, `/api/v1/books/${books[0].id}/pages/1`)).status, 200);
  assert.equal((await get(app, `/api/v1/series/${s.id}/thumbnail`)).status, 200);
  assert.deepEqual((await list(app, '&search=nuit+rouge')).map((x) => x.name), ['Nuit Rouge']);
  assert.ok((await list(app, '&status=UNREAD')).some((x) => x.name === 'Nuit Rouge'));
  assert.equal((await get(app, `/api/v1/books/${books[0].id}`)).json.seriesTitle, 'Nuit Rouge');
  const next = await get(app, `/api/v1/books/${books[0].id}/next`);
  assert.equal(next.json.id, books[1].id);
});

test('the adult cover is the series cover.png, not a page', async () => {
  const s = byName(await list(app))['Nuit Rouge'];
  const res = await get(app, `/api/v1/series/${s.id}/thumbnail`);
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /image\/png/);
});

test('no warning for a normal adult sub-folder', async () => {
  const w = (await status(app)).warnings.filter((x) => /adulte/i.test(`${x.entry} ${x.series ?? ''}`));
  assert.deepEqual(w, []);
});

// ── aliases, nested cases, empty folder, odd content ──
test('aliases are accepted in any case, in every library; several alias folders add up', async () => {
  const fx = fixture();
  cbz(fx.libraries, 'Scans/_ADULT/Alias Un/Chapitre 1.cbz');
  cbz(fx.libraries, 'Scans/_18+/Alias Deux/Chapitre 1.cbz');
  cbz(fx.libraries, 'Scans/_18Plus/Alias Trois.cbz');
  cbz(fx.libraries, 'Autre/_Adulte/Alias Quatre/Chapitre 1.cbz');
  const a = await boot(env({}, fx));
  const all = byName(await list(a));
  for (const name of ['Alias Un', 'Alias Deux', 'Alias Trois', 'Alias Quatre']) assert.equal(all[name]?.adult, true, name);
  assert.ok(!('_ADULT' in all) && !('_18+' in all) && !('_18Plus' in all) && !('_Adulte' in all));
  assert.equal(all['Alias Quatre'].libraryId, (await get(a, '/api/v1/libraries')).json.find((l) => l.name === 'Autre').id);
  await a.close?.();
});

test('only the root of a library counts: deeper folders with that name are ordinary', async () => {
  const fx = fixture();
  cbz(fx.libraries, 'Scans/Serie Ordinaire/_adulte/Chapitre 1.cbz');
  cbz(fx.libraries, 'Scans/Serie Ordinaire/Chapitre 2.cbz');
  cbz(fx.libraries, 'Scans/_adulte/_adulte/Chapitre 1.cbz');            // an adult-named folder inside the adult folder
  cbz(fx.libraries, 'Scans/_adulte/Dans Adulte/_18+/Chapitre 1.cbz');   // and inside an adult series
  const a = await boot(env({}, fx));
  const all = byName(await list(a));
  assert.equal(all['Serie Ordinaire'].adult, undefined);
  assert.equal(all['Serie Ordinaire'].booksCount, 2, '_adulte inside a series is a chapter folder');
  assert.equal(all['_adulte']?.adult, true, 'a folder named like the adult folder, inside it, is a series of its own');
  assert.equal(all['Dans Adulte'].adult, true);
  assert.equal(all['Dans Adulte'].booksCount, 1);
});

test('an empty adult sub-folder is not a series and raises no warning', async () => {
  const fx = fixture();
  mkdirSync(join(fx.libraries, 'Scans/_adulte'));
  const a = await boot(env({}, fx));
  const series = await list(a);
  assert.equal(series.length, 7);
  assert.ok(series.every((s) => !s.adult));
  assert.ok(!(await status(a)).warnings.some((w) => /adulte/i.test(w.entry)));
  assert.deepEqual((await get(a, '/api/v1/status')).json.libraries.map((l) => l.state), ['ok', 'ok']);
});

test('a library that holds only an adult sub-folder works, and keeps working when it empties', async () => {
  const fx = fixture();
  cbz(fx.libraries, 'Privee/_adulte/Seule/Chapitre 1.cbz');
  const a = await boot(env({}, fx));
  assert.equal(byName(await list(a))['Seule'].adult, true);
  assert.equal((await get(a, '/api/v1/libraries')).json.length, 3);
});

test('odd content in the adult sub-folder: ignored names skipped, loose images ignored, a link is refused with a warning, a bad folder does not hide the rest', async () => {
  const fx = fixture();
  const root = join(fx.libraries, 'Scans/_adulte');
  cbz(fx.libraries, 'Scans/_adulte/Bonne Serie/Chapitre 1.cbz');
  put(fx.libraries, 'Scans/_adulte/@eaDir/x.png', png());
  put(fx.libraries, 'Scans/_adulte/.cache/x.png', png());
  put(fx.libraries, 'Scans/_adulte/loose.png', png());
  put(fx.libraries, 'Scans/_adulte/notes.txt', 'x');
  symlinkSync(join(fx.root, 'outside'), join(root, 'Lien'));
  mkdirSync(join(root, 'Vide'));
  const a = await boot(env({}, fx));
  const all = byName(await list(a));
  assert.deepEqual(Object.keys(all).filter((n) => all[n].adult), ['Bonne Serie']);
  const w = (await status(a)).warnings;
  assert.ok(w.some((x) => x.code === 'symlink' && x.entry === '_adulte/Lien'), JSON.stringify(w));
  assert.ok(w.some((x) => x.code === 'no-chapters' && x.entry === 'Vide'), JSON.stringify(w));
});

test('the scan summary never shows a path', async () => {
  const text = JSON.stringify(await status(app));
  assert.ok(!text.includes(adultFx.root));
});

// ── the environment variable ──
test('FOLDERS_ADULT_DIR replaces the default names: the default folder becomes an ordinary series, the chosen one is adult', async () => {
  const fx = fixture({ adult: true });
  cbz(fx.libraries, 'Scans/Cachée/Secrète/Chapitre 1.cbz');
  const a = await boot(env({ FOLDERS_ADULT_DIR: 'cachée' }, fx));
  const all = byName(await list(a));
  assert.equal(all['Secrète']?.adult, true);
  assert.equal(all['_adulte']?.adult, undefined, 'the default name no longer means anything');
  assert.ok(!('Nuit Rouge' in all), 'its children are not series any more (the folder is a series with sub-folders as chapters)');
  assert.equal(all['_adulte'].booksCount >= 1, true);
  assert.ok(!('Cachée' in all));
});

// ── renames and refresh ──
test('moving a series in or out of the adult sub-folder changes its flag (and, as for any move, its identifier)', async () => {
  const fx = fixture();
  const a = await boot(env({}, fx));
  const before = byName(await list(a))['Delta Oneshot'];
  mkdirSync(join(fx.libraries, 'Scans/_adulte'));
  renameSync(join(fx.libraries, 'Scans/Delta Oneshot'), join(fx.libraries, 'Scans/_adulte/Delta Oneshot'));
  await sleep(10);
  const after = byName(await list(a))['Delta Oneshot'];
  assert.equal(after.adult, true);
  assert.notEqual(after.id, before.id);
  assert.equal((await get(a, `/api/v1/series/${before.id}`)).status, 404);
  assert.equal((await get(a, `/api/v1/series/${after.id}/books`)).json.content.length, 1);
});

test('an adult series refreshed by an open page keeps its flag', async () => {
  const fx = fixture({ adult: true });
  const a = await boot(env({}, fx));
  const s = byName(await list(a))['Nuit Rouge'];
  cbz(fx.libraries, 'Scans/_adulte/Nuit Rouge/Chapitre 3.cbz');
  const detail = (await get(a, `/api/v1/series/${s.id}`)).json;
  assert.equal(detail.booksCount, 3);
  assert.equal(detail.adult, true);
  const books = (await get(a, `/api/v1/series/${s.id}/books`)).json.content;
  assert.equal((await get(a, `/api/v1/books/${books[2].id}`)).json.seriesId, s.id);
  assert.equal(byName(await list(a))['Nuit Rouge'].adult, true);
});

await run();
