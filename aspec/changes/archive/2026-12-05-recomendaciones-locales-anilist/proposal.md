# Proposal: Recomendaciones locales low-end con datos de AniList

## Problem

El issue **#141** pide un sistema de recomendaciones local y liviano para equipos low-end, con datos
de AniList (tags, géneros, puntuaciones) y disponibilidad editorial. Su duplicado **#142** ya fue
**cerrado como no planificado**, así que este change cubre únicamente #141.

Hoy MangaCount ya recomienda, pero con dos limitaciones:

- La fuente principal consulta el grafo `Media.recommendations` de AniList **en vivo** por cada
  semilla (hasta 12 semillas, concurrencia 3): depende de la red y del rate limit (~90 req/min).
- El motor local solo conoce un catálogo fijo de 26 títulos (`shared/recommendations/catalog.json`),
  sin scores, sin tags completos y sin un universo amplio de obras.

No existe un índice local con el universo amplio de AniList. Tampoco hay código Python en el repo:
la app es Electron/Node + SQLite (`better-sqlite3`) y se empaqueta con `electron-builder`.

## Proposed change

Construir un **dataset local versionado** a partir de AniList y un motor de similitud en
**JavaScript puro** que lo consuma sin red, sin GPU y con memoria acotada.

- **ETL offline en Python** (solo desarrollo/CI, no se empaqueta ni se ejecuta en runtime):
  - ingesta GraphQL de AniList (`Page`, `perPage: 50`) con paginación, reintentos/backoff, caché
    cruda en disco y reanudación por página;
  - normalización de títulos, tags, géneros y demografías, cálculo de **IDF precalculado** y
    **vectores sparse L2-normalizados**;
  - poda de vocabulario de tags (1–2k términos) y tope de obras por popularidad (default 5000, el máximo que permite un único walk de `Page` de AniList; 10k requeriría particionar consultas);
  - exportación de un **`.json.gz` con vectores sparse** más un `manifest.json` con versión, fecha,
    top-N, tamaño de vocabulario y checksum.
- **Formato del dataset: JSON gzip con vectores sparse**, no SQLite. Justificación de la desviación
  del issue #141 (que sugería SQLite):
  - el dataset es **inmutable y de solo lectura** en runtime; no necesita consultas ni transacciones,
    así que SQLite no aporta nada y suma un motor embebido;
  - evita depender de un módulo nativo (`better-sqlite3`) para un asset de datos y mantiene el
    runtime en JS puro;
  - un `.json.gz` con vectores sparse e IDF precalculado pesa menos que una base SQLite equivalente
    y se descomprime/carga una sola vez en el proceso main;
  - cae naturalmente bajo `shared/**/*` del `build.files` existente, sin cambios de empaquetado.
- **Dataset en el bundle** (`shared/recommendations/dataset/`), incluido en `build.files` y validado
  por un test de empaquetado.
- **Motor runtime en JS** (`electron/main/services/local-recommendations.js`, fase 2+): vector de
  gustos del perfil a partir de sus obras (vínculo `MangaExternalRef` cuando exista) y similitud de
  coseno contra el dataset; filtros de owned/descartado/ya visto/+18.
- **Disponibilidad editorial: fuera de alcance de este change.** El scraping de catálogos de
  editoriales se hará en un **change futuro** (`disponibilidad-editorial`). Si el dataset llegara a
  traer datos de disponibilidad, son **informativos y opcionales**: nunca bloquean una recomendación
  y su ausencia solo implica no mostrar badge.
- **Integración sin romper lo actual**: `recommendation:get` usa el dataset local como fuente
  principal cuando está disponible y cae al grafo de AniList (y luego al motor local) si el dataset
  no existe o no alcanza. Se conservan feedback ("No viable", "Ya lo tengo"), memoria de "ya visto",
  relleno a `limit` y el refresco.
- **Settings**: `recommendations.source` (`auto` | `local` | `anilist`). Default `auto`, sin cambios
  para el usuario. El filtro "solo disponibles" queda para el change de disponibilidad.

## Scope

In scope:

- `tools/recommendations/` (Python + `requirements.txt` + tests): ingesta AniList, features IDF,
  armado/validación del dataset.
- Formato y validación del dataset local (versión, checksum, esquema, top-N, vocabulario) y su
  inclusión en el bundle.
- Dataset inicial bajo `shared/recommendations/dataset/` y su test de tamaño.
- Job de CI para los tests Python.
- Fase 2+ (motor JS, integración en `recommendation:get`, UI y settings) forma parte de este change
  pero se implementa en workers posteriores.

Out of scope:

- **Scraping de disponibilidad editorial**: se difiere a un change futuro
  (`disponibilidad-editorial`). Este change no scrapea editoriales ni agrega el filtro "solo
  disponibles".
- Entrenar modelos de lenguaje o usar embeddings neuronales/GPU. La similitud es coseno sobre
  vectores de tags/géneros IDF, determinística y barata.
- Ejecutar Python dentro de la app o empaquetar un intérprete Python o el ETL.
- Garantizar stock exacto: la disponibilidad, cuando exista, es informativa y puede estar
  desactualizada.
- Cambiar el modelo de feedback, el esquema de usuario (`SCHEMA_VERSION`) o la UI de colección.

## Risks

- **Dataset grande** (miles de obras con tags): impacto en bundle y RAM. Mitigación: top-N de obras
  (default 5000 por popularidad), vocabulario de tags podado a 1–2k, vectores sparse
  (nunca arrays densos), IDF precalculado, gzip y carga lazy con caché.
- **Datos desactualizados**: AniList cambia. Mitigación: versión + fecha en el dataset y refresco
  periódico del ETL como paso de release.
- **Duplicar el recomendador actual**: dos motores pueden divergir. Mitigación: el dataset local se
  usa como fuente principal y el grafo de AniList queda como fallback explícito, con una sola
  capa de filtros/feedback compartida.
- **Rate limit / fallos de AniList en el ETL**: Mitigación: backoff, caché de respuestas crudas y
  reanudación por página.
- **Legalidad/atribución de datos**: Mitigación: guardar el origen (`source`) y respetar las
  condiciones de AniList; documentar el origen.
- **Desviación del issue (SQLite → JSON.gz sparse)**: Mitigación: justificada arriba y revalidada
  por un test de tamaño y por el test de empaquetado.
