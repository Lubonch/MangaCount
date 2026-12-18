# Tasks: Alertas Dependabot 2026-12 — bump de `requests` y aceptación documentada

## Lote A — bump de `requests`

- [ ] `tools/recommendations/requirements.txt`: `requests==2.32.3` → `requests==2.34.2`.
- [ ] Correr `python3 -m unittest discover -s tools/recommendations/tests -t tools/recommendations`.
- [ ] Verificar que el ETL sigue sin ser importado ni empaquetado por Electron (sin cambios de scope).
- [ ] Commit y PR a `develop`.

## Lotes C/D — aceptar y documentar (dev/build-only)

- [ ] Crear `docs/dependabot-alertas.md` con estado al 2026-12-18, grupos (tar/glob/minimatch root),
  por qué no llegan al binario, overrides descartados y condiciones de revisión; incluir la nota de
  `semver` moderado vía `electron-updater`.
- [ ] Actualizar el comentario de `.github/workflows/audit.yml` con la referencia al documento.

## Cierre

- [ ] Merge a `develop`; llevar a `main` (release de parche) para que Dependabot reevalúe y cierre las
  alertas.
- [ ] Verificar la baja de alertas tras la release y archivar este change.
