# Disponibilidad editorial — ETL offline

Herramientas **solo desarrollo/CI** para generar el artefacto de disponibilidad y su reporte de
curación. No se empaquetan ni se ejecutan en la app; el runtime consume
`shared/availability/dataset.json.gz` + `manifest.json` desde JavaScript puro, sin red.

## Uso

```bash
# Validar la fuente editable
node tools/availability/validate_manual.js

# Generar artefacto + reporte (fecha fija = reproducible)
node tools/availability/build_availability.js --generated-at 2026-12-05T00:00:00Z

# Igual, vía script de npm
npm run build:availability -- --generated-at 2026-12-05T00:00:00Z
```

Opciones:

- `--generated-at <ISO>`: fecha del artefacto y del reporte. Sin ella usa la hora UTC actual (el
  `sha256` y el reporte cambian entre corridas). Para un build reproducible pasala explícitamente.
- `--input <path>`: fuente manual (default `shared/availability/manual.json`).
- `--out-dir <path>`: destino (default `shared/availability`).
- `--dataset <path>`: dataset de recomendaciones (default
  `shared/recommendations/dataset/dataset.json.gz`). Acepta gzip o JSON plano (útil para fixtures).
- `--catalog <path>`: catálogo fijo con editoriales (default `shared/recommendations/catalog.json`).
- `--report-path <path>`: ruta del reporte (default `<out-dir>/unmatched-report.json`).

## Salida

- `dataset.json.gz`: `{ version, generatedAt, sources, items }` con los ítems ya normalizados al
  contrato. Gzip determinístico (mismo input + `--generated-at` → mismos bytes y `sha256`).
- `manifest.json`: `version`/`schemaVersion`, `generatedAt`, `sources`, `count`, `bytes` y `sha256` del
  `.gz`.
- `unmatched-report.json`: entradas curadas que **no** matchean el universo de recomendaciones. **No se
  empaqueta** (es material de curación).

El runtime valida versión, `sha256`, `bytes` y `count`, y rechaza el artefacto sin romper la app. El
artefacto es inmutable: tras regenerarlo hay que reiniciar la app (el runtime lo cachea por proceso).

## Reporte de no-matcheados

El reporte usa la **misma lógica de join que el runtime** (`shared/availability/join.js`): dedupe por
`externalId` y luego por título normalizado + editorial (gana el `fetchedAt` más reciente). Cruza cada
fila contra:

- el **dataset de recomendaciones** (`dataset.json.gz`): títulos y alias, sin editorial;
- el **catálogo fijo** (`catalog.json`): títulos con editorial.

Motivos:

- `publisher-mismatch`: el título está en el catálogo pero con otra editorial (`knownPublishers` lista
  las conocidas).
- `publisher-unknown`: el título aparece en el dataset de AniList, pero no en el catálogo con
  editorial; el runtime no puede confirmar el join y no muestra badge.
- `no-title`: el título normalizado no aparece en ninguno de los dos universos.

Un título sin match **no** implica "no disponible": implica "sin dato". El reporte incluye la entrada
curada, el motivo, `generatedAt`, el conteo y los conteos del universo. Con el mismo `--generated-at` es
determinístico; si no hay no-matcheados queda `count: 0` e `items: []`.

## Adaptadores

- `adapters/manual.js`: lee `manual.json`, valida y completa `source` (default `manual`) y un
  `externalId` estable si la fila no lo trae.

No hay adaptador de scraping. Cualquier fuente futura requiere **permiso escrito** y respetar
`robots.txt`/ToS; ver [`docs/disponibilidad-editorial-tos.md`](../../docs/disponibilidad-editorial-tos.md).
