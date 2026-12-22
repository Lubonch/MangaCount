# Proposal: Revertir `undici` 8 y bloquear su major en Dependabot (release 2.6.4)

## Problem

Dependabot mergeó en `develop` (sobre 2.6.3): #178 (client minor/patch), #179 (`electron` 45.8.1) y
**#180 `undici` 6.29.2 → 8.14.1**. Ese último **reintroduce el bug del bot** que se arregló en 2.6.1:
`discord.js` 14.28.1 usa `undici 6.29.2` anidado y `discord-bot.js` le pasa un `Agent` del `undici` raíz
(ahora 8) como `rest.agent`; `client.login()` falla con `opts.dispatcher is not supported by instance
methods` y el bot queda en `error`. No hay alertas Dependabot abiertas que justifiquen el bump.

## Proposed change

- Revertir #180: `package.json` raíz `undici` → `^6.29.1` (regenerar lock, dedupe a 6.29.2 con
  `discord.js`). Se conservan #178 y #179.
- `.github/dependabot.yml` (ecosistema npm raíz): ignorar el major de `undici`
  (`dependency-name: undici`, `update-types: [version-update:semver-major]`) con comentario explicando
  que `discord.js` 14 usa undici 6 y el bot usa el `Agent` raíz.
- Release de parche **2.6.4** con el revert + #178/#179.

Cambio de dependencias/config: no altera comportamiento especificado; sin delta de specs.

## Scope

**In scope**: revert de undici, ignore en `dependabot.yml`, release 2.6.4.

**Out of scope**: adaptar el bot a undici 8 (si se quiere a futuro, cambio aparte); tocar #178/#179.

## Risks

- Reaparece la alerta/PR de undici 8: mitigado con el ignore de major en `dependabot.yml`.
- Regresión de otros paquetes: mitigar con `npm ls undici`, `npm test`, `audit` y CI completo.

## Decisiones

- `revertir-undici-8` | **Elección**: volver a `undici ^6.29.1` + ignore `semver-major` en Dependabot |
  **Descartado**: adaptar el bot a undici 8 ahora | **Justificación**: restaura el estado probado en
  2.6.1 sin tocar el bot; no hay alertas abiertas. | **Estado**: acordado con el owner
