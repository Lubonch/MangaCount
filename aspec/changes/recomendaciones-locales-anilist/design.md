# Design: Recomendaciones locales low-end con datos de AniList y disponibilidad editorial

## Approach

Separar **ingesta** (offline, Python, puede ser lenta y frágil) de **consumo** (runtime Electron,
JS puro, sin red y con memoria acotada). El ETL produce un dataset inmutable y versionado; la app lo
lee como un asset más y lo combina con el estado del perfil. El grafo de AniList en vivo queda como
fallback, no como camino principal.

1. **ETL Python** (`tools/recommendations-etl/`), solo dev/CI:
   - `fetch_anilist.py`: GraphQL paginado (`Page.media(type: MANGA, sort: POPULARITY_DESC)`),
     backoff, caché cruda por página y tope configurable de obras.
   - `build_features.py`: normaliza tags/géneros/demografía, calcula IDF del corpus y vectores
     L2-normalizados; poda tags por `rank` y por frecuencia.
   - `availability/<publisher>.py`: un adaptador por editorial; devuelve
     `{ title, url, available, price?, fetchedAt }`. Sin scraping dentro del runtime.
   - `build_dataset.py`: join por título normalizado/ExternalId, valida el esquema, escribe
     `dataset.json.gz` + `manifest.json` (versión, fecha, checksum, cantidad de obras).
2. **Dataset** en `shared/recommendations/dataset/`: estructura estable y testeable, incluida en
   `build.files`. Si el dataset falta o es inválido, la app sigue funcionando con el flujo actual.
3. **Motor JS** (`electron/main/services/local-recommendations.js`):
   - carga lazy del dataset y caché por proceso (una sola copia en memoria);
   - vector del perfil: suma ponderada de tags/géneros/demografía de las obras owned (con
     `MangaExternalRef` para resolver el id de AniList; fallback a tokens del motor local);
   - score = coseno(perfil, candidata) + bonus de popularidad acotado;
   - filtros compartidos: owned, `RecommendationDismissal`, `RecommendationSeen` (TTL), +18 y
     `availability` si el usuario pidió "solo disponibles";
   - devuelve el mismo shape que `recommendation:get` (`items`, `blockedByImportCount`,
     `inference`) más `availability` por ítem.
4. **Integración**: `recommendation:get` resuelve `source` (`auto` por defecto): intenta local; si no
   hay dataset o quedan menos de `limit`, completa con AniList y luego con el motor local. No se
   duplican filtros ni feedback: la capa que arma la respuesta sigue siendo una sola.
5. **UI/Settings**: badge de editorial/fecha en `RecommendationModal`; `recommendations.source` y
   `recommendations.onlyAvailable` en Settings; i18n ES/EN con paridad.

## Architecture

```text
tools/recommendations-etl/            # solo dev/CI, NO se empaqueta
├── fetch_anilist.py                  # GraphQL + paginación + caché + backoff
├── build_features.py                 # tags → vocabulario/IDF → vectores L2
├── availability/<publisher>.py       # adaptadores de stock (uno por editorial)
├── build_dataset.py                  # join + validación + manifest/checksum
├── requirements.txt
└── tests/                            # transformaciones y adaptadores (fixtures)

shared/recommendations/dataset/
├── dataset.json.gz                   # obras + vectores + popularidad
└── manifest.json                     # versión, generatedAt, checksum, count

electron/main/services/
├── local-recommendations.js          # carga lazy + coseno + filtros + availability
├── recommendations.js                # orquesta local → anilist → local-catalog
└── anilist-recommendations.js        # fallback actual (sin cambios de contrato)

electron/main/ipc/handlers.js         # recommendation:get / config-get / config-set
mangacount.client/src/components/RecommendationModal.jsx  # badge disponibilidad
```

## Formato del dataset (borrador)

```json
{
  "version": 1,
  "generatedAt": "2026-10-21T00:00:00Z",
  "anilistSnapshot": "2026-10-20",
  "items": [
    {
      "id": 30002,
      "title": "Berserk",
      "titles": ["Berserk"],
      "genres": ["Action", "Horror"],
      "tags": { "Dark Fantasy": 95, "Gore": 88 },
      "demographic": "Seinen",
      "popularity": 250000,
      "volumes": 41,
      "isAdult": false,
      "vector": [0.12, -0.03, 0.44]
    }
  ],
  "vocabulary": ["Action", "Dark Fantasy", "..."],
  "availability": [
    { "id": 30002, "publisher": "Panini", "country": "Argentina", "available": true,
      "url": "https://...", "fetchedAt": "2026-10-20T12:00:00Z" }
  ]
}
```

`vector` es opcional en el JSON si se prefiere reconstruirlo desde `tags` (menos bytes, más CPU).
El manifest permite rechazar un dataset incompatible sin romper la app.

## Flujo de recomendación

```text
recommendation:get(profileId, limit, source)
  → cargar dataset (lazy, cacheado)
  → vector del perfil (owned vía MangaExternalRef + tags)
  → top-K por coseno + popularidad
  → filtrar owned / dismissed / seen / +18 / onlyAvailable
  → si faltan ítems: completar con AniList en vivo
  → si aún faltan: motor local actual (catalog.json)
  → respuesta con items + availability + inference
```

## Decisiones

- **Python solo en el ETL**: el issue lo pide para la ingesta, pero la app no puede depender de un
  intérprete Python en runtime ni de paquetes como NumPy para arrancar. El motor de similitud se
  implementa en JS (producto punto + normas) y se testea con Node.
- **Coseno sobre tags IDF, no embeddings neuronales**: cumple "low-end" y es explicable; los tags de
  AniList con `rank` ya aportan la semántica que el catálogo fijo no tenía.
- **Dataset como asset inmutable**: no se escribe en la DB del usuario ni cambia `SCHEMA_VERSION`;
  se versiona y se incluye en el bundle.
- **Disponibilidad informativa y opcional**: nunca bloquea una recomendación; el badge muestra la
  fuente y la fecha.

## Validation

- ETL: tests de normalización, IDF/coseno y adaptadores con fixtures HTML (sin red).
- Runtime: tests de scoring, filtros (owned/dismissed/seen/+18), `onlyAvailable`, dataset inválido y
  fallback a AniList/local.
- Empaquetado: `electron/packaging.test.js` debe verificar que el dataset esté en `build.files`.
- Gates del repo: `npm test`, `npm run test:renderer:coverage`, `npm run lint:renderer`,
  `npm run build:renderer`, build AppImage + `npm run smoke:package`.
- Verificación funcional: perfil con colección → recomendaciones sin red usando el dataset; luego
  desconectar el dataset para comprobar el fallback.
