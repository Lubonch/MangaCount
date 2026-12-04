# Proposal: Recomendaciones locales low-end con datos de AniList y disponibilidad editorial

## Problem

Los issues **#141** y **#142** piden lo mismo (son duplicados): un sistema de recomendaciones local
y liviano para equipos low-end, con datos de AniList (tags, géneros, puntuaciones) y scraping de
catálogos de editoriales para saber qué está disponible.

Hoy MangaCount ya recomienda, pero con dos limitaciones:

- La fuente principal consulta el grafo `Media.recommendations` de AniList **en vivo** por cada
  semilla (hasta 12 semillas, concurrencia 3): depende de la red y del rate limit (~90 req/min).
- El motor local solo conoce un catálogo fijo de 26 títulos (`shared/recommendations/catalog.json`),
  sin scores, sin tags completos y **sin disponibilidad** por editorial.

No existe un índice local con el universo amplio de AniList ni datos de stock. Tampoco hay código
Python en el repo: la app es Electron/Node + SQLite (`better-sqlite3`) y se empaqueta con
`electron-builder`.

## Proposed change

Construir un **dataset local versionado** a partir de AniList y de catálogos de editoriales, y un
motor de similitud en **JavaScript puro** que lo consuma sin red, sin GPU y con memoria acotada.

- **ETL offline en Python** (solo desarrollo, no se empaqueta ni se ejecuta en runtime):
  - ingesta GraphQL de AniList con paginación, reintentos, caché y respeto del rate limit;
  - normalización de títulos y tags, vocabulario + IDF y vectores L2-normalizados;
  - scrapers de disponibilidad por editorial, detrás de adaptadores y con `source`/`fetchedAt`;
  - exportación de un dataset compacto (JSON gzip o SQLite read-only) con versión y checksum.
- **Dataset en el bundle** (`shared/recommendations/dataset/`), incluido en `build.files` y validado
  por un test de empaquetado.
- **Motor runtime en JS** (`electron/main/services/local-recommendations.js`): vector de gustos del
  perfil a partir de sus obras (vínculo `MangaExternalRef` cuando exista) y similitud de coseno
  contra el dataset; filtros de owned/descartado/ya visto/+18 y tope de memoria.
- **Disponibilidad editorial**: cada candidata puede llevar `{ publisher, country, available, url,
  fetchedAt }`. La recomendación **no depende** de ese dato: si falta o está viejo, se muestra sin
  badge. La UI indica la editorial y la fecha del dato.
- **Integración sin romper lo actual**: `recommendation:get` usa el dataset local como fuente
  principal cuando está disponible y cae al grafo de AniList (y luego al motor local) si el dataset
  no existe o no alcanza. Se conservan feedback ("No viable", "Ya lo tengo"), memoria de "ya visto",
  relleno a `limit` y el refresco.
- **Settings**: `recommendations.source` (`auto` | `local` | `anilist`) y filtro opcional
  "solo disponibles". Default `auto`, sin cambios para el usuario.

## Scope

In scope:

- `tools/recommendations-etl/` (Python + `requirements.txt` + tests): ingest AniList y adaptadores de
  disponibilidad.
- Formato y validación del dataset local (versión, checksum, esquema) y su inclusión en el bundle.
- Servicio `local-recommendations.js` en JS puro y su integración en `recommendation:get`.
- Campos de disponibilidad en la respuesta y su visualización en `RecommendationModal`.
- Preferencia `recommendations.source` y filtro "solo disponibles" (default desactivado).
- Tests de ETL (transformaciones), del motor JS (scoring, filtros, fallback) y de empaquetado.
- Docs (`docs/desktop.md`, README) y spec de `recomendaciones`.

Out of scope:

- Entrenar modelos de lenguaje o usar embeddings neuronales/GPU. La similitud es coseno sobre
  vectores de tags/géneros IDF, determinística y barata.
- Ejecutar Python dentro de la app o empaquetar un intérprete Python.
- Scraping en tiempo real desde la app: los scrapers corren en el ETL; la app solo lee el dataset.
- Garantizar stock exacto: la disponibilidad es informativa y puede estar desactualizada.
- Cambiar el modelo de feedback, el esquema de usuario (`SCHEMA_VERSION`) o la UI de colección.

## Risks

- **ToS/robots de las editoriales**: scrapear puede violar términos o romperse por cambios de HTML.
  Mitigación: adaptadores aislados, revisión caso por caso, `source`/`fetchedAt`, límite de
  frecuencia, y la app funciona sin disponibilidad.
- **Dataset grande** (miles de obras con tags): impacto en bundle y RAM. Mitigación: tope de obras
  (p. ej. top 10k por popularidad), tags podados por rank, gzip y carga lazy con caché.
- **Datos desactualizados**: AniList y stock cambian. Mitigación: versión + fecha en el dataset,
  badge con `fetchedAt`, y refresco periódico del ETL como paso de release.
- **Duplicar el recomendador actual**: dos motores pueden divergir. Mitigación: el dataset local se
  usa como fuente principal y el grafo de AniList queda como fallback explícito, con una sola
  capa de filtros/feedback compartida.
- **Rate limit / fallos de AniList en el ETL**: Mitigación: backoff, caché de respuestas crudas y
  reanudación por página.
- **Legalidad/atribución de datos**: Mitigación: guardar `source` y respetar las condiciones de
  AniList; documentar el origen.
- **Issues duplicados**: #141 y #142 describen el mismo pedido. Mitigación: un único change los
  cubre; cerrar uno como duplicado del otro.
