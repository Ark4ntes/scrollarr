# Security

**English** · [Français](../fr/security.md) · [Back to the README](../../README.md)

This page explains, in plain words, who can reach what once Scrollarr runs, and what you must decide before you put it on the Internet. To report a vulnerability, see the end of the page.

## The short version

- Scrollarr adds **no login of its own**. It passes requests through to your servers.
- Anyone who can open Scrollarr's address gets whatever your servers give to someone who is not signed in.
- A Suwayomi **without authentication** gives everything. Do not expose such an instance to the Internet.
- Profiles are **not accounts**: no password, and anyone can open any profile.
- Use HTTPS, and keep Scrollarr on your home network or behind a VPN unless every server behind it asks for a sign-in.

## Who can reach what

The Scrollarr container is a web server and a proxy. It serves the app, and it relays each server's whole API under its own address (`/suwayomi/`, `/komga/`, `/folders/`). The browser only ever talks to Scrollarr.

| Behind Scrollarr | Someone who reaches Scrollarr and has no account can... |
| --- | --- |
| Suwayomi without authentication | Read the library, and also change it and the server's settings, since the proxy relays the full API. |
| Suwayomi with authentication | Nothing useful without the credentials. |
| Komga | Reach Komga's own sign-in. What happens next is decided by Komga and its accounts. |
| Folders service, `password` mode | Reach the sign-in; nothing else without the shared user name and password. |
| Folders service, `none` mode | List every series and chapter name, read every page, and read or change all reading progress. Never write or delete a file, never reach a path outside the mounted libraries. |

Two consequences:

- A server's address cannot be changed by a visitor. The addresses come from the environment of the container (`SUWAYOMI_URL`, `KOMGA_URL`, `FOLDERS_URL`), never from what a user types, so the proxy cannot be pointed at other hosts.
- Putting Scrollarr on the Internet exposes the **whole** API of every server it relays, not only the app. If one of them has no authentication, that is an open door.

What to do: turn on Suwayomi's authentication, or keep Scrollarr off the Internet (local network, VPN, or a reverse proxy that restricts who can pass; see [Synology](synology.md#6-keep-it-on-the-local-network-only-access-control-profile)).

## Sign-in and HTTPS

**Suwayomi.** Its "basic auth" mode (deprecated by Suwayomi's development version, still working) expects the credentials on every request, images included. (Scrollarr also sends them for "simple login", which by Suwayomi's sources does not accept them: see [Connectors](connectors.md).) Scrollarr therefore stores them in a cookie, `scrollarr_suwa_basic`, which the proxy turns into an `Authorization` header. The cookie holds the user name and password in the reversible "Basic" form (encoded, not encrypted). It is created by the page, so it is not `HttpOnly`; it is `SameSite=Strict`, limited to the app's path, lasts a year, and is marked `Secure` when the page is served over HTTPS. Serve Scrollarr over HTTPS, always. The "UI login" mode (renewable token) avoids keeping the password: Scrollarr keeps the access token in a cookie (`suwayomi-server-token`) and a refresh token in the browser's `localStorage`. Scrollarr tries the modes in turn, so you do not have to tell it which one your Suwayomi uses. *Sign out* in *Settings > Servers* deletes these.

**Komga.** The app signs in with your email and password once; Komga sets its own session cookie.

**Folders service in `password` mode.** One shared user name and password (`FOLDERS_USER`, `FOLDERS_PASSWORD`, at least 12 characters). Everything except `/health` (which answers only `{"ok":true}`: no mode, version or library name) needs a session: a signed cookie, `HttpOnly`, `SameSite=Strict`, `Secure` when the request says it came over HTTPS (`X-Forwarded-Proto: https`, which your reverse proxy must send), valid `FOLDERS_SESSION_HOURS` hours (720 by default). Changing the user name or password signs everyone out. After `FOLDERS_LOGIN_ATTEMPTS` failed sign-ins (5) in `FOLDERS_LOGIN_WINDOW_SECONDS` seconds (900), the service answers error 429. The count is per address *as the Scrollarr container sees it*; behind a reverse proxy, that is the proxy's address, so failed attempts from different people add up (this follows from the code, I have not tried it).

**Notifier.** It holds, in its environment, the Komga API key and, if Suwayomi is protected, the Suwayomi credentials. It accepts a subscription only from a caller whose own cookies are accepted by one of your servers. Its `/vapid` and `/health` answers are public.

## What a shared password does not give

The folders service's password protects **access to the service**. It does not separate people:

- Everyone who knows it sees all the scans.
- Everyone who knows it can read and change the reading progress of **every profile**, because a profile is only a name.
- Anyone who can reach Scrollarr with the service in `none` mode needs no password at all.

For separate, protected histories, use Komga with one account per person.

## The `none` mode of the folders service

You must ask for it explicitly (`FOLDERS_AUTH=none`), and the service logs a warning every time it starts. Use it only on a trusted local network or behind a VPN. The service cannot check that it is not exposed: behind a proxy, the address it sees is the proxy's. Before you expose Scrollarr beyond a trusted network, switch to `password`, over HTTPS.

## Protections of the folders service

- The scans are mounted read-only, and the service never writes to them, never extracts an archive to disk, never follows a symbolic link, and never receives a path from the client (only opaque identifiers).
- Only images are served, recognised by their first bytes (JPEG, PNG, WebP, GIF, AVIF), never by the file name. Anything else (SVG included) is refused.
- Archives are read in place, with limits on entries, sizes and compression ratio. Hostile or oversized archives are refused with a readable error.
- Requests other than `GET` must carry the header `X-Requested-With` and `Content-Type: application/json`, and a request whose `Origin` does not match the host is refused. This applies on a local network too.
- It runs with a read-only filesystem, no Linux capabilities, `no-new-privileges`, 256 MB of memory, and on an internal Docker network of its own: no port is published, only the Scrollarr container reaches it.

## Hardening of the containers

| Container | What is applied (`docker-compose.yml`) | What is not, and why |
| --- | --- | --- |
| `scrollarr` (nginx) | `no-new-privileges`; all Linux capabilities dropped except `CHOWN`, `SETUID`, `SETGID` and `NET_BIND_SERVICE`. | No read-only filesystem: the official image writes its configuration at start (`/etc/nginx/conf.d`) and its temporary files (`/var/cache/nginx`). It still starts as root, because nginx needs to bind port 80 and then hands its workers to the `nginx` user. No `pids_limit`. |
| `notifier` | Runs as `node`; read-only filesystem with a `tmpfs` on `/tmp`; `no-new-privileges`; all capabilities dropped. Writes only to `/data`. | No memory or process limit. |
| `folders` | See above: read-only filesystem, no capabilities, `no-new-privileges`, 256 MB, 64 processes, internal network. | The mounted scans are `:ro`; `/data` is writable (session key, progress). |

Why these four capabilities for nginx: the master process changes the owner of its temporary directories (`CHOWN`), switches its workers to the unprivileged `nginx` user (`SETUID`, `SETGID`) and binds port 80 (`NET_BIND_SERVICE`). Nothing else is needed (`DAC_OVERRIDE` is not: the files are owned by root). This was checked by starting nginx under a reduced capability set: without any one of the four, it fails to start or to drop privileges. The official image has no documented minimal set; if a future image version asks for more, `tests/container_hardening.sh` fails in CI.

`pids_limit` is set only on `folders`, and it is not enforced on a NAS whose old kernel has no PIDs cgroup; the other containers do not depend on it. `tests/container_hardening.sh` starts each container with exactly the options of `docker-compose.yml`.

## Headers sent by Scrollarr

The main container sends these on every answer (and repeats them on `/servers.json`):

| Header | Value |
| --- | --- |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `same-origin` |
| `Content-Security-Policy` | `default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'` |

The policy means the page loads nothing from other sites (no external image, script, font or request) and cannot be put in a frame: covers and icons go through the proxy. Scrollarr has no telemetry. `/servers.json` is sent with `Cache-Control: no-store`.

Scrollarr does not send `Strict-Transport-Security`: HTTPS is done by your reverse proxy, which is where to turn it on.

## 18+ content and the PIN

Scrollarr can hide the adult series of your servers behind a **PIN per profile**. Read this first: it is a **privacy curtain**, not access control.

- It keeps adult series off the screens of the app (library, home, search, subscriptions, downloads, notifications) until the profile's PIN is entered, so that a screen glanced at over your shoulder, or a child's profile, does not show them.
- It does **not** protect the files. Anyone who can reach your servers directly (Suwayomi, Komga, the folders service), who has the shared password, or who can open the browser's developer tools can still see everything. Cover images already cached by the service worker stay in the browser until the cache is cleared.
- Really separating people needs **accounts on the server**, for example one Komga account per person with its own library restrictions. Scrollarr does not replace that.

**How a series is classified**, in this order (the first rule that applies wins):

1. A decision of yours: *Mark as adult content* or *This is not adult content* in the menu of the series page (only offered while unlocked). Stored once per installation, in the servers' key-value store (key `scrollarr.adult`), or on the device when no server has one.
2. The server's own signal: Suwayomi `source { isNsfw }` of the series' source; Komga `metadata.ageRating` of 18 or more; for Folders, a series under the adult sub-folder (see [the folders service](../../folders/README.md)). A Suwayomi series whose source has been removed carries no signal.
3. Its genres, against a list (default: Adult, Hentai, Smut, Pornographic, 18+; exact names, case ignored; *Ecchi* and *Mature* are not in it). The list is shared by the installation and edited in *Settings > 18+ content*, after the PIN.

**What is stored.** The PIN is never stored or logged. The profile keeps a record `pin` in the shared profile list (key `scrollarr.profiles`): PBKDF2-SHA256, 600,000 iterations, a 16-byte random salt per profile, a 256-bit result. The same PIN therefore works on every device of the profile. The PIN is 4 to 8 digits, which means that **someone who can read that record can find the PIN by trying every combination** (the iterations only slow that down). WebCrypto needs HTTPS (or `localhost`): over plain HTTP no PIN can be set or checked.

**Unlocking.** The unlocked state lives in the memory of the page only: a reload, or a new device, is locked. It ends when the app stays in the background longer than a delay (default 5 minutes), when the profile changes, when you press the lock button (visible at the bottom left while unlocked), or after the maximum duration (default 1 hour). Both durations are settings of the device. Wrong PINs are slowed down per device and per profile (none for the first two, then 5 s, 15 s, 30 s, 1 min, 5 min, 15 min); clearing the browser's data resets that counter, so it is a brake, not a lock. A profile without a PIN cannot unlock anything: use that for a child's profile.

**What is hidden while locked.** Series in the library, its genre list and counters, the home rows, search results, the subscriptions list, the downloads list and the tasks of adult series, the next and previous chapter (never an adult one), the sources marked 18+ in the source search, and the series pushed to the notifier: the app only sends it the non-adult series you follow. A direct link to an adult series or chapter shows a neutral screen with an unlock button, without title or cover. Downloaded chapters stay on the device, hidden.

### Forgotten PIN

There is no hidden way back in and no reset in the app. Whoever can write to your servers' settings store can clear the PIN:

1. Read the value of the key `scrollarr.profiles` (Suwayomi: the global meta of that name, for example through the GraphQL `metas` query; Komga: the user's client settings).
2. In the JSON list, find the profile, set `"pin": null` and give it a `rev` higher than the current one (add 1000), then write the value back to **every** server that holds the key.
3. Reload Scrollarr on your devices. The profile has no PIN any more; set a new one in *Settings > 18+ content*.

Until you do, adult series stay hidden: nothing can be shown without the PIN.

### Limits

- Thumbnails are cached by the service worker and the API answers in IndexedDB: adult covers and titles may stay in the browser after locking.
- The names of the adult series are in the shared settings documents (decisions) and, for the manual ones, in the browser's `localStorage` on each device.
- An installation that already holds adult series loses them from view until a PIN is set (hidden by default).
- Renaming a profile and changing its PIN at the same time on two devices keeps one of the two (the whole profile entry is last writer wins).

## What the app stores in the browser

| Where | What |
| --- | --- |
| `localStorage` | Settings, the profile open on the device, which servers are on, a copy of the subscriptions and profiles, recent searches, a random device identifier, offline progress waiting to be sent, the Suwayomi refresh token. |
| IndexedDB and Cache Storage | Downloaded chapters (their pages are images stored in the browser), copies of recent answers from your servers, the app files, up to 700 thumbnails. |
| Cookies | The sign-in cookies described above. |

Nothing of this leaves the device except to your own servers. Clearing the site's data erases it. Whoever uses your browser profile can read the downloaded chapters, and the Suwayomi cookie if you use that mode. Profiles do not change this.

## Hardening checklist

- Serve Scrollarr over HTTPS.
- Do not forward Scrollarr's port (8380) from your router. Publish only the HTTPS name, and restrict who can reach it if you can.
- Enable authentication on Suwayomi. Use Komga's accounts. Use `password` mode for the folders service.
- Choose a long password for the folders service.
- Keep `.env` private (`chmod 600 .env`). It holds your passwords and API keys. It is listed in `.gitignore`: never commit it.
- Keep Scrollarr up to date. Only the latest release receives security fixes ([update guide](update-backup.md)).

## Report a vulnerability

Do not open a public issue. Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. The policy is in [SECURITY.md](../../SECURITY.md).
