# Tasks: Disponibilidad editorial (informativa y opcional)

Change del issue **#159** (padre **#141**). Desbloquea la release **v2.5.3**. Se implementa en fases:
la fase 0 (decisión + plan) y el análisis de ToS van en este PR; el ETL, el runtime y la UI en workers
posteriores. La disponibilidad es **informativa y opcional**: nunca bloquea recomendaciones.

## 1. Decisión y análisis de ToS (fase 0)

- [x] Relevar `robots.txt` y términos de uso de Ivrea (AR), Ovni Press y Panini (AR/ES), con URL y
      fecha.
- [x] Documentar veredicto por editorial en `docs/disponibilidad-editorial-tos.md`
      (viable con scraping acotado / requiere permiso / no viable).
- [x] Fijar short-list: **Ovni Press (retail)** como candidata a scraping acotado *con permiso*;
      Ivrea y Panini (AR/ES) por **carga manual/curada**.
- [x] Decidir el lenguaje del ETL: **Node ESM**, sin dependencias nuevas (`undici` + `node:zlib`),
      reutilizando `shared/recommendations/normalize.js`.
- [x] Fijar el contrato de disponibilidad y el artefacto (`shared/availability/`, gzip + manifest +
      checksum).

## 2. Contrato y fuente manual/curada

- [x] Crear `shared/availability/` con `manual.json` (fuente `manual`) y validación de esquema
      (`shared/availability/validate.js` + `tools/availability/validate_manual.js`).
- [x] Implementar el merge determinístico de fuentes y el `manifest.json` con checksum SHA-256
      (`tools/availability/build_availability.js`: gzip determinístico con `--generated-at`).
- [x] Tests de contrato (campos obligatorios, `available` booleano, `fetchedAt` ISO-8601) con
      fixtures, sin red.

## 3. ETL de disponibilidad (Node, offline)

- [x] `tools/availability/adapters/manual.js`: lee `manual.json` y emite el contrato común
      (completa `source` y un `externalId` derivado cuando faltan).
- [ ] `tools/availability/adapters/ovni.js`: **solo si se obtiene permiso escrito**; sitemap +
      JSON-LD `schema.org/Product` (`availability`/`price`), rate limit bajo y User-Agent
      identificable.
- [x] `tools/availability/build_availability.js`: gzip determinístico + `manifest.json` con
      `sha256`/`bytes`/`count`.
- [x] `unmatched-report.json`: cruce de títulos sin match contra el dataset de recomendaciones +
      catálogo, con motivos (`no-title`, `publisher-mismatch`, `publisher-unknown`), conteo y
      `generatedAt`. Se emite con el builder y no se empaqueta.
- [x] `tools/availability/README.md` con uso y política de robots/ToS.
- [x] Tests determinísticos (mismo input + `--generated-at` → mismo SHA-256) y de manifest. Tests del
      reporte de no-matcheados: match omitido, no-match con motivo, universo vacío y dedupe.

## 4. Runtime (fase posterior)

- [x] `electron/main/services/availability.js`: carga lazy de `dataset.json.gz`, validación de
      manifest/checksum/versión y `lookup/join` por título normalizado + editorial (`externalId` solo
      para dedupe/refresco).
- [x] Adjuntar `availability` como campo opcional a los ítems de `recommendation:get` **sin** alterar
      filtros, feedback ni relleno a `limit`.
- [x] Garantizar que artefacto ausente/inválido o sin match devuelve la recomendación igual (sin badge).
- [x] Tests de join, dedupe intra-archivo (mismo `externalId`/clave, gana el `fetchedAt` más reciente) y
      no bloqueo. La colisión entre fuentes se cubrirá cuando exista un segundo adaptador.

## 5. UI, Settings e i18n (fase posterior)

- [x] Badge informativo (editorial + `fetchedAt`) en `RecommendationModal`.
- [ ] Filtro opcional "solo disponibles" (default desactivado), sin bloquear recomendaciones.
      _(Diferido: el spec de esta fase no define `onlyAvailable` como requisito; se evaluará más
      adelante.)_
- [x] Claves i18n ES/EN con paridad y tests.
- [x] Tests de renderer para badge (el toggle no aplica en esta fase).

## 6. Empaquetado y documentación

- [x] Asegurar que `shared/availability/dataset.json.gz` + `manifest.json` caen bajo `build.files`
      (`shared/**/*`), que el fixture demo queda excluido, y verificarlo en `electron/packaging.test.js`.
- [x] Actualizar `docs/desktop.md` y README (origen del dato, `fetchedAt`, límites; el filtro
      `onlyAvailable` queda documentado como diferido).
- [ ] Sincronizar `aspec/specs/disponibilidad/spec.md` y archivar el change en
      `aspec/changes/archive/AAAA-MM-DD-disponibilidad-editorial/`.
- [ ] Correr los gates del AGENTS.md y el smoke del AppImage antes de release.

## 7. Seguimiento de permisos

- [ ] Pedir permiso escrito a Ovni Press (canal de contacto/legales) para scraping acotado del retail.
- [ ] Pedir permiso/licencia a Ivrea (`distribucion@ivrea.com.ar`) y Panini (AR/ES) si se quiere
      automatizar; mientras tanto, mantener carga manual.
