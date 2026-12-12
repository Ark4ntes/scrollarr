"""SAFE-001: adult (18+) content behind a per-profile PIN, end to end, against the demo servers (ADULT=1) and the REAL
folders service and notifier.

The demo servers add, only with ADULT=1 (every other suite keeps the usual libraries):
  Suwayomi  "Nuit Sans Etoiles" (source 1005, flagged NSFW by the server)   -> adult by the server signal
            "Lune Ephemere"     (genre Hentai)                              -> adult by the default genre list
            "Rivage Pale"       (genre Ecchi)                               -> NOT adult (not in the default list)
  Komga     "Le Pacte Ecarlate" (ageRating 18)                              -> adult by the server signal
            "Ombres Murs"       (ageRating 16)                              -> NOT adult (the threshold is 18)

  1. Suwayomi + Komga: hidden everywhere while locked, set a PIN, wrong PIN and delay, unlock, lock, reload locks,
     the library filter, direct URLs, manual mark/unmark, source search, another profile without a PIN,
     another device, unlock expiry, reset of a forgotten PIN by an administrator;
  2. the list of followed series sent to the real notifier never contains an adult series;
  3. the real folders service: the adult sub-folder is hidden, then shown after the PIN.
Ports 8601-8609.
"""
import base64, json, os, sys, time, urllib.request
from _common import server, notifier_service, folders_fixture, folders_service, check, shot, run, GQL

W = {'width': 390, 'height': 844}
PIN = '2468'
ADULT_TITLES = ['Nuit Sans Étoiles', 'Lune Éphémère', 'Le Pacte Écarlate']
SAFE_TITLES = ['Rivage Pâle', 'Ombres Mûres']   # near misses: must stay visible while locked
SLOW = {'ADULT': '1', 'SOURCE_SLOW_MS': '200'}
B1 = 'http://localhost:8601'


# ───────────── helpers ─────────────
def device(b, base, errs, login=True, state=None, init=None):
    """A new device (browser context) on `base`, signed in to Komga when it is configured."""
    ctx = b.new_context(viewport=W, is_mobile=True, has_touch=True, locale='fr-FR', storage_state=state)
    if init:
        ctx.add_init_script(init)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append('console: ' + m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    return ctx, pg


def komga_login(pg, base, route='#/library'):
    pg.goto(f'{base}/{route}')
    pg.wait_for_selector('.login-form, .card, .hero, .who', timeout=15000)
    if pg.locator('input[name=username]').count():
        pg.fill('input[name=username]', 'demo@scrollarr.local'); pg.fill('input[name=password]', 'demo'); pg.click('button[type=submit]')
        pg.wait_for_selector('.card, .hero, .who', timeout=15000)
    if pg.locator('.who').count():   # several profiles and none chosen on this device: the main one
        pg.click('.profile-main >> text=Principal'); pg.wait_for_selector('.hero', timeout=10000)


def titles(pg, route, settle=1500, selector='.card-title'):
    if pg.evaluate('location.hash') == f'#/{route}':
        pg.evaluate("window.dispatchEvent(new Event('app:refresh'))")
    pg.evaluate(f"location.hash = '#/{route}'")
    pg.wait_for_timeout(settle)
    return pg.eval_on_selector_all(selector, 'e => e.map(x => x.textContent.trim())')


def body(pg):
    return pg.inner_text('body')


def goto(pg, route, wait=800):
    pg.evaluate(f"location.hash = '#/{route}'")
    pg.wait_for_timeout(wait)


def panel(pg):
    goto(pg, 'more')
    pg.wait_for_selector('[data-adult-panel]')
    return '[data-adult-panel]'


def type_pins(pg, *values):
    for i, v in enumerate(values):
        pg.locator('.sheet input[data-pin]').nth(i).fill(v)
    pg.click('.sheet button[type=submit]')


def set_pin(pg, pin=PIN):
    p = panel(pg)
    pg.click(f'{p} button:has-text("Définir un code PIN")')
    pg.wait_for_selector('.sheet input[data-pin]')
    type_pins(pg, pin, pin)
    pg.wait_for_selector('.toast:has-text("Code PIN défini")')
    pg.wait_for_selector('.sheet', state='detached')


def unlock(pg, pin=PIN):
    p = panel(pg)
    if pg.locator(f'{p} button:has-text("Verrouiller maintenant")').count():
        return
    pg.click(f'{p} button:has-text("Déverrouiller")')
    pg.wait_for_selector('.sheet input[data-pin]')
    type_pins(pg, pin)
    pg.wait_for_selector('.toast:has-text("Contenu 18+ déverrouillé")')
    pg.wait_for_selector('.sheet', state='detached')


def lock_now(pg):
    pg.click('.lockbtn')
    pg.wait_for_selector('.lockbtn', state='hidden')
    pg.wait_for_timeout(500)


def is_unlocked(pg):
    return pg.locator('.lockbtn:visible').count() == 1


def dev(pg, **o):
    pg.evaluate("(o) => localStorage.setItem('scrollarr.dev.adult', JSON.stringify(o))", o)


def seen_ops(port):
    return json.load(urllib.request.urlopen(f'http://localhost:{port}/suwayomi/__mock/requests'))


def find_id(pg, title):
    return pg.evaluate("""async (t) => { const a = await import('/js/api.js'); const r = await a.seriesList({ size: 200 });
      const s = r.content.find((x) => (x.metadata?.title || x.name) === t); return s ? s.id : null; }""", title)


def kv(pg, key):
    nodes = pg.evaluate(GQL, ['Metas', {'prefix': key}])['data']['metas']['nodes']
    return next((n['value'] for n in nodes if n['key'] == key), None)


def genres(pg):
    return pg.evaluate("async () => (await import('/js/api.js')).genres()")


def has_none(listing, names):
    return not [t for t in listing if t in names]


# ───────────── 1. Suwayomi + Komga ─────────────
def main(b):
    server(8601, SERVERS='suwayomi,komga', **SLOW)
    errs = []
    ctx, pg = device(b, B1, errs)
    komga_login(pg, B1)

    # 1a. locked by default: nothing adult anywhere, the near misses stay
    lib = titles(pg, 'library')
    check('locked: the library has none of the adult series', has_none(lib, ADULT_TITLES), lib)
    check('locked: Ecchi and ageRating 16 are not adult', all(t in lib for t in SAFE_TITLES), lib)
    home = titles(pg, 'home')
    check('locked: no adult series on the home rows', has_none(home, ADULT_TITLES), home)
    check('locked: no 18+ filter and no lock button while the profile has no PIN', pg.locator('.adult-filter').count() == 0 and pg.locator('.lockbtn:visible').count() == 0)
    goto(pg, 'search'); pg.fill('input[type=search]', 'Pacte'); pg.press('input[type=search]', 'Enter'); pg.wait_for_timeout(1500)
    check('locked: searching an adult title finds nothing', 'Aucun résultat' in body(pg) and 'Pacte Écarlate' not in body(pg).replace('Aucun résultat pour « Pacte »', ''), body(pg)[:200])
    check('locked: the adult genre is not offered', 'Hentai' not in genres(pg) and 'Drame' in genres(pg), genres(pg))
    goto(pg, 'my/downloads'); check('locked: downloads list shows no adult series', has_none(pg.eval_on_selector_all('.line-title, .card-title', 'e => e.map(x => x.textContent)'), ADULT_TITLES))

    # direct URL to an adult series: neutral screen, nothing else
    pg.evaluate("location.hash = '#/series/s:8'"); pg.wait_for_selector('.empty', timeout=8000)
    txt = body(pg)
    check('locked: a direct URL shows the neutral locked screen without title', 'Contenu verrouillé' in txt and 'Nuit Sans' not in txt, txt[:200])
    check('locked, no PIN: the screen offers no unlock button', pg.locator('.empty button:has-text("Déverrouiller")').count() == 0 and 'pas disponible pour ce profil' in txt)
    shot(pg, 'adult-locked-nopin.png')
    pg.evaluate("location.hash = '#/series/k:S015'"); pg.wait_for_selector('.empty', timeout=8000)
    check('locked: same for a Komga adult series', 'Contenu verrouillé' in body(pg) and 'Pacte' not in body(pg))

    # 1b. set a PIN
    set_pin(pg)
    p = panel(pg)
    txt = pg.inner_text(p)
    check('settings: the panel states it is a privacy curtain, not access control', 'rideau de confidentialité' in txt and 'pas un contrôle d’accès' in txt, txt[:300])
    check('settings: after setting a PIN, the content is locked and can be unlocked', 'verrouillé' in txt and pg.locator(f'{p} button:has-text("Déverrouiller")').count() == 1)
    shot(pg, 'adult-settings-pin.png')
    stored = json.loads(kv(pg, 'scrollarr.profiles'))
    with_pin = [x for x in stored if x.get('pin')]
    rec = with_pin[0]['pin'] if with_pin else {}
    check('storage: only a salted PBKDF2 hash is stored, never the PIN', len(with_pin) == 1 and rec.get('a') == 'PBKDF2-SHA256' and PIN not in json.dumps(stored) and rec.get('it', 0) >= 100000 and len(rec.get('s', '')) > 10 and len(rec.get('h', '')) > 20, rec)
    check('library: the 18+ filter appears now that the profile has a PIN', titles(pg, 'library') is not None and pg.locator('.adult-filter .chip').count() == 1)

    # 1c. wrong PIN refused with an increasing delay; short delays for the test only (documented dev key)
    dev(pg, delays=[0, 0, 3000, 6000])
    pg.reload(); pg.wait_for_selector('.tabbar, #tabbar')
    p = panel(pg)
    pg.click(f'{p} button:has-text("Déverrouiller")'); pg.wait_for_selector('.sheet input[data-pin]')
    type_pins(pg, '1111'); pg.wait_for_selector('.sheet .pin-msg:has-text("Code incorrect")')
    check('wrong PIN: refused, still locked', not is_unlocked(pg) and 'Code incorrect' in pg.inner_text('.sheet .pin-msg'))
    type_pins(pg, '2222'); pg.wait_for_timeout(300)
    type_pins(pg, '3333'); pg.wait_for_selector('.sheet .pin-msg:has-text("Réessayez dans")')
    check('wrong PIN: the third failure imposes a delay and disables the button', pg.is_disabled('.sheet button[type=submit]') and 'Réessayez dans' in pg.inner_text('.sheet .pin-msg'), pg.inner_text('.sheet .pin-msg'))
    pg.wait_for_function("!document.querySelector('.sheet button[type=submit]').disabled", timeout=8000)
    type_pins(pg, PIN); pg.wait_for_selector('.toast:has-text("Contenu 18+ déverrouillé")'); pg.wait_for_selector('.sheet', state='detached')
    check('unlock: the correct PIN unlocks', is_unlocked(pg))

    # 1d. unlocked: everything is there
    lib = titles(pg, 'library')
    check('unlocked: the library shows the adult series', all(t in lib for t in ADULT_TITLES) and all(t in lib for t in SAFE_TITLES), lib)
    check('unlocked: the adult genre is offered', 'Hentai' in genres(pg), genres(pg))
    goto(pg, 'series/s:8'); pg.wait_for_selector('.shero h1')
    check('unlocked: the adult series page opens, with its 18+ fact', 'Nuit Sans Étoiles' in pg.inner_text('.shero h1') and '18+' in pg.inner_text('.facts'))
    shot(pg, 'adult-series-unlocked.png')
    chapter = pg.evaluate("async () => (r => (r.content || r)[0].id)(await (await import('/js/api.js')).seriesBooks('s:8'))")
    other = pg.evaluate("async () => (r => (r.content || r)[0].id)(await (await import('/js/api.js')).seriesBooks('s:2'))")

    # 1e. lock again: the series page returns to the neutral screen at once, and the PIN is asked again
    lock_now(pg)
    check('lock button: locks, the open adult series becomes the locked screen', 'Contenu verrouillé' in body(pg) and 'Nuit Sans' not in body(pg), body(pg)[:200])
    shot(pg, 'adult-locked-series.png')
    pg.evaluate(f"location.hash = '#/read/{chapter}'"); pg.wait_for_selector('.empty', timeout=8000)
    check('locked: a direct chapter URL shows the locked screen, no page', 'Contenu verrouillé' in body(pg) and pg.locator('.pg').count() == 0)
    pg.evaluate(f"location.hash = '#/read/{other}'"); pg.wait_for_selector('.pg', timeout=10000)
    check('locked: an ordinary chapter still opens', pg.locator('.empty').count() == 0)
    goto(pg, 'series/s:8'); pg.wait_for_selector('.empty')
    pg.click('.empty button:has-text("Déverrouiller")'); pg.wait_for_selector('.sheet input[data-pin]')
    type_pins(pg, PIN); pg.wait_for_selector('.shero h1', timeout=8000)
    check('locked screen: the unlock button asks for the PIN and reopens the series', 'Nuit Sans Étoiles' in pg.inner_text('.shero h1'))
    pg.reload(); pg.wait_for_selector('.tabbar, #tabbar'); pg.wait_for_timeout(1200)
    check('reload: the content is locked again (the unlocked state lives in memory only)', not is_unlocked(pg) and 'Contenu verrouillé' in body(pg))

    # 1f. the library filter
    pg.evaluate("location.hash = '#/library'"); pg.wait_for_selector('.adult-filter .chip'); pg.wait_for_timeout(800)
    check('filter: locked, the library hides adult series', has_none(pg.eval_on_selector_all('.card-title', 'e => e.map(x => x.textContent.trim())'), ADULT_TITLES))
    pg.click('.adult-filter .chip'); pg.wait_for_selector('.sheet input[data-pin]'); type_pins(pg, PIN)
    pg.wait_for_selector('.sheet', state='detached'); pg.wait_for_timeout(1200)
    lib = pg.eval_on_selector_all('.card-title', 'e => e.map(x => x.textContent.trim())')
    check('filter: the chip asks for the PIN, then the library shows adult series', all(t in lib for t in ADULT_TITLES), lib)
    shot(pg, 'adult-library-filter.png')
    pg.click('.adult-filter .chip'); pg.wait_for_timeout(1200)
    lib = pg.eval_on_selector_all('.card-title', 'e => e.map(x => x.textContent.trim())')
    check('filter: switched off, adult series are hidden although unlocked', has_none(lib, ADULT_TITLES) and 'Rivage Pâle' in lib, lib)
    pg.click('.adult-filter .chip'); pg.wait_for_timeout(1200)

    # 1g. source search: 18+ sources are not offered and not searched until the PIN
    lock_now(pg)
    goto(pg, 'search'); pg.fill('input[type=search]', 'Lune'); pg.press('input[type=search]', 'Enter')
    pg.wait_for_selector('.remote-actions .btn.primary')
    before = len([o for o in seen_ops(8601) if o == 'SourceSearch'])
    pg.click('.remote-actions .btn.primary'); pg.wait_for_selector('section.src[data-source="1001"][data-state=done]', timeout=15000)
    pg.wait_for_function("document.querySelectorAll('section.src[data-state=wait], section.src[data-state=run]').length === 0", timeout=15000)
    ran = len([o for o in seen_ops(8601) if o == 'SourceSearch']) - before
    check('sources: the 18+ source is never searched by default', pg.locator('section.src[data-source="1005"]').count() == 0 and ran == 4, ran)
    pg.click('.remote-actions .textbtn:has-text("Choisir les sources")'); pg.wait_for_selector('.sheet .src-pick')
    pick = pg.inner_text('.sheet')
    check('sources: the chooser does not list the 18+ source', 'AdultesDemo' not in pick and 'ScanDemo' in pick, pick)
    pg.keyboard.press('Escape')
    check('sources: the 18+ button is offered (the profile has a PIN)', pg.locator('.adult-search').count() == 1)
    pg.click('.adult-search'); pg.wait_for_selector('.sheet input[data-pin]'); type_pins(pg, '0000'); pg.wait_for_selector('.sheet .pin-msg:has-text("Code incorrect")')
    check('sources: a wrong PIN searches nothing', pg.locator('section.src[data-source="1005"]').count() == 0)
    type_pins(pg, PIN); pg.wait_for_selector('section.src[data-source="1005"][data-state=done]', timeout=15000)
    check('sources: after the PIN, the 18+ source is searched and shown', 'Lune Interdite' in pg.inner_text('section.src[data-source="1005"]') and 'Lune d’Acier' in body(pg))
    lock_now(pg)
    check('sources: locking removes the 18+ results from the screen at once', pg.locator('section.src[data-source="1005"]').count() == 0 and 'Lune Interdite' not in body(pg))
    goto(pg, 'library'); goto(pg, 'search'); pg.wait_for_timeout(500)
    check('sources: and they do not come back from the screen memory either', 'Lune Interdite' not in body(pg))

    # 1h. manual decisions
    unlock(pg)
    pg.evaluate("location.hash = '#/library'"); pg.wait_for_selector('.card')
    cafe = find_id(pg, 'Café Lune Rouge')
    goto(pg, f'series/{cafe}'); pg.wait_for_selector('.shero h1')
    pg.click('button[aria-label="Autres actions"]'); pg.click('.action >> text=Marquer comme contenu adulte')
    pg.wait_for_selector('.toast:has-text("Marquée comme contenu adulte")'); pg.wait_for_timeout(800)
    check('mark: the series is now flagged 18+', '18+' in pg.inner_text('.facts'))
    lock_now(pg)
    check('mark: locked, the manually marked series is hidden everywhere', 'Café Lune Rouge' not in ' '.join(titles(pg, 'library')) and 'Café Lune Rouge' not in ' '.join(titles(pg, 'home')))
    unlock(pg)
    goto(pg, f'series/{cafe}'); pg.wait_for_selector('.shero h1')
    pg.click('button[aria-label="Autres actions"]')
    check('mark: the menu now offers the opposite action', pg.locator('.action >> text=Ce n’est pas du contenu adulte').count() == 1)
    pg.click('.action >> text=Ce n’est pas du contenu adulte'); pg.wait_for_selector('.toast:has-text("n’étant pas du contenu adulte")'); pg.wait_for_timeout(800)
    lock_now(pg)
    check('unmark: the decision is removed, the series is visible while locked again', 'Café Lune Rouge' in titles(pg, 'library'))
    # a manual "not adult" overrides the server signal
    unlock(pg)
    nuit = 's:8'
    goto(pg, f'series/{nuit}'); pg.wait_for_selector('.shero h1')
    pg.click('button[aria-label="Autres actions"]'); pg.click('.action >> text=Ce n’est pas du contenu adulte'); pg.wait_for_selector('.toast:has-text("n’étant pas du contenu adulte")'); pg.wait_for_timeout(800)
    lock_now(pg)
    check('unmark: a manual "not adult" wins over the server signal', 'Nuit Sans Étoiles' in titles(pg, 'library'))
    pg.wait_for_timeout(500)
    # the same document is read by another device of the profile
    ctx2, pg2 = device(b, B1, errs)
    komga_login(pg2, B1)
    check('second device: the decision follows (the server-flagged series is visible while locked)', 'Nuit Sans Étoiles' in titles(pg2, 'library', 2500))
    unlock(pg)
    goto(pg, f'series/{nuit}'); pg.wait_for_selector('.shero h1')
    pg.click('button[aria-label="Autres actions"]'); pg.click('.action >> text=Marquer comme contenu adulte'); pg.wait_for_selector('.toast:has-text("Marquée comme contenu adulte")')
    lock_now(pg)
    hidden = False
    for _ in range(5):   # the write of the first device is asynchronous: reload the second one until it has landed
        pg2.reload(); pg2.wait_for_timeout(2500)
        hidden = 'Nuit Sans Étoiles' not in titles(pg2, 'library', 1500)
        if hidden:
            break
    check('second device: a remote mark hides the series after a reload', hidden)

    # 1i. the same PIN works on the other device of the profile; its lock is its own
    unlock(pg2)
    check('second device: the same PIN unlocks, the first device stays locked', is_unlocked(pg2) and not is_unlocked(pg))
    check('second device: unlocked, the adult series are there', all(t in titles(pg2, 'library') for t in ADULT_TITLES))
    ctx2.close()

    # 1j. another profile without a PIN never sees them; changing profile locks
    unlock(pg)
    goto(pg, 'profiles'); pg.wait_for_selector('.who')
    pg.click('text=Ajouter un profil'); pg.fill('.sheet input', 'Léa'); pg.click('.sheet button[type=submit]'); pg.wait_for_selector('.profile >> nth=1'); pg.wait_for_timeout(400)
    pg.click('.profile-main >> text=Léa'); pg.wait_for_selector('.hero', timeout=10000); pg.wait_for_timeout(900)
    check('profile change: the unlocked state ends', not is_unlocked(pg))
    lib = titles(pg, 'library', 2000)
    check('other profile without a PIN: no adult series', has_none(lib, ADULT_TITLES) and 'Rivage Pâle' in lib, lib)
    check('other profile without a PIN: no filter, no unlock', pg.locator('.adult-filter').count() == 0)
    p = panel(pg)
    check('other profile without a PIN: Settings explain it cannot show 18+ content', 'n’a pas de code PIN' in pg.inner_text(p) and pg.locator(f'{p} button:has-text("Déverrouiller")').count() == 0)
    pg.evaluate("location.hash = '#/series/k:S015'"); pg.wait_for_selector('.empty', timeout=8000)
    check('other profile without a PIN: a direct URL gives the locked screen without unlock', 'Contenu verrouillé' in body(pg) and pg.locator('.empty button:has-text("Déverrouiller")').count() == 0)
    goto(pg, 'profiles'); pg.wait_for_selector('.who'); pg.click('.profile-main >> text=Principal'); pg.wait_for_selector('.hero', timeout=10000); pg.wait_for_timeout(900)
    check('back on the first profile: still locked, the PIN is needed again', not is_unlocked(pg) and has_none(titles(pg, 'library', 1500), ADULT_TITLES))

    # 1k. unlock expiry (the dev key shortens the delays; the screens never write it)
    dev(pg, maxMs=1500, idleMs=60000, delays=[0])
    pg.reload(); pg.wait_for_selector('.tabbar, #tabbar')
    unlock(pg)
    check('expiry: unlocked', is_unlocked(pg))
    pg.wait_for_timeout(2500)
    check('expiry: the maximum duration ends the unlock', not is_unlocked(pg) and has_none(titles(pg, 'library', 1200), ADULT_TITLES))
    dev(pg, maxMs=3600000, idleMs=600, delays=[0])
    pg.reload(); pg.wait_for_selector('.tabbar, #tabbar')
    unlock(pg)
    HIDE = "(h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }"
    pg.evaluate(HIDE, True); pg.wait_for_timeout(150); pg.evaluate(HIDE, False); pg.wait_for_timeout(500)
    check('expiry: a short absence keeps the content unlocked', is_unlocked(pg))
    pg.evaluate(HIDE, True); pg.wait_for_timeout(1200); pg.evaluate(HIDE, False); pg.wait_for_timeout(500)
    check('expiry: a long absence in the background locks again', not is_unlocked(pg))
    pg.evaluate("localStorage.removeItem('scrollarr.dev.adult')")

    # 1l. forgotten PIN: an administrator who can write the servers' settings store resets it (documented procedure)
    stored = json.loads(kv(pg, 'scrollarr.profiles'))
    top = max(int(x.get('rev', 0)) for x in stored)
    for x in stored:
        if x.get('pin'):
            x['pin'] = None; x['rev'] = top + 1000; x['dev'] = 'admin'
    pg.evaluate("""async ([k, v]) => { await fetch('/suwayomi/api/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationName: 'SetMeta', variables: { key: k, value: v } }) }); }""", ['scrollarr.profiles', json.dumps(stored)])
    ctx3, pg3 = device(b, B1, errs)
    komga_login(pg3, B1)
    pg3.reload(); pg3.wait_for_timeout(2500)
    p = panel(pg3)
    check('reset: with the PIN cleared on the servers, no device can unlock any more', 'n’a pas de code PIN' in pg3.inner_text(p) and has_none(titles(pg3, 'library'), ADULT_TITLES))
    set_pin(pg3, '97531'); unlock(pg3, '97531')
    check('reset: a new PIN can be set and unlocks', is_unlocked(pg3))
    ctx3.close()
    check('no script error in the page during the whole scenario', not errs, errs[:3])
    ctx.close()


# ───────────── 2. notifier ─────────────
STUB = """(() => {
  const KEY = '__stubSub';
  const make = (endpoint) => ({ endpoint, expirationTime: null,
    toJSON() { return { endpoint, expirationTime: null, keys: { p256dh: '%s', auth: '%s' } }; },
    async unsubscribe() { localStorage.removeItem(KEY); return true; } });
  const current = () => { const e = localStorage.getItem(KEY); return e ? make(e) : null; };
  PushManager.prototype.getSubscription = async () => current();
  PushManager.prototype.subscribe = async () => { localStorage.setItem(KEY, 'https://push.example.test/' + Math.random().toString(36).slice(2)); return current(); };
})();""" % (base64.urlsafe_b64encode(b'\x04' + os.urandom(64)).decode().rstrip('='), base64.urlsafe_b64encode(os.urandom(16)).decode().rstrip('='))


def favorites_sent(data):
    try:
        return [v['favorites'] for v in json.load(open(os.path.join(data, 'subscriptions.json'))).values()]
    except Exception:
        return []


def until(pg, fn, timeout=12, step=0.2):
    """Poll `fn` while the page keeps running (Playwright delivers its events only during its own calls)."""
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        pg.wait_for_timeout(int(step * 1000))
    return fn()


def notifier(b):
    base = 'http://localhost:8602'
    server(8602, SERVERS='suwayomi', NOTIFIER='http://127.0.0.1:8603', **SLOW)
    notifier_service(8603, suwayomi_port=8602)
    data = [d for d in os.listdir('/tmp') if d.startswith('scrollarr-notifier-')]
    data = max((os.path.join('/tmp', d) for d in data), key=os.path.getmtime)
    errs = []
    ctx = b.new_context(viewport=W, is_mobile=True, has_touch=True, locale='fr-FR')
    ctx.add_init_script(STUB)
    ctx.grant_permissions(['notifications'], origin=base)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    posted = []
    def on_request(r):
        if '/notify' in r.url and r.url.rstrip('/').endswith('/subscribe') and r.post_data:
            posted.append(json.loads(r.post_data)['favorites'])
    pg.on('request', on_request)
    pg.goto(base + '/#/more'); pg.wait_for_selector('[data-adult-panel]'); pg.wait_for_timeout(800)
    set_pin(pg); unlock(pg)

    def follow(sid):
        goto(pg, f'series/{sid}'); pg.wait_for_selector('.shero h1')
        if pg.get_attribute('.sactions .btn', 'aria-pressed') != 'true':
            pg.click('.sactions .btn'); pg.wait_for_selector('.toast:has-text("Abonné à")'); pg.wait_for_timeout(300)
    follow('s:8'); follow('s:2'); follow('s:9')   # adult (server signal), ordinary, adult (genre)
    goto(pg, 'more')
    pg.click('.panel:has(h2:text-is("Notifications")) input[type=checkbox]')
    until(pg, lambda: favorites_sent(data))
    check('notifier: the followed list holds the ordinary series only, even while unlocked', favorites_sent(data) == [['s:2']], favorites_sent(data))
    check('notifier: no request to the notifier ever carried an adult series', posted and all(set(x) <= {'s:2'} for x in posted), posted)
    lock_now(pg)
    goto(pg, 'my/subscriptions'); pg.wait_for_timeout(1200)
    check('subscriptions: locked, the list hides the adult series', has_none(pg.eval_on_selector_all('.card-title, .line-title', 'e => e.map(x => x.textContent.trim())'), ADULT_TITLES))
    check('notifier: locking changes nothing for the notifier', favorites_sent(data) == [['s:2']], favorites_sent(data))
    unlock(pg)
    goto(pg, 'my/subscriptions'); pg.wait_for_timeout(1200)
    check('subscriptions: unlocked, the adult series are listed', 'Nuit Sans Étoiles' in pg.eval_on_selector_all('.card-title, .line-title', 'e => e.map(x => x.textContent.trim())'))
    goto(pg, 'series/s:2'); pg.wait_for_selector('.shero h1')
    pg.click('button[aria-label="Autres actions"]'); pg.click('.action >> text=Marquer comme contenu adulte'); pg.wait_for_selector('.toast:has-text("Marquée comme contenu adulte")')
    until(pg, lambda: favorites_sent(data) == [[]])
    check('notifier: marking a followed series as adult takes it off the notifier at once', favorites_sent(data) == [[]], favorites_sent(data))
    goto(pg, 'series/s:2'); pg.wait_for_selector('.shero h1')
    pg.click('button[aria-label="Autres actions"]'); pg.click('.action >> text=Ce n’est pas du contenu adulte'); pg.wait_for_selector('.toast:has-text("n’étant pas du contenu adulte")')
    until(pg, lambda: favorites_sent(data) == [['s:2']])
    check('notifier: and unmarking it brings it back', favorites_sent(data) == [['s:2']], favorites_sent(data))
    check('notifier: no script error', not errs, errs[:3])
    ctx.close()


# ───────────── 3. folders service ─────────────
def folders(b):
    base = 'http://localhost:8604'
    fx = folders_fixture(adult=True)
    folders_service(8605, fx, 'none')
    server(8604, SERVERS='folders', FOLDERS='http://127.0.0.1:8605')
    errs = []
    ctx, pg = device(b, base, errs)
    pg.goto(base + '/#/library'); pg.wait_for_selector('.card', timeout=15000); pg.wait_for_timeout(1200)
    names = ['Nuit Rouge', 'Boudoir Noir', 'Solo Nocturne']
    lib = pg.eval_on_selector_all('.card-title', 'e => e.map(x => x.textContent.trim())')
    check('folders: locked, the adult sub-folder series are hidden and the others stay', has_none(lib, names) and len(lib) >= 3, lib)
    check('folders: the adult folder itself is not a series', '_adulte' not in ' '.join(lib))
    set_pin(pg); unlock(pg)
    lib = titles(pg, 'library', 1800)
    check('folders: unlocked, the series of the adult sub-folder are listed', all(n in lib for n in names), lib)
    lock_now(pg)
    check('folders: locked again, hidden again', has_none(titles(pg, 'library', 1500), names))
    check('folders: no script error', not errs, errs[:3])
    ctx.close()


def scenario(b):
    # `python3 tests/e2e_adult.py notifier` runs one part only (while working on it); no argument runs everything.
    only = sys.argv[1:] or ['main', 'notifier', 'folders']
    for name, fn in (('main', main), ('notifier', notifier), ('folders', folders)):
        if name in only:
            fn(b)


run(scenario)
