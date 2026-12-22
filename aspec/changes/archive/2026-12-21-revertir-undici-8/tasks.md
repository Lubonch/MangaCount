# Tasks: Revertir `undici` 8 y bloquear su major en Dependabot (release 2.6.4)

- [x] `package.json`: `undici` → `^6.29.1`; `npm install` y confirmar dedupe (`npm ls undici`).
- [x] `.github/dependabot.yml`: ignorar el major de `undici` en el npm raíz (con comentario).
- [x] `npm test`, `npm audit --omit=dev --audit-level=high` = 0, `npm ls undici` (6.29.2 deduped).
- [x] PR a `develop`.
- [x] Release 2.6.4 (bump + CHANGELOG, PR `develop → main`, CI completo, tag, publicar).
- [x] Verificar bot en 2.6.4 (owner) y archivar el change.
