# Tasks: Alertas Dependabot 2026-12 — bump de `requests` y aceptación documentada

## Lote A — bump de `requests`

- [x] `tools/recommendations/requirements.txt`: `requests==2.32.3` → `requests==2.34.2`.
- [x] Correr `python3 -m unittest discover -s tools/recommendations/tests -t tools/recommendations`.
- [x] Verificar que el ETL sigue sin ser importado ni empaquetado por Electron (sin cambios de scope).
- [x] Commit y PR a `develop`.

## Lotes C/D — aceptar y documentar (dev/build-only)

- [x] Crear `docs/dependabot-alertas.md` con estado al 2026-12-18, grupos (tar/glob/minimatch root),
  por qué no llegan al binario, overrides descartados y condiciones de revisión; incluir la nota de
  `semver` moderado vía `electron-updater`.
- [x] Actualizar el comentario de `.github/workflows/audit.yml` con la referencia al documento.

## Cierre

- [x] Merge a `develop`; llevar a `main` (release de parche) para que Dependabot reevalúe y cierre las
  alertas.
- [x] Verificar la baja de alertas tras la release y archivar este change.
