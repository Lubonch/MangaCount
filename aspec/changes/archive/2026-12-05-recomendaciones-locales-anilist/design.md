# Design: Recomendaciones locales low-end con datos de AniList

## Approach

Separar **ingesta** (offline, Python, puede ser lenta y frágil) de **consumo** (runtime Electron,
JS puro, sin red y con memoria acotada). El ETL produce un dataset inmutable, versionado y comprimido;
la app lo lee como un asset más y lo combina con el estado del perfil. El grafo de AniList en vivo
queda como fallback, no como camino principal.

1. **ETL Python** (`tools/recommendations/`), solo dev/CI:
   - `fetch_anilist.py`: GraphQL paginado (`Page(perPage: 50, media(type: MANGA,
     sort: POPULARITY_DESC))`), backoff/retry, caché cruda por página en disco y reanudación.
     Extrae ids, títulos, tags con `rank`, géneros, demografía, popularidad, volúmenes y `isAdult`.
   - `build_features.py`: normaliza tags/géneros/demografía, calcula el **IDF del corpus** una sola
     vez, poda el vocabulario a 1–2k términos y arma **vectores sparse L2-normalizados**.
   - `build_dataset.py`: aplica el top-N por popularidad (default 5000, tope de un walk de
     `Page` de AniList), escribe
     `dataset.json.gz` (determinístico) + `manifest.json` con versión, fecha, top-N, vocabulario,
     count y checksum SHA-256.
   - El scraping de disponibilidad editorial **no** vive aquí: se difiere al change futuro
     `disponibilidad-editorial`.
2. **Dataset** en `shared/recommendations/dataset/`: estructura estable y testeable, incluida en
   `build.files` (cae bajo `shared/**/*`). Si el dataset falta o es inválido, la app sigue
   funcionando con el flujo actual.
3. **Motor JS** (`electron/main/services/local-recommendations.js`, fase 2):
   - carga lazy del `.json.gz` (inflado con `fflate`, ya dependencia) y caché por proceso;
   - vector del perfil: suma ponderada de tags/géneros/demografía de las obras owned (con
     `MangaExternalRef` para resolver el id de AniList; fallback a tokens del motor local);
   - score = coseno(perfil, candidata) + bonus de popularidad acotado;
   - filtros compartidos: owned, `RecommendationDismissal`, `RecommendationSeen` (TTL), +18;
   - devuelve el mismo shape que `recommendation:get` (`items`, `blockedByImportCount`, `inference`).
4. **Integración**: `recommendation:get` resuelve `source` (`auto` por defecto): intenta local; si no
   hay dataset o quedan menos de `limit`, completa con AniList y luego con el motor local. No se
   duplican filtros ni feedback: la capa que arma la respuesta sigue siendo una sola.
5. **UI/Settings (fase 2)**: `recommendations.source` en Settings; i18n ES/EN con paridad. La
   disponibilidad editorial y su badge quedan para el change futuro.

## Architecture

```text
tools/recommendations/                 # solo dev/CI, NO se empaqueta
├── fetch_anilist.py                   # GraphQL + paginación + caché + backoff + reanudación
├── build_features.py                  # tags → vocabulario/IDF → vectores sparse L2
├── build_dataset.py                   # top-N + poda + gzip determinístico + manifest/checksum
├── requirements.txt
├── README.md
└── tests/                             # transformaciones y fixtures (sin red)

shared/recommendations/dataset/
├── dataset.json.gz                    # obras + vectores sparse + IDF + vocabulario
└── manifest.json                      # versión, generatedAt, topN, vocabSize, count, sha256

electron/main/services/
├── local-recommendations.js           # carga lazy + coseno + filtros (fase 2)
├── recommendations.js                 # orquesta local → anilist → local-catalog (fase 2)
└── anilist-recommendations.js         # fallback actual (sin cambios de contrato)
```

## Formato del dataset

Dos archivos: `dataset.json.gz` (contenido, comprimido) y `manifest.json` (metadatos y checksum).

```json
{
  "version": 1,
  "generatedAt": "2026-12-04T00:00:00Z",
  "anilistSnapshot": "2026-12-03",
  "config": { "topN": 5000, "tagVocabSize": 1500 },
  "vocabulary": ["Action", "Dark Fantasy", "Horror", "..."],
  "idf": [0.83, 1.42, 1.10, "..."],
  "items": [
    {
      "id": 30002,
      "title": "Berserk",
      "titles": ["Berserk"],
      "genres": ["Action", "Horror"],
      "demographic": "Seinen",
      "popularity": 250000,
      "volumes": 41,
      "isAdult": false,
      "vector": { "0": 0.312, "1": 0.540, "2": 0.201 }
    }
  ]
}
```

- `vocabulary` e `idf` están alineados por posición: `idf[i]` es el IDF del término
  `vocabulary[i]`.
- `items[].vector` es un **mapa sparse** `{ "<índice de vocabulario>": peso }` con solo los términos
  no nulos, ya L2-normalizado. **Nunca** se serializa un array denso de floats.
- Los tags crudos con `rank` no se guardan en el dataset: el peso ya está en el vector.
- `isAdult` se conserva para el filtro +18 en runtime.

`manifest.json`:

```json
{
  "version": 1,
  "generatedAt": "2026-12-04T00:00:00Z",
  "anilistSnapshot": "2026-12-03",
  "topN": 5000,
  "vocabSize": 1500,
  "count": 5000,
  "sha256": "<hash de dataset.json.gz>"
}
```

El manifest permite rechazar un dataset incompatible o corrupto sin romper la app.

## Representación sparse e IDF

- El vocabulario se poda a los términos más frecuentes/pesados (1–2k) **antes** de calcular IDF.
- Para cada obra: `tf = peso(tag)` (rank de AniList normalizado a 0–1), `w = tf * idf[term]`,
  y luego se normaliza el vector a norma L2 = 1.
- Solo se emiten las entradas con `w > 0`; el resto se omite (sparse).
- Esto mantiene el `.json.gz` chico y el coseno en O(nnz) por candidata, apto para low-end.

## Flujo de recomendación (fase 2)

```text
recommendation:get(profileId, limit, source)
  → cargar dataset (lazy, cacheado)
  → vector del perfil (owned vía MangaExternalRef + tags)
  → top-K por coseno + popularidad
  → filtrar owned / dismissed / seen / +18
  → si faltan ítems: completar con AniList en vivo
  → si aún faltan: motor local actual (catalog.json)
  → respuesta con items + inference
```

## Decisiones

- **Python solo en el ETL**: el issue lo pide para la ingesta, pero la app no puede depender de un
  intérprete Python en runtime ni de paquetes como NumPy para arrancar. El motor de similitud se
  implementa en JS (producto punto + normas) y se testea con Node.
- **JSON.gz sparse en lugar de SQLite**: el dataset es de solo lectura, inmutable y se versiona como
  asset. SQLite no aporta consultas y sí un motor embebido; el JSON gzip sparse pesa menos, no
  requiere módulo nativo y cae bajo `shared/**/*`. Es una desviación consciente del requisito
  "Persistencia: SQLite" del issue #141.
- **Coseno sobre tags IDF, no embeddings neuronales**: cumple "low-end" y es explicable; los tags de
  AniList con `rank` ya aportan la semántica que el catálogo fijo no tenía.
- **Dataset como asset inmutable**: no se escribe en la DB del usuario ni cambia `SCHEMA_VERSION`;
  se versiona y se incluye en el bundle.
- **Disponibilidad editorial fuera de alcance**: se difiere al change `disponibilidad-editorial` y,
  cuando exista, será informativa/opcional y nunca bloqueará una recomendación.

## Validation

- ETL: tests de normalización, IDF, sparse y poda con fixtures (sin red); test que falla si el
  dataset de fixture excede el tamaño máximo.
- Runtime (fase 2): tests de scoring, filtros (owned/dismissed/seen/+18), dataset inválido y
  fallback a AniList/local.
- Empaquetado: `electron/packaging.test.js` debe verificar que el dataset esté en `build.files`.
- Gates del repo: `npm test`, `npm run test:renderer:coverage`, `npm run lint:renderer`,
  `npm run build:renderer`, build AppImage + `npm run smoke:package`.
- Verificación funcional (fase 2): perfil con colección → recomendaciones sin red usando el dataset;
  luego desconectar el dataset para comprobar el fallback.
