# Disponibilidad editorial — ETL offline

Herramientas **solo desarrollo/CI** para generar el artefacto de disponibilidad. No se empaquetan ni se
ejecutan en la app; el runtime consume `shared/availability/dataset.json.gz` + `manifest.json` desde
JavaScript puro, sin red.

## Uso

```bash
# Validar la fuente editable
node tools/availability/validate_manual.js

# Generar el artefacto (fecha fija = reproducible)
node tools/availability/build_availability.js --generated-at 2026-12-05T00:00:00Z

# Igual, vía script de npm
npm run build:availability -- --generated-at 2026-12-05T00:00:00Z
```

Opciones:

- `--generated-at <ISO>`: fecha del artefacto. Sin ella usa la hora UTC actual (el `sha256` cambia entre
  corridas). Para un build reproducible pasala explícitamente.
- `--input <path>`: fuente manual (default `shared/availability/manual.json`).
- `--out-dir <path>`: destino (default `shared/availability`).

## Salida

- `dataset.json.gz`: `{ version, generatedAt, sources, items }` con los ítems ya normalizados al
  contrato. Gzip determinístico (mismo input + `--generated-at` → mismos bytes y `sha256`).
- `manifest.json`: `version`/`schemaVersion`, `generatedAt`, `sources`, `count`, `bytes` y `sha256` del
  `.gz`.

El runtime valida versión, `sha256`, `bytes` y `count`, y rechaza el artefacto sin romper la app. El
artefacto es inmutable: tras regenerarlo hay que reiniciar la app (el runtime lo cachea por proceso).

## Adaptadores

- `adapters/manual.js`: lee `manual.json`, valida y completa `source` (default `manual`) y un
  `externalId` estable si la fila no lo trae.

No hay adaptador de scraping. Cualquier fuente futura requiere **permiso escrito** y respetar
`robots.txt`/ToS; ver [`docs/disponibilidad-editorial-tos.md`](../../docs/disponibilidad-editorial-tos.md).
