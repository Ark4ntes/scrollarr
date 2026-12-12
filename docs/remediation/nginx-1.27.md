# Plan de remédiation : image de base `nginx:1.27-alpine`

Rédigé le 2026-12-07 (revue 2026-S50). **Appliqué le 2026-12-12** : option 1, `FROM nginx:1.30-alpine`.

Vérifié depuis sur la source officielle (https://nginx.org/en/CHANGES-1.30, consultée le 2026-12-12) : la branche stable 1.30 a reçu des correctifs de sécurité en 1.30.7 (18/11), 1.30.8 (23/11) et 1.30.9 (09/12/2026). L'existence de l'étiquette `1.30-alpine` est vérifiée par la construction de l'image dans la CI.

## Le problème

Il s'agit d'un risque de sécurité, pas d'une régression de compatibilité. Le `Dockerfile` épingle la branche 1.27, qui est dite affectée par des failles publiées en 2026 et corrigées seulement dans des branches plus récentes. Les images publiées (v0.10.0, construite le 14/11) sont antérieures aux correctifs du 18/11.

- Avis CERT-EU 2026-022 du 18/11 ([lien](https://cert.europa.eu/publications/security-advisories/2026-022/)) : cinq failles critiques dites « NGINX2Root ».
- Correctifs 1.30.7 / 1.31.9 le 18/11, puis 1.30.8 / 1.31.10 le 23/11.

## Exposition de Scrollarr, d'après `nginx/default.conf.template`

| Faille | Condition d'exploitation | Dans notre configuration |
| --- | --- | --- |
| CVE-2026-123007, 123633 | HTTP/2 actif | non (`listen 80;` seul) |
| CVE-2026-121810 | HTTP/3 (`listen ... quic`) | non |
| CVE-2026-123634 | `resolver`, `proxy_pass` à variable **et** sous-requête | `resolver` et variables présents, aucune directive de sous-requête trouvée |
| CVE-2026-113425 | proxy mail | non |
| CVE-2026-42533 | `map` avec expression régulière (conditions résumées par un tiers) | nos `map` n'en utilisent pas ; à confirmer |
| CVE-2026-42945, 9256 | certaines formes de `rewrite` | un `rewrite` avec capture sur `/notify/` ; **non exclu avec certitude** |

La liste des failles 2026 n'est pas exhaustive ici. Un proxy inverse placé devant le conteneur (DSM par exemple) est un composant distinct, non examiné.

## Niveau de certitude

- Moyen sur l'affectation de 1.27 : les plages de versions viennent de [GetPageSpeed](https://www.getpagespeed.com/nginx2root) et [Toshost](https://toshost.com/blog/nginx-security-updates-2026-all-cves-fixed-versions), des sources tierces. nginx.org n'a pas été lu.
- Moyen sur l'exposition faible : analyse statique du modèle de configuration seulement.

## Options

1. **Passer à `nginx:1.30-alpine`** (branche stable, étiquette flottante pour les correctifs). Recommandé.
2. Passer à la branche mainline 1.31 : plus de changements, sans bénéfice identifié ici.
3. Rester en 1.27 : pas de changement, mais plus de correctifs.

## Correctif recommandé

1. Vérifier sur nginx.org la version corrigée et sur Docker Hub l'existence de l'étiquette.
2. Dans `Dockerfile` : `FROM nginx:1.30-alpine`.
3. Mettre à jour le commentaire de `nginx/default.conf.template` qui cite la 1.27 (les en-têtes répétés peuvent rester).
4. Mettre à jour le tableau de `docs/COMPAT-WATCH.md`.
5. Publier une version pour reconstruire les images (décision du mainteneur).

## Tests à lancer

- La CI de la pull request (construction des images).
- `python3 tests/nginx_headers.py`
- `tests/container_perms.sh` et `tests/container_hardening.sh main` puis `proxy`.
- Vérifier la version dans l'image construite : `docker run --rm --entrypoint nginx <image> -v`.

## Retour arrière

Revenir au commit précédent du `Dockerfile`. Sur une installation, fixer `SCROLLARR_VERSION=0.10.0` avec `deploy/docker-compose.yml`.

## Effort

Environ une heure, tests et publication compris (estimation).
