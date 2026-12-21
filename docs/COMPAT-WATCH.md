# Upstream compatibility watch (COMPAT-001)

Weekly review of the software Scrollarr depends on. It answers one question: *does a new release break something Scrollarr does?* The README's "Supported server versions" table is only updated when the answer is no.

## State (updated by each review)

| Component | Last reviewed version | Reviewed on | Result |
| --- | --- | --- | --- |
| Suwayomi-Server | v2.4.2373 (21 Nov 2026); development branch read at 4081b05f (22 Nov), not released | 2026-12-12 | no regression found in any tag, none in the development branch for what Scrollarr calls today; announced changes are in "Plan for the next Suwayomi stable" below |
| Komga | 1.30.3 (8 Dec 2026), read as master `f94a737` (11 Dec 2026, `gradle.properties` says `version=1.30.3`) | 2026-12-18 | no regression found for what Scrollarr calls; static reading of the sources, nothing run against a real 1.30.x |

Watched dependencies (see "Contexts" below to keep this list current):

| Component | Pinned in | Current pin |
| --- | --- | --- |
| nginx base image | `Dockerfile` | `nginx:1.30-alpine` |
| Node base image (notifier, folders) | `notifier/Dockerfile`, `folders/Dockerfile` | `node:22-alpine` |
| `web-push` | `notifier/package.json` | `^3.6.7` |
| `yauzl` | `folders/package.json` | `3.4.0` |
| `graphql` (syntax check only) | `tests/graphql/package.json` | `16.9.0` |
| `playwright` (end-to-end tests) | `tests/requirements.txt` | `1.63.0` |
| GitHub Actions | `.github/workflows/` | `checkout@v4`, `setup-node@v4`, `setup-python@v5`, `upload-artifact@v4`, `docker/setup-qemu-action@v3`, `docker/setup-buildx-action@v3`, `docker/login-action@v3`, `docker/metadata-action@v5`, `docker/build-push-action@v6` |

## Suwayomi: what Scrollarr calls, checked in the server sources (COMPAT-002, 2026-12-12)

Method: `Suwayomi-Server` cloned with all tags; every row below was read in the Kotlin sources of the four revisions, not in release notes. Paths are relative to `server/src/main/kotlin/suwayomi/tachidesk/` unless they start with `server/`. These are static readings: **nothing was run against a real Suwayomi**.

| Revision | Commit | What it is |
| --- | --- | --- |
| "2360" | `d10e000e` (6 Sep 2026) | The 2360th commit of the history, 117 commits after v2.3.2243. The owner's build is "v2.3.2360 Preview"; the build number is the commit count, so this is **assumed** to be his build (previews are not tagged in this repository). |
| v2.4.2366 | `40bc5da5` (29 Sep 2026) | Stable. |
| v2.4.2373 | `9f8cc818` (21 Nov 2026) | Latest tag. v2.4.2372 (`26c4db60`, same day) is the same line: security fixes only (CSRF on forms, JRE, random temporary file URLs). Both sit on a release branch, not on the development branch. |
| development branch | `4081b05f` (22 Nov 2026), 146 commits after v2.4.2366 | Unreleased: "Unreleased (Preview)" of its `CHANGELOG.md`. |

### HTTP routes

| Route (Scrollarr side) | Used by | 2360 | v2.4.2366 | v2.4.2373 | development branch | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /api/graphql` | everything | yes | yes | yes, JSON or form bodies only (400 "Invalid mime type" otherwise; Scrollarr sends `application/json`) | yes, same | `GraphQL.defineEndpoints()` called from `server/JavalinSetup.kt` (`path("api/")`); `graphql/controller/GraphQLController.kt` |
| `GET /api/v1/manga/{id}/thumbnail` | covers, search results | yes | yes | yes | **yes, kept** | `manga/MangaAPI.kt:61` (development branch: `:24`); handler `MangaController.thumbnail`; URL given out by `manga/impl/MangaList.kt` `proxyThumbnailUrl` |
| `GET /api/v1/manga/{id}/chapter/{n}/page/{n}` | reading pages, offline downloads | yes | yes | yes | **yes, kept** | `manga/MangaAPI.kt:81` (`:26`); handler `MangaController.pageRetrieve`; URLs given out by `fetchChapterPages` in `graphql/mutations/ChapterMutation.kt:460` (`:519`), query string carries optional parameters only |
| `GET /api/v1/extension/icon/{pkg}` | source icons in the search | yes | yes | yes | **yes, kept** | `manga/MangaAPI.kt:37` (`:20`); URL given out by `Extension.proxyExtensionIconUrl` |
| every other `/api/v1/...` route (sources, chapters, categories, downloads, backup, update, settings/meta, ...) | not used by Scrollarr | yes | yes | yes | **removed** | `manga/MangaAPI.kt` and `global/GlobalAPI.kt` lose 112 and 7 lines in `97e0444d` "Remove REST API endpoints (#2512)", 1 Nov 2026, "Keep only those used by clients / OPDS". Remaining: the three above, `chapter/{id}/download`, `track/{id}/thumbnail`, `settings/about`, `webview` |
| auth of the three image routes | `<img>` and the service worker | `requireUser()` | same | same | same (OPDS-only fallback to Basic with `?opds=true`) | `manga/controller/MangaController.kt` |

So **v2.4.2366 did not remove the REST API**. The line "The deprecated REST API has been removed" exists in the development branch's `CHANGELOG.md`, but it sits under the `[v2.4.2366]` heading: it was added by commit `98c570b6` (the CSRF pull request, 1 Nov 2026) in the wrong section. The tag's own `CHANGELOG.md` does not have it, and the route registration at the tag still has `GlobalAPI` and `MangaAPI`. The removal is in the development branch only, and it keeps exactly the routes Scrollarr uses. Page and cover URLs therefore do not change in any revision: the service worker patterns (`isPage`, `isThumb` in `app/sw.js`) and chapters already saved for offline reading keep working, with no re-download. `tests/unit_suwayomi_routes.mjs` pins this (the only `/api/v1` paths the Suwayomi code mentions, and the service worker patterns against the URLs the server gives out).

### GraphQL operations (`app/js/connectors/suwayomi-queries.js`, notifier, check script)

All of them, with their arguments and fields, exist in the four revisions. The "development branch" differences are all additions or deprecations, none removal.

| Operation(s) | Server side (queries/, mutations/ under `graphql/`) | 2360 / v2.4.2366 / v2.4.2373 | development branch |
| --- | --- | --- | --- |
| `About`, `Probe` (`categories(first: 1)`), `Categories` (`id name order`) | `queries/InfoQuery.kt` (`aboutServer`), `queries/CategoryQuery.kt` (`categories`), `types/CategoryType.kt` | yes | yes (`categories` is `@RequireAuth` in all four; `isDefaultCategory` added in 2366, unused) |
| `Library`, `Manga` (`mangas(condition: {inLibrary})`, `manga(id)`), fields `id title author artist description genre status inLibrary inLibraryAt unreadCount downloadCount chapters{totalCount} categories{nodes{id}} latestFetchedChapter lastReadChapter firstUnreadChapter` | `queries/MangaQuery.kt`, `types/MangaType.kt` | yes | yes. `inLibrary`, `inLibraryAt`, `unreadCount`, `downloadCount`, `lastReadChapter`, `firstUnreadChapter` are marked `@GraphQLDeprecated("Use user.… instead")` but still answered, for the signed-in user |
| `Chapters`, `Chapter`, `Latest`, `InProgress`, `RecentlyRead`, `ChaptersState` (`condition`, `filter` incl. `inLibrary`, `isRead`, `lastPageRead`, `lastReadAt`, `id in`, `orderBy FETCHED_AT/LAST_READ_AT/SOURCE_ORDER`, `orderByType`, `first`) and chapter fields `id name chapterNumber sourceOrder mangaId scanlator isRead isDownloaded lastPageRead lastReadAt pageCount uploadDate fetchedAt manga` | `queries/ChapterQuery.kt`, `types/ChapterType.kt` | yes (`orderBy`/`orderByType` are already deprecated for `order` since before 2360) | yes. `isRead`, `isBookmarked`, `lastPageRead`, `lastReadAt`, `isDownloaded` deprecated for `user { … }`, still answered; `LAST_READ_AT` now sorts on `ChapterUserTable` |
| `Metas` (`metas(filter: {key: {startsWith}})`), `SetMeta` (`setGlobalMeta`), `DeleteMeta` (`deleteGlobalMeta`) | `queries/MetaQuery.kt`, `mutations/MetaMutation.kt` | yes | yes, same shapes; the meta is now **per user** (`GlobalMetaTable.user`) |
| `Pages` (`fetchChapterPages`), `Progress` (`updateChapter`, patch `isRead`, `lastPageRead`), `ProgressMany` (`updateChapters`), `FetchChapters` | `mutations/ChapterMutation.kt` | yes | yes (`@RequireAuth`, applied to the signed-in user) |
| `Downloads` (`downloadStatus { state queue { state progress tries position chapter manga } }`), `Enqueue`, `Dequeue` | `queries/DownloadQuery.kt`, `mutations/DownloadMutation.kt`, `types/DownloadType.kt` | yes | yes; enqueue and dequeue need the `DOWNLOAD_CHAPTERS` permission (granted by default); `DownloadType.errorMessage` added, not requested by Scrollarr |
| `Sources`, `SourceSearch` (`fetchSourceManga`, `source: LongString`, `type: SEARCH`, `page`, `query`) | `queries/SourceQuery.kt`, `mutations/SourceMutation.kt` | yes | yes |
| `AddToLibrary` (`updateManga`, patch `inLibrary`) | `mutations/MangaMutation.kt` | yes | yes |
| `Login` (`login(input: {username, password})` → `accessToken refreshToken`), `Refresh` (`refreshToken`) | `mutations/UserMutation.kt` | yes, one admin from `authUsername`/`authPassword` | same shape; credentials now checked against an account table, see below |

`maxUpdates` is not used by any Scrollarr operation; Scrollarr uses no GraphQL subscription.

### nginx and the notifier

- `nginx/default.conf.template`, `location ~ ^/suwayomi/`: forwards the path and the query unchanged, so every route above goes through, and turns the cookie `scrollarr_suwa_basic` into `Authorization: Basic …`; without the cookie it passes the browser's own `Authorization` (and the UI login token is read by Suwayomi itself from the cookie `suwayomi-server-token`, `server/user/UserType.kt` `getUserFromContext`). Nothing to change in any revision. Set-Cookie headers of Suwayomi (new `suwayomi-basic-csrf` and session cookies, 2372 and later) are not filtered by nginx; they are `HttpOnly` and `SameSite=Strict`, with path `/`, so the browser resends them to every Scrollarr request: harmless.
- `notifier/server.js`: `POST /api/graphql` with `application/json` only; `Probe`, `Latest`, `Login`. Works in every revision.
- `dev/check-suwayomi.mjs`: GraphQL plus the cover route. Works in every revision (it does not log in with the UI login mode).

### Authentication, mode by mode

| Mode | 2360 / v2.4.2366 | v2.4.2373 (and 2372) | development branch |
| --- | --- | --- | --- |
| none | open | open | open |
| `BASIC_AUTH` | 401 + `WWW-Authenticate` on every request, images included (`server/JavalinSetup.kt` `beforeMatched`) | same, plus a CSRF cookie `suwayomi-basic-csrf`; **form-encoded** GraphQL bodies without it get 401 "CSRF mismatch" (JSON bodies are not concerned) | same as 2373. **Deprecated, not removed**: the enum value is `@GraphQLDeprecated("Please switch to another AuthMode")` (`server/server-config/.../graphql/types/AuthMode.kt`), a warning is logged at startup (`server/ServerSetup.kt:544`) |
| `SIMPLE_LOGIN` | The API accepts **only the session cookie** set by a form `POST /login.html`; an `Authorization: Basic` header is ignored by the GraphQL and the image routes (`getUserFromContext`, `requireUser`) | same, and the login form needs a CSRF token read from `GET /login.html` | same as 2373 |
| `UI_LOGIN` | `login` mutation → JWT pair; token read from `Authorization` or the cookie `suwayomi-server-token` | same | `login` checks an account table; the first account (id 1) is created by migration `M0066_AddUsers` from `authUsername`/`authPassword` (empty: `admin` / `password`), so the same credentials still work; tokens carry the user, roles and a session version |

**Pre-existing problem found, not caused by 2.4: Scrollarr's "simple login" support.** `suwayomi.js` `login()` and `docs/*/connectors.md` assume that "simple login" accepts the Basic header. In the sources of every revision above it does not: only the session cookie of the HTML form authenticates the API. `dev/mock-suwayomi.mjs` (`SUWA_AUTH=simple`) accepts Basic, which is why the tests pass. So with a real server in `SIMPLE_LOGIN`, Scrollarr most probably answers "Identifiants refusés" whatever the password. Not fixed here: a correct flow (fetch `/login.html`, read the CSRF token of 2372 and later, post the form, depend on a 30 minute in-memory session, no password stored to log in again) cannot be checked without a real server. A user of `UI_LOGIN`, `BASIC_AUTH` or no authentication is not concerned. To confirm or refute on a real server: set `server.authMode = SIMPLE_LOGIN` and run `curl -u user:password -H 'Content-Type: application/json' -d '{"query":"{ categories { totalCount } }"}' <url>/api/graphql`; an "Unauthorized" error confirms it.

### HTTP 424 when a source fails

In the development branch the REST error handlers answer **424** (`server/JavalinSetup.kt` `sourceFailed`, `HttpStatus.FAILED_DEPENDENCY`, "424 rather than 502: clients and proxies read 502 to 504 as the server being down") for a source that is unreachable or answers an HTTP error, instead of 500 (`IOException` handler). That applies to the image routes. A GraphQL operation fails inside the resolver: the answer stays HTTP 200 with an `errors` array. Scrollarr: `suwayomi-client.js` `raw()` turns any non-OK status into `ApiError(status)` and any GraphQL error into `ApiError(400, message)`; `net.js` `send()` declares the server unreachable only for 502 to 504, so a 424 (like a 500) never makes the server look down; `views/search.js` shows "this source refused the search or does not answer" for any `ApiError` other than 408, in its own group, the other sources go on. `tests/unit_collect.mjs` now covers 500 and 424 for `search()`.

## Komga: what Scrollarr calls, checked in the server sources (2026-12-18)

Method: clone of `gotson/komga` at master `f94a737` (11 Dec 2026), `gradle.properties` `version=1.30.3`. The clone is shallow, so tags and per-release diffs were not available: this is the state of 1.30.3, not a diff since 1.29.2. Paths are under `komga/src/main/kotlin/org/gotson/komga/`. Static reading, **nothing was run against a real Komga 1.30**.

| Scrollarr call | Server side | Result |
| --- | --- | --- |
| `GET /api/v2/users/me?remember-me=true` (Basic header; fields `email`, `id`) | `interfaces/api/rest/UserController.kt` (`me`, `remember-me` request parameter), `UserDto` | same |
| `POST /api/logout` | `SecurityConfiguration` (`logoutUrl("/api/logout")`, deletes the session cookie; CSRF disabled) | same |
| `GET /api/v1/libraries`, `GET /api/v1/genres` | `LibraryController`, `ReferentialV1Controller` | same |
| `POST /api/v1/series/list` (`condition` with `libraryId`, `genre`, `readStatus`, `allOf`; `fullTextSearch`; `page`, `size`, `sort`) | `SeriesController.getSeries`, `domain/model/SeriesSearch.kt`, `SearchCondition.kt` (`operator: is`), sort keys `metadata.titleSort`, `lastModified`, `created` in `SeriesDtoDao` | same |
| `GET /api/v1/series/new`, `/updated`, `/{id}`; `metadata.ageRating` | `SeriesController`, `SeriesDto.ageRating` | same |
| `POST /api/v1/books/list` (`seriesId`, `readStatus`, `anyOf`; sort `metadata.numberSort`, `readProgress.readDate`) | `BookController.getBooks`, `BookSearch`, `BookDtoDao` sort keys | same |
| `GET /api/v1/books/latest`, `/ondeck`, `/{id}`, `/{id}/next`, `/{id}/previous` (404 when none) | `BookController` | same |
| `GET /api/v1/books/{id}/pages` (`number`, `mediaType`, `width`, `height`) | `BookController.getBookPages`, `PageDto` | same |
| `GET /api/v1/books/{id}/pages/{n}[?convert=jpeg]` (image, `<img>`) | `BookController.getBookPageByNumber` (`convert`: `jpeg` or `png`; needs role `PAGE_STREAMING`) | same |
| `GET /api/v1/series/{id}/thumbnail`, `/books/{id}/thumbnail` (`<img>`) | `SeriesController`, `BookController` | same |
| `PATCH /api/v1/books/{id}/read-progress` (`page`, `completed`), `DELETE` same path | `BookController`, `ReadProgressUpdateDto` (`page` positive, or `completed: true`) | same, 204 |
| `POST` / `DELETE /api/v1/series/{id}/read-progress` | `SeriesController` | same |
| `GET /api/v1/client-settings/user/list`, `PATCH` and `DELETE /api/v1/client-settings/user` | `ClientSettingsController` (map of `{value}`, delete takes a list of keys) | same |
| Notifier: `POST /api/v1/books/list?size=200&sort=createdDate,desc` with `X-API-Key`; `GET /api/v2/users/me` with the browser cookie | `BookDtoDao` sort key `createdDate`; `SecurityConfiguration.restAuthenticationFilter` (`X-API-Key` header); session cookie as above | same |

### Sessions, cookies, headers (1.30.0 to 1.30.3)

- **Sessions in the database** (1.30.0): `infrastructure/session/JdbcSessionConfiguration.kt`, enabled by default (`komga.jdbc-session-enabled: true`, SQLite `sessions.sqlite`), inactivity timeout 7 days (`spring.session.timeout`). Effect for Scrollarr: sessions survive a Komga restart. Nothing to change.
- **Cookie** (1.30.2 "honors the cookie properties"): `SessionConfiguration.cookieSerializer` copies `server.servlet.session.cookie.*` into Spring Session's `DefaultCookieSerializer`. Defaults in `application.yml`: name `KOMGA-SESSION`, `max-age` 7 days. Path, domain, secure and SameSite are not set, so Spring Session's defaults apply: path `/` (no context path), `HttpOnly`, SameSite Lax (its documented default, not read in its source here). Behind `/komga/` the request reaches Komga without the prefix, so the cookie path is `/`: the browser sends it to `/komga/...` requests, to `fetch` and to `<img>`, same origin. SameSite Lax does not matter in the same origin. nginx does not rewrite `Set-Cookie` and needs no `proxy_cookie_path`. `Secure` is added by Komga only when it sees HTTPS (`server.forward-headers-strategy: framework`, nginx forwards `X-Forwarded-Proto` as received): behind a TLS-terminating proxy that sets it, the cookie is `Secure`, which is right for an `https://` Scrollarr. An operator who sets `server.servlet.session.cookie.same-site=none` or a path would be the only way to break it; not the default.
- **`SmartHttpSessionIdResolver`**: uses the `X-Auth-Token` header if the request has it, the cookie otherwise. Scrollarr sends no `X-Auth-Token`: cookie path. Remember-me: cookie `komga-remember-me` (`TokenBasedRememberMeServices`), set by the same Basic login with `remember-me=true`, unchanged.
- **CSP** (1.30.1): `Content-Security-Policy` is set only in `interfaces/api/CommonBookController.kt`: `default-src 'none'; style-src 'unsafe-inline'; sandbox` on page images (inline and raw page routes), `script-src 'none'; object-src 'none'` on EPUB resources and file downloads. Spring Security headers in `SecurityConfiguration` only disable cache control and set `X-Frame-Options: SAMEORIGIN`. A CSP on an image response applies when it is opened as a document, not when it is loaded by `<img>` or `fetch`: the reader and the service worker are not affected. nginx does not hide these headers; the CSP of Scrollarr's own pages is unrelated.
- **CORS**: `CorsConfiguration` is active only if `komga.cors.allowed-origins` is set; Scrollarr is same origin, no effect. CSRF is disabled for `/api/**`, so `POST`, `PATCH` and `DELETE` need no token.
- **1.30.3 session and security classes**: `SessionConfiguration`, `SmartHttpSessionIdResolver`, `SecurityConfiguration` read; no change to the authentication modes Scrollarr uses (Basic login for the session, cookie afterwards, `X-API-Key` for the notifier).

## Plan for the next Suwayomi stable (announced, **not implemented**)

Applies when the development branch is released; each item has its trigger. Nothing here changes anything for 2.3 or 2.4.

1. **Sessions of 2.3 and 2.4 do not survive the update (user accounts).** Access tokens without a `token_version` claim are rejected (`Jwt.verifyJwt` returns "visitor"), and `Jwt.refreshJwt` fails for an old refresh token (no subject, no `token_version`) with an exception, not with an "Unauthorized" error (read, not run). Scrollarr's `suwayomi-client.js` `refresh()` then throws an `ApiError`, not an `AuthError`, so the user would see a failure instead of the login page. Plan: in `gql()`, treat any failure of the `Refresh` operation as a lost session (`unauthorized(ID)`), and add that case to `dev/mock-suwayomi.mjs` (`SUWA_AUTH=ui`, refresh token refused with another message) and to `tests/e2e_servers.py`. Until then: sign out of Suwayomi in *Settings > Servers* and sign in again after updating to a build with user accounts.
2. **Per-user data.** Library membership, read state, downloaded flags and `setGlobalMeta` values are per account. Scrollarr's profiles, subscriptions and manual matches live in those meta entries, so two Suwayomi accounts have two separate sets; the owner's single admin account (id 1) keeps everything. No change needed for one account.
3. **Deprecated fields.** `isRead`, `lastPageRead`, `lastReadAt`, `isDownloaded`, `inLibrary`, `inLibraryAt`, `unreadCount`, `downloadCount`, `lastReadChapter`, `firstUnreadChapter` and the arguments `orderBy` / `orderByType` are deprecated for `user { … }` and `order`. They are still answered. Move to the new forms only when 2.3 and 2.4 no longer need support (they do not have `user`), or by detecting `__type(name: "ChapterType")` once per session.
4. **Permissions.** A non-admin account needs `DOWNLOAD_CHAPTERS` to queue downloads (default permission), and `ACCESS_NSFW` is declared for sources (the filter is commented out in `queries/SourceQuery.kt` at the time of writing). A refusal reaches Scrollarr as a GraphQL error "Forbidden…", shown as a generic failure: map it to a clear message when accounts ship.
5. **`BASIC_AUTH` deprecated.** Still works in the development branch, with a warning in the server log. The owner running it should plan the move to `UI_LOGIN` (Scrollarr then keeps a token, not the password, in a cookie: see Security). Remove the Basic cookie path of `suwayomi.js` and nginx only after Suwayomi removes the mode (it says "Will get removed" for `basicAuthEnabled`, not for the mode).
6. **`DownloadType.errorMessage`** ("Expose download error messages"): could replace the fixed text of failed downloads in `collectors/suwayomi.js`; feature-detect, the field does not exist in 2.3 and 2.4.
7. **`maxUpdates`** removed from the `download` and `update` subscription inputs: no impact (no subscription is used).
8. **Notifier.** With `BASIC_AUTH` in the development branch every request without a session cookie opens a server-side session (CSRF token). The notifier keeps no cookie jar, so it opens one per poll. Not a failure; if the Suwayomi log or memory shows it, move the notifier to `UI_LOGIN` (it already tries the token mode).

## How a review runs

1. **Releases.** List the releases published since the last reviewed version of each component (Suwayomi-Server, Komga, then the dependencies above).
2. **Release notes.** Look for breaking changes, API changes (GraphQL schema, REST, authentication, error format), Docker image changes, deprecations.
3. **Calls.** Check the calls Scrollarr makes against the server sources at the new tag:
   - Suwayomi: every operation in `app/js/connectors/suwayomi-queries.js` still exists in the GraphQL schema with the same arguments and fields; the REST paths still exist (cover, page and icon routes, see the tables below; they must match `isPage` and `isThumb` in `app/sw.js`, `node tests/unit_suwayomi_routes.mjs`); the authentication code (`AuthMode`, `JavalinSetup.kt`, `server/user/`) is read again.
   - Komga: every endpoint used by `app/js/connectors/readers/komga.js` (`/api/v1/...`, `/api/v2/users/me`) still exists with the same method; `/api/v3` is not used, so changes limited to it do not matter.
4. **Repository checks.** Run the unit tests (`tests/check_syntax.sh` and the `node tests/unit_*.mjs` scripts listed in `tests/README.md`).
5. **Contexts.** Look for anything the project started to depend on since the last review (below) and add it to the tables above.
6. **Decision.**
   - **No regression**: update the state table and the README tables (English and French), open a pull request. Nothing is merged without the maintainer.
   - **Potential regression**: do not touch the README claims. Open a pull request containing only a remediation plan in `docs/remediation/<component>-<version>.md` (what breaks, how sure we are, options, recommended fix, test to run, rollback), and alert the maintainer. The plan is applied only after the maintainer approves it.
   - **Nothing new**: no pull request; only add newly discovered contexts if there are any.

A review is static (release notes, sources, tests against the mock servers in `dev/`). It does not replace `node dev/check-suwayomi.mjs <url>` against a real Suwayomi.

## Contexts

Where to look for components that were added since the last review:

- images in `docker-compose.yml`, `deploy/docker-compose.yml`, the three `Dockerfile`s;
- `package.json` files (`notifier/`, `folders/`, `tests/graphql/`) and `tests/requirements.txt`;
- connectors in `app/js/connectors/` (readers and collectors): a new connector means a new server to watch;
- GitHub Actions in `.github/workflows/` and the versions of the actions they use;
- external services named in the README (reverse proxies, push services).

## Review log

| Date | Components | Result |
| --- | --- | --- |
| 2026-11-13 | Suwayomi-Server v2.4.2366, Komga 1.29.2 | Calls checked: Suwayomi operations unchanged since 2.0.1727 (README), Komga endpoints present in 1.29.2 sources. Komga 1.29.0 changed the error format of `/api/v3` only (RFC 9457); Scrollarr uses `/api/v1` and `/api/v2` and reads errors by HTTP status. Suwayomi 2.3.2238 returns partial results for Manga/Chapters queries: Scrollarr treats any GraphQL `errors` as a failure, which is the same behaviour as before. No regression found. |
| 2026-12-07 | Seen: Komga 1.30.0 (4 Nov), 1.30.1 (10 Nov), 1.30.2 (not read); Suwayomi-Server: no newer stable release confirmed | **Incomplete, no verdict; state table and README claims unchanged.** The upstream repositories could not be attached, so no call was checked against server sources. Komga 1.30.0 and 1.30.1 notes list no breaking change (1.30.0 stores HTTP sessions in the database by default; 1.30.1 adds CSP headers to the API). Suwayomi pages were stored copies (releases page of 27 Oct, changelog of 29 Nov); a v2.4.2372 is mentioned by a packaging pull request that was not read. See "Open points". Repository checks passed: `check_syntax.sh`, all `unit_*.mjs`, the folders integration tests and three of the four notifier ones (`integration_notifier_detect.mjs` not run). |
| 2026-12-12 | Suwayomi-Server: build 2360 (`d10e000e`), v2.4.2366, v2.4.2372, v2.4.2373, development branch `4081b05f` (COMPAT-002) | **No regression for any tag; no code change needed.** Every HTTP route and GraphQL operation Scrollarr uses was read in the server sources at the four revisions (tables above). The "removal of the deprecated REST API" is **not in v2.4.2366**: it is commit `97e0444d` of the development branch, and it keeps the cover, page and source icon routes; the changelog line of the development branch is misfiled under 2366. v2.4.2372 is a security release (CSRF on forms, JRE, temporary files) and v2.4.2373 a launcher fix; JSON GraphQL requests are unaffected. Announced changes (user accounts, deprecated `BASIC_AUTH`, 424, `maxUpdates`) are analysed with a plan, not implemented. Found along the way: "simple login" is probably unsupported on a real server (pre-existing, see "Authentication"). Static reading only: nothing ran against a real Suwayomi. New: `tests/unit_suwayomi_routes.mjs`, 424 cases in `tests/unit_collect.mjs`. |
| 2026-12-14 | Seen: Komga 1.30.0 (4 Nov), 1.30.1 (10 Nov), 1.30.2 (23-24 Nov), 1.30.3 (8 Dec); Suwayomi-Server: no stable newer than v2.4.2373 found, preview v2.4.2512 | **Incomplete for Komga, no verdict; README claims unchanged.** The upstream repositories could not be attached (no `add_repo` in the session), release tag pages were not authorised and the Docker registry is blocked, so no Komga call was checked against 1.30.x sources. Notes read through third-party copies (whatsnew.fyi, komga-js issue 27), not on Komga's own pages: no breaking change and no REST endpoint change announced; 1.30.0 stores HTTP sessions in the database by default, 1.30.1 adds CSP headers to the API, 1.30.2 honors the session cookie properties, 1.30.3 changes session and security classes without description (seen in the komga-js diff summary). The endpoints of `readers/komga.js` are unchanged since the 1.29.2 review. Suwayomi's releases page could only be read from an old copy, so "no newer stable" rests on search results too. Contexts: nothing new. `check_syntax.sh` and all `unit_*.mjs` passed (mock servers only). |
| 2026-12-18 | Komga 1.30.0 to 1.30.3 (master `f94a737`, 11 Dec 2026, version 1.30.3) | **No regression found; no code change.** Every endpoint of `readers/komga.js` and `notifier/server.js` exists with the same method, parameters and fields (see "Komga: what Scrollarr calls"). Sessions are stored in the database (`JdbcSessionConfiguration`, 7 day timeout), the session cookie is built from `server.servlet.session.cookie.*` (`SessionConfiguration`): name `KOMGA-SESSION`, `max-age` 7 days, no path, domain, secure or SameSite set, so the Spring Session defaults apply (path `/`, `HttpOnly`, SameSite Lax per its documented default, not run). Same origin behind nginx, so the cookie works for `fetch` and `<img>`. The "CSP" headers are set on book page and resource responses only (`CommonBookController`), not on the API in general; an `<img>` ignores them. No `X-Auth-Token` use in Scrollarr. Static reading only. |
| 2026-12-21 | Suwayomi-Server, Komga, dependencies | **Nothing new to review; state table and README claims unchanged.** No stable release newer than Suwayomi-Server v2.4.2373 or Komga 1.30.3 found, on third-party release indexes and web search only: the official release pages could not be read (permission request unanswered) and `add_repo` was not available. Contexts: nothing new (`main` unchanged since 12 Dec). Node 22.24.0 (9 Dec, security release, highest severity High) and the Komga 2.0.0 announcement added to the open points. `check_syntax.sh`, all `unit_*.mjs`, `integration_folders*.mjs` and `integration_notifier*.mjs` passed on the PR 21 branch (mock servers only). |

## Open points (2026-12-07, updated 2026-12-21)

- ~~**Next Suwayomi stable** (changelog "Unreleased", preview only)~~ Analysed 2026-12-12, see "Plan for the next Suwayomi stable". Still open: the plan items 1 to 8 when that version ships, and the check of "simple login" on a real server.
- ~~**Suwayomi v2.4.2366** removed "the deprecated REST API"~~ Refuted 2026-12-12 in the sources: not in 2366, 2372 or 2373; in the development branch only, which keeps the three routes Scrollarr uses. `node dev/check-suwayomi.mjs <url>` against a real 2.4 server remains the live confirmation (it fetches a cover).
- ~~**A v2.4.2372** is mentioned~~ Read 2026-12-12: security release of 21 Nov (CSRF on forms and `BASIC_AUTH`, JRE, random temporary file URLs), and v2.4.2373 the same day (launcher). No effect on Scrollarr's JSON requests.
- **`web-push` 4.0.0** (6 Nov): ES module without a default export, so `import webpush from 'web-push'` in `notifier/server.js` would fail. `^3.6.7` and the lock file (3.6.7) keep it out; do not raise the range without changing the import.
- ~~**nginx 1.27** is affected by 2026 security advisories fixed only in newer branches.~~ Done 2026-12-12: the image moved to `nginx:1.30-alpine` (stable branch; 1.30.7, 1.30.8 and 1.30.9 of 18 Nov, 23 Nov and 9 Dec 2026 carry the security fixes, per https://nginx.org/en/CHANGES-1.30). See `docs/remediation/nginx-1.27.md`.
- **Node 22**: 22.23.5 (11 Nov) is a security release. The `node:22-alpine` tag is floating; images pick it up when rebuilt from an updated base.
- ~~**Komga 1.30.0 to 1.30.3**~~ Reviewed 2026-12-18 in the sources, see "Komga: what Scrollarr calls". Limits: the local clone is shallow (one commit), so no per-release diff, only the state of 1.30.3; no run against a real server.
- **Suwayomi preview v2.4.2512** (2026-12-14, published in `Suwayomi-Server-preview`): the number matches the development branch read at `4081b05f` (2366 + 146 commits), so it probably carries the user accounts; not verified. Whoever updates a preview build should expect plan item 1 (sign out and in again with `UI_LOGIN`).
- **Access of the weekly review**: without the upstream repositories the review cannot conclude (2026-12-07, 2026-12-14).
- **Node 22.24.0** (9 Dec 2026): security release, supersedes 22.23.5 above (https://nodejs.org/en/blog/release/v22.24.0). `node:22-alpine` is floating; whether the images of v0.12.0 (built 12 Dec) already contain it was not checked.
- **Komga 2.0.0**, announced for Q1 2027 (https://komga.org/blog/prepare-v2): deprecated APIs will be removed, Java 25, no more ARM32 image. The post names no endpoint; the tracking issue (gotson/komga#2534) was not read. Before 2.0.0, check the endpoints of `readers/komga.js` and `notifier/server.js` against it. Until then, a Komga updated automatically should stay on the `1.x` tag.
