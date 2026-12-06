# Design: Disponibilidad editorial (informativa y opcional)

## Approach

Separar **obtención** (offline, frágil y sujeta a ToS) de **consumo** (runtime Electron, JS puro, sin
red). La obtención produce un artefacto inmutable y versionado —igual que el dataset de AniList— y la
app lo lee como un asset más. La disponibilidad es **informativa y opcional**: si falta o es inválida,
la recomendación sigue funcionando sin badge.

El análisis de ToS (`docs/disponibilidad-editorial-tos.md`) condiciona el diseño:

- **Ovni Press (retail)** es la única candidata técnica para scraping acotado (robots permisivo,
  sitemap y JSON-LD de `availability`/`price`), pero **requiere permiso escrito**.
- **Ivrea** no publica stock ni ToS, y **Panini (AR/ES)** prohíben la reproducción en sus ToS → se
  cubren con **carga manual/curada**, sin scraper.

Por eso el change nace con **dos clases de adaptador**: `scrape` (solo fuentes con permiso) y `manual`
(siempre disponible). Ambos emiten el mismo contrato.

1. **Contrato común de disponibilidad** (`shared/availability/`):
   ```json
   {
     "source": "ovni",
     "externalId": "attack-on-titan-vol-02",
     "editorial": "Ovni Press",
     "title": "Attack on Titan Vol. 2",
     "normalizedTitle": "attack on titan",
     "available": true,
     "price": 25000,
     "currency": "ARS",
     "url": "https://www.ovnipress.net/productos/attack-on-titan-vol-02",
     "fetchedAt": "2026-12-05T00:00:00Z"
   }
   ```
   Reglas: `source`, `externalId`, `title`, `normalizedTitle`, `available`, `fetchedAt` obligatorios.
   `available` solo es `true`/`false` cuando la fuente lo afirma; si no hay ítem, es **"sin dato"** (no
   `false`). `price`/`currency`/`url` son opcionales.
2. **ETL offline** (`tools/availability/`), solo dev/CI:
   - **Node ESM**, sin dependencias nuevas: `undici` (ya es dependencia) para HTTP y `node:zlib` para
     gzip. Se eligió Node sobre Python porque (a) el consumidor es JS y comparte
     `shared/recommendations/normalize.js`, evitando que la normalización de títulos divergiera; (b)
     `undici` ya está en `dependencies`, así que no se agregan paquetes; y (c) parsear JSON-LD no
     necesita DOM ni parser de HTML.
   - Cada adaptador vive en su propio archivo bajo `tools/availability/adapters/` y exporta
     `fetchAvailability({ now }) => items[]` con el contrato anterior.
   - Parseo de datos estructurados (`schema.org/Product` JSON-LD) cuando exista; si no, se trata como
     fuente manual. Rate limit bajo, User-Agent identificable y **solo** rutas permitidas por
     `robots.txt`.
   - Escribe `shared/availability/dataset.json.gz` determinístico + `manifest.json` con versión,
     `generatedAt`, editoriales, count y SHA-256, más un `unmatched-report.json` (títulos del catálogo
     sin match) que **no** se empaqueta.
3. **Fuente manual/curada** (`shared/availability/manual.json` legible y editable): mismos campos,
   `source: "manual"`. Es la vía para Ivrea y Panini y para completar lo que el scraping no cubra. El
   ETL la fusiona con los adaptadores `scrape`; ante colisión gana el dato más reciente por `fetchedAt`.
   La fuente manual puede omitir `source`/`externalId`: el builder completa `source: "manual"` y deriva
   un `externalId` estable para que el **artefacto** cumpla el contrato estricto (`source` y
   `externalId` obligatorios).
4. **Runtime (fase posterior de este change)**:
   - `electron/main/services/availability.js`: carga lazy del `.json.gz` (zlib de Node, ya usado en
     `local-recommendations.js`), valida manifest/checksum y expone `lookup(item)`.
   - Join: por `externalId` del origen cuando el mapeo exista; si no, por `normalizedTitle`
     (`shared/recommendations/normalize.js`) y editorial. Los ítems de recomendación llevan
     `externalId` (AniList) y `title`; la disponibilidad se adjunta como campo opcional `availability`.
   - **Nunca bloquea**: si el dataset falta, es inválido o no hay match, el ítem se devuelve igual sin
     badge. El filtro opcional "solo disponibles" (default desactivado) se aplica **después** y no
     altera el relleno a `limit` si quedan pocos disponibles.
5. **UI/i18n (fase posterior)**: badge con editorial + `fetchedAt` en el modal de recomendación y
   toggle "solo disponibles" en Settings, con paridad ES/EN y tests de renderer.

## Architecture

```text
docs/
└── disponibilidad-editorial-tos.md      # análisis ToS/robots + short-list (este PR)

tools/availability/                      # solo dev/CI, NO se empaqueta
├── adapters/
│   ├── ovni.js                          # scrape acotado (solo con permiso). sitemap + JSON-LD
│   └── manual.js                         # lee manual.json (siempre disponible)
├── build_availability.js                 # merge + gzip determinístico + manifest/checksum
├── unmatched-report.js                   # títulos sin match contra el catálogo
├── README.md
└── tests/                                # fixture-based, sin red

shared/availability/
├── dataset.json.gz                       # ítems normalizados (contrato común)
├── manifest.json                         # versión, generatedAt, editoriales, count, sha256
├── unmatched-report.json                 # no-matcheados (curación; NO se empaqueta)
├── manual.json                           # carga manual/curada (fuente "manual")
└── join.js                               # dedupe/join compartido builder + runtime

electron/main/services/
└── availability.js                       # carga lazy + validación + lookup/join (fase runtime)
```

## Formato del artefacto

`dataset.json.gz`:

```json
{
  "version": 1,
  "generatedAt": "2026-12-05T00:00:00Z",
  "sources": ["ovni", "manual"],
  "items": [
    {
      "source": "ovni",
      "externalId": "attack-on-titan-vol-02",
      "editorial": "Ovni Press",
      "title": "Attack on Titan Vol. 2",
      "normalizedTitle": "attack on titan",
      "available": true,
      "price": 25000,
      "currency": "ARS",
      "url": "https://www.ovnipress.net/productos/attack-on-titan-vol-02",
      "fetchedAt": "2026-12-05T00:00:00Z"
    }
  ]
}
```

`manifest.json`:

```json
{
  "version": 1,
  "generatedAt": "2026-12-05T00:00:00Z",
  "sources": ["ovni", "manual"],
  "count": 1,
  "bytes": 512,
  "sha256": "<hash de dataset.json.gz>"
}
```

El manifest permite rechazar un artefacto incompatible o corrupto sin romper la app. El gzip es
determinístico (mtime fijo, claves ordenadas) para un checksum estable.

## Join y reporte de no-matcheados

- **Clave primaria de origen**: `externalId` (id estable de la ficha de la editorial). Sirve para
  deduplicar y refrescar, no para cruzar con AniList.
- **Cruce con la app**: `normalizedTitle` + `editorial`/`publisher`. Cuando el catálogo o el dataset de
  AniList expongan ISBN (hoy no se persiste), el join podrá preferirlo; queda como mejora futura sin
  cambiar el contrato.
- **No-match**: el ETL compara los títulos de disponibilidad contra el catálogo de recomendaciones y
  escribe `unmatched-report.json` con los que no matchearon. Un título sin match **no** implica
  "no disponible": implica "sin dato".

## Refresco (release/flags)

- Regenerar el artefacto es un **paso de release** (`node tools/availability/build_availability.js`)
  o un flag explícito de mantenimiento; nunca corre en segundo plano dentro de la app.
- El runtime solo lee el artefacto inmutable; no escribe en la base del usuario ni cambia
  `SCHEMA_VERSION`.
- El `fetchedAt` de cada ítem se muestra en el badge para que el usuario sepa la antigüedad del dato.

## Cumplimiento de robots/ToS

- Cada adaptador `scrape` documenta la fuente, su `robots.txt` y su ToS, y respeta rutas permitidas,
  rate limit bajo y User-Agent identificable.
- Si la fuente no tiene permiso escrito o sus ToS restringen la reutilización, **no se implementa
  `scrape`**: se cubre con `manual`. Ivrea y Panini (AR/ES) quedan en `manual` por este criterio.
- Datos mínimos: identificación del título, editorial, disponibilidad y, opcionalmente, precio/URL.
  Nada de sinopsis, portadas ni material con copyright más allá de lo imprescindible.

## Decisiones

- **Fallback manual como base, no como excepción**: el análisis de ToS mostró que no hay fuente
  claramente reutilizable sin permiso. La app entrega valor con dato curado y suma scraping cuando
  exista convenio.
- **Node ETL en lugar de Python**: el runtime es JS y ya usa `undici`; reutilizar
  `shared/recommendations/normalize.js` evita dos normalizadores de títulos que diverjan. No se
  agregan dependencias.
- **Artefacto inmutable y opcional**: igual patrón que el dataset de AniList (gzip + manifest +
  checksum), sin impacto en la DB del usuario.
- **"Sin dato" ≠ "no disponible"**: modelar `available` como booleano solo cuando la fuente lo afirma
  evita mostrar "agotado" por una falla de scraping o de join.
- **Scraping aislado y acotado**: un adaptador por editorial, best-effort, con degradación silenciosa;
  nunca bloquea ni retrasa una recomendación.

## Validation

- Contrato: tests de schema/validación (campos obligatorios, `available` booleano, `fetchedAt`
  ISO-8601) con fixtures, sin red.
- Join: tests de match por título normalizado/editorial, colisión de fuentes y reporte de
  no-matcheados.
- No bloqueante: test que verifica que sin artefacto (o con artefacto inválido) las recomendaciones se
  devuelven igual, sin `availability`.
- ETL: test determinístico (mismo input → mismo SHA-256) y de que `manual.json` se fusiona bien.
- Empaquetado: `electron/packaging.test.js` debe verificar que `shared/availability/**` entra en
  `build.files` (`shared/**/*`).
- Gates del repo: `npm test`, `npm run test:renderer:coverage`, `npm run lint:renderer`,
  `npm run build:renderer`.
