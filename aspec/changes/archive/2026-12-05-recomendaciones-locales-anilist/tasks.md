# Tasks: Recomendaciones locales low-end con datos de AniList

Cubre el issue **#141**. Su duplicado **#142** ya está cerrado como no planificado. Este change se
implementa en fases: la fase 0 (artefactos aspec) y la fase 1 (ETL + dataset) en un worker; el motor
runtime y la UI en workers posteriores. El scraping de disponibilidad editorial va en el change
futuro `disponibilidad-editorial`.

## 1. Decisiones y preparación (fase 0)

- [x] Fijar el formato: **JSON gzip con vectores sparse** (mapa `tag→peso` + IDF precalculado),
      nunca arrays densos; justificar JSON.gz frente a SQLite en el proposal.
- [x] Fijar el tope de obras del dataset: default **top 5000** por popularidad (tope de 5000 entradas por walk de `Page` de AniList; 10k requeriría particionar consultas).
- [x] Fijar el vocabulario de tags podado: **1–2k** términos (default 1500).
- [x] Mover el scraping de disponibilidad editorial a un change futuro; dejarlo informativo/opcional
      y no bloqueante.
- [x] Crear `tools/recommendations/` con `requirements.txt`, README de uso y fixtures de prueba.

## 2. ETL AniList (Python, fase 1)

- [x] `fetch_anilist.py`: GraphQL `Page(perPage: 50)`, paginación, backoff/retry, caché cruda por
      página y reanudación.
- [x] `build_features.py`: normalización de tags/géneros/demografía, IDF precalculado, vocabulario
      podado y vectores sparse L2-normalizados.
- [x] `build_dataset.py`: top-N, poda de vocabulario, manifest (versión, fecha, topN, vocabSize,
      count, checksum SHA-256) y salida `.json.gz` determinística.
- [x] Tests de transformaciones (sin red) con fixtures y test de tamaño máximo del dataset fixture.
- [x] Job de CI `recommendations-etl` (Python 3.12 pinneado) con tests y smoke de build desde
      fixtures.

## 3. Dataset y empaquetado (fase 1)

- [x] Versionar `shared/recommendations/dataset/dataset.json.gz` + `manifest.json`.
- [x] Verificar que el dataset cae bajo `build.files` (`shared/**/*`) y en
      `electron/packaging.test.js`.
- [x] Validación de esquema/checksum al cargar; dataset inválido o ausente → fallback sin error.

## 4. Motor runtime (JS, fase 2)

- [x] `electron/main/services/local-recommendations.js`: carga lazy del `.json.gz` (zlib de Node) + caché,
      vector del perfil (owned vía `MangaExternalRef` + tags), coseno y bonus de popularidad.
- [x] Filtros compartidos: owned, `RecommendationDismissal`, `RecommendationSeen`, +18.
- [x] `recommendation:get` con `source` (`auto|local|anilist`) y relleno local → AniList → catálogo.
- [x] Tests de scoring, filtros, dataset inválido y fallback.

## 5. UI, Settings e i18n (fase 4)

- [x] Preferencia `recommendations.source` (`auto`/`local`/`anilist`) en datos/config (UI pendiente).
- [ ] Claves i18n ES/EN con paridad y tests.
- [ ] Tests de renderer para los toggles.

## 6. Disponibilidad editorial (change futuro `disponibilidad-editorial`)

- [ ] Scraping por editorial con contrato común `{title, url, available, price, fetchedAt}`.
- [ ] Badge informativo (editorial + `fetchedAt`) en `RecommendationModal`.
- [ ] Filtro opcional "solo disponibles" (default desactivado), sin bloquear recomendaciones.

## 7. Documentación y release

- [ ] Actualizar `docs/desktop.md` y README (origen de datos, frecuencia de refresco, limitaciones).
- [ ] Sincronizar `aspec/specs/recomendaciones/spec.md` con el delta de este change, y archivar el
      change en `aspec/changes/archive/` con el prefijo de fecha
      (`aspec/changes/archive/AAAA-MM-DD-recomendaciones-locales-anilist/`).
- [ ] Correr los gates del AGENTS.md y el smoke del AppImage antes de release.
