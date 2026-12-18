# Proposal: Alertas Dependabot 2026-12 — bump de `requests` y aceptación documentada de dev/build

## Problem

Al 2026-12-18 había **24 alertas Dependabot abiertas** y 4 PRs abiertos. El triage del equipo (Analista +
QA) concluyó que **ninguna afecta dependencias de producción empaquetadas** (`npm audit --omit=dev
--audit-level=high` = 0 en root y client):

- **requests** (2 medium) en `tools/recommendations/requirements.txt` (pin `2.32.3`). ETL offline; nunca
  se importa ni empaqueta en Electron.
- **tar** (18: 17 high + 1 medium), **glob** (1 medium) y **minimatch root** (2 medium): transitivas
  **dev/build-only** del toolchain (`electron-builder`/`app-builder-lib`/`@electron/rebuild`/`node-gyp`,
  `@electron/asar`/`@electron/universal`). No llegan al binario.
- **minimatch client** (1 low): ya resuelto por el PR #173 (minimatch 11.0.9→11.0.12), mergeado a
  `develop` junto con #172, #168 y #167.

Forzar overrides no es aconsejable ahora: `tar@8` rompió `node-gyp` el 2026-12-04; `glob` 7→14 cambia
la API que usa `@electron/asar`; `minimatch` root 9/10→11 cruza major en consumidores de `app-builder-lib`.
Upstream todavía no publica un parche semver-compatible (`app-builder-lib` sigue con `tar ^7.5.7`).

## Proposed change

- **Lote A (bump de `requests`)**: `tools/recommendations/requirements.txt` → `requests==2.34.2`. Resuelve
  las 2 alertas medium del ETL; riesgo bajo (se usa `requests.post`, API estable).
- **Lotes C/D (aceptar y documentar)**: nueva `docs/dependabot-alertas.md` con el estado, por qué las
  alertas dev/build-only no llegan al binario, qué overrides se evitaron y por qué, y la condición de
  revisión (cuando `electron-builder`/`@electron/rebuild`/`@electron/asar` publiquen `tar 8`/`glob 14`/
  `minimatch 11`). Referencia breve en el comentario de `.github/workflows/audit.yml`.
- **Seguimiento**: anotar en la doc las 2 moderadas de `semver` vía `electron-updater`
  (`GHSA-rfgr-cjwv-66j6`), que no son alerta Dependabot ni rompen el gate (`high`).

Es un cambio de dependencias/documentación: no altera comportamiento especificado, no agrega delta de
specs. Para que las alertas se cierren, el cambio tiene que llegar a `main` (branch default que evalúa
Dependabot).

## Scope

**In scope**
- Bump de `requests` a `2.34.2` en `tools/recommendations/requirements.txt`.
- `docs/dependabot-alertas.md` y referencia en el comentario de `audit.yml`.

**Out of scope**
- Overrides de `tar`/`node-gyp`/`glob`/`minimatch` root (spike futuro si upstream cambia).
- Subir `electron-updater` (seguimiento aparte).
- Agregar ecosistema `pip` a `dependabot.yml` (no pedido).

## Risks

- `requests 2.34.2` introduce una regresión en el ETL: mitigar corriendo los tests de
  `tools/recommendations` y el job `recommendations-etl` del CI.
- La aceptación de alertas dev queda desactualizada: mitigar con fecha, alcance y condiciones de
  revisión explícitas en el documento.

## Decisiones

- `lote-a-requests` | **Elección**: pin `requests==2.34.2` | **Descartado**: no tocarlo / cambiar de
  librería | **Justificación**: cubre las 2 alertas medium del ETL con riesgo bajo y sin tocar runtime. |
  **Refs**: triage del analista (item 112) | **Estado**: acordado
- `lotes-cd-aceptar` | **Elección**: aceptar y documentar los dev/build-only | **Descartado**:
  override `tar@8` / `glob@14` / `minimatch@11` root | **Justificación**: no llegan al binario, el gate
  `--omit=dev` los excluye y los parches actuales rompen el toolchain. | **Refs**: análisis de QA y del
  analista (item 112) | **Estado**: acordado
- `semver-moderate` | **Elección**: seguimiento aparte | **Justificación**: 2 moderadas de `semver` vía
  `electron-updater`; no es alerta Dependabot ni falla el gate (`high`). | **Estado**: propuesto
