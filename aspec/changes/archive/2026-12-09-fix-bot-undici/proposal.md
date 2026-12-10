# Proposal: Fix — el bot de Discord no arranca por `undici` 8

## Problem

En 2.5.2 se subió `undici` (dependencia raíz) de 6 a **8.12.2** (#131). El bot crea su dispatcher con
`import('undici')` → un `Agent` de **undici 8**, y lo pasa a `discord.js` como `rest.agent`.
`discord.js` 14.28.1 usa internamente **undici 6.29.1**; al hacer login, lo usa como `dispatcher` con
las funciones/instancias de su propia versión y falla:

```
el bot de Discord no arrancó: opts.dispatcher is not supported by instance methods.
Pass opts.dispatcher to the top-level undici functions or call the dispatcher instance method directly.
```

`client.login()` lanza, `setStatus('error')`, y la UI/tray muestra **"Bot: error"**. Afecta 2.5.2 y
2.6.0. No es un problema de token (el token existe) ni de intents.

Los tests no lo detectan porque el cliente de Discord está mockeado (no hay login real).

## Proposed change

Alinear `undici` raíz con la versión que espera `discord.js`: volver a **`^6.29.1`**. `undici` solo lo
importa `electron/main/services/discord-bot.js` (y su test); al quedar en 6 se deduplica con el
`undici` anidado de `discord.js`/`@discordjs/rest` y el `Agent` vuelve a ser compatible. Se mantiene el
keep-alive que ya funcionaba en 2.5.1.

Es un cambio de conformidad: no altera comportamiento especificado; preserva
`spec:discord-bot#Bot de Discord embebido en el proceso main` y el resto de las capabilities.
No se agrega delta de specs.

## Scope

**In scope**
- `package.json`: `undici` → `^6.29.1`; regenerar `package-lock.json` (dedupe).
- Verificar `npm ls undici`, `npm test` y `npm audit --omit=dev --audit-level=high`.
- Release de parche **2.6.1** con el fix (cuando el owner lo apruebe).

**Out of scope**
- Cambiar `discord.js` (no hay versión con undici 8) o quitar el agente keep-alive (alternativa válida
  pero pierde la mitigación de DNS lento).
- Tocar el bot en sí (comandos/lógica).

## Risks

- `undici` 6 podría reintroducir avisos de auditoría: mitigar verificando `npm audit --omit=dev
  --audit-level=high` (hoy pasa con 6.29.1 anidado; al deduplicar no cambia el paquete).
- Regresión no visible hasta un login real: mitigar que el owner pruebe el bot tras el parche (o un
  test de humo con token de prueba).

## Decisiones

- `undici-align-discordjs` | **Elección**: `undici` raíz `^6.29.1` | **Descartado**: subir `discord.js`
  (no hay versión con undici 8), quitar el agente custom | **Justificación**: restaura el comportamiento
  de 2.5.1 y mantiene el keep-alive; el único consumidor es el bot. | **Refs**: log de la app,
  `discord-bot.js:1018-1026,1053` | **Estado**: propuesto
- `release-fix` | **Elección**: parche 2.6.1 tras merge | **Justificación**: el bot está roto en la
  release pública. | **Estado**: propuesto
