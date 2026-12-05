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

- [ ] Crear `shared/availability/` con `manual.json` (fuente `manual`) y validación de esquema.
- [ ] Implementar el merge determinístico de fuentes y el `manifest.json` con checksum SHA-256.
- [ ] Tests de contrato (campos obligatorios, `available` booleano, `fetchedAt` ISO-8601) con
      fixtures, sin red.

## 3. ETL de disponibilidad (Node, offline)

- [ ] `tools/availability/adapters/manual.js`: lee `manual.json` y emite el contrato común.
- [ ] `tools/availability/adapters/ovni.js`: **solo si se obtiene permiso escrito**; sitemap +
      JSON-LD `schema.org/Product` (`availability`/`price`), rate limit bajo y User-Agent
      identificable.
- [ ] `tools/availability/build_availability.js`: gzip determinístico, `manifest.json` y
      `unmatched-report.json`.
- [ ] `tools/availability/README.md` con uso y política de robots/ToS.
- [ ] Tests determinísticos (mismo input → mismo SHA-256) y de reporte de no-matcheados.

## 4. Runtime (fase posterior)

- [ ] `electron/main/services/availability.js`: carga lazy del `.json.gz`, validación de
      manifest/checksum y `lookup/join` por `externalId`/título normalizado + editorial.
- [ ] Adjuntar `availability` como campo opcional a los ítems de `recommendation:get` **sin** alterar
      filtros, feedback ni relleno a `limit`.
- [ ] Garantizar que dataset ausente/inválido o sin match devuelve la recomendación igual (sin badge).
- [ ] Tests de join, colisión de fuentes y no bloqueo.

## 5. UI, Settings e i18n (fase posterior)

- [ ] Badge informativo (editorial + `fetchedAt`) en `RecommendationModal`.
- [ ] Filtro opcional "solo disponibles" (default desactivado), sin bloquear recomendaciones.
- [ ] Claves i18n ES/EN con paridad y tests.
- [ ] Tests de renderer para badge y toggle.

## 6. Empaquetado y documentación

- [ ] Asegurar que `shared/availability/**` cae bajo `build.files` (`shared/**/*`) y verificarlo en
      `electron/packaging.test.js`.
- [ ] Actualizar `docs/desktop.md` y README (origen del dato, `fetchedAt`, límites, filtro opcional).
- [ ] Sincronizar `aspec/specs/disponibilidad/spec.md` y archivar el change en
      `aspec/changes/archive/AAAA-MM-DD-disponibilidad-editorial/`.
- [ ] Correr los gates del AGENTS.md y el smoke del AppImage antes de release.

## 7. Seguimiento de permisos

- [ ] Pedir permiso escrito a Ovni Press (canal de contacto/legales) para scraping acotado del retail.
- [ ] Pedir permiso/licencia a Ivrea (`distribucion@ivrea.com.ar`) y Panini (AR/ES) si se quiere
      automatizar; mientras tanto, mantener carga manual.
