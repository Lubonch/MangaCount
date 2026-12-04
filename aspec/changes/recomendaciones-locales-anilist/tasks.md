# Tasks: Recomendaciones locales low-end con datos de AniList y disponibilidad editorial

Cubre los issues #141 y #142 (duplicados).

## 1. Decisiones y preparación

- [ ] Confirmar el tope de obras del dataset (propuesto: top 10k por popularidad) y el formato
      (`dataset.json.gz` vs SQLite read-only).
- [ ] Revisar ToS/robots de las editoriales objetivo y acordar la lista inicial de adaptadores
      (propuesto: Ivrea, Ovni, Panini Argentina/España).
- [ ] Crear `tools/recommendations-etl/` con `requirements.txt`, README de uso y fixtures de prueba.

## 2. ETL AniList (Python)

- [ ] `fetch_anilist.py`: GraphQL paginado, backoff, caché cruda por página y reanudación.
- [ ] `build_features.py`: normalización de tags/géneros/demografía, IDF y vectores L2.
- [ ] `build_dataset.py`: join, poda de tags, manifest (versión, fecha, checksum, count) y salida
      gzip determinística.
- [ ] Tests de transformaciones (sin red) con fixtures.

## 3. Disponibilidad editorial (Python)

- [ ] Un adaptador por editorial con contrato común `{title, url, available, price, fetchedAt}`.
- [ ] Límite de frecuencia, user-agent identificable y manejo de errores/cambios de HTML.
- [ ] Normalización de títulos para el join con AniList y reporte de no-matcheados.
- [ ] Tests de adaptadores con fixtures HTML.

## 4. Dataset y empaquetado

- [ ] Versionar `shared/recommendations/dataset/dataset.json.gz` + `manifest.json`.
- [ ] Agregar el dataset a `build.files` y al test `electron/packaging.test.js`.
- [ ] Validación de esquema/checksum al cargar; dataset inválido o ausente → fallback sin error.

## 5. Motor runtime (JS)

- [ ] `electron/main/services/local-recommendations.js`: carga lazy + caché, vector del perfil
      (owned vía `MangaExternalRef` + tags), coseno y bonus de popularidad.
- [ ] Filtros compartidos: owned, `RecommendationDismissal`, `RecommendationSeen`, +18,
      `onlyAvailable`.
- [ ] `recommendation:get` con `source` (`auto|local|anilist`) y relleno local → AniList → catálogo.
- [ ] Tests de scoring, filtros, dataset inválido y fallback.

## 6. UI, Settings e i18n

- [ ] Badge de disponibilidad (editorial + `fetchedAt`) en `RecommendationModal`.
- [ ] Preferencias `recommendations.source` y `recommendations.onlyAvailable` (default `auto`/off).
- [ ] Claves i18n ES/EN con paridad y tests.
- [ ] Tests de renderer para el badge y los toggles.

## 7. Documentación y release

- [ ] Actualizar `docs/desktop.md` y README (origen de datos, frecuencia de refresco, limitaciones).
- [ ] Sincronizar `aspec/specs/recomendaciones/spec.md` y archivar el change.
- [ ] Correr los gates del AGENTS.md y el smoke del AppImage antes de release.
