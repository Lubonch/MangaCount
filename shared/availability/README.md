# Disponibilidad editorial (carga manual/curada)

Datos **informativos y opcionales** de disponibilidad editorial para las recomendaciones. Esta fase es
**manual/curada**: no hay scraping, ni red, ni dependencias nuevas. La app solo lee un archivo local
versionado; una editorial sin permiso escrito se carga a mano.

> Puede consultarse con fines de programación. El análisis legal/ToS vive en
> [`docs/disponibilidad-editorial-tos.md`](../../docs/disponibilidad-editorial-tos.md).

## Archivos

- `manual.json`: fuente de verdad editable (este archivo). Arranca **vacío** a propósito.
- `validate.js`: contrato compartido (validación + normalización + clave de join). Lo usan el runtime
  y el validador de línea de comandos.

## Cómo editar

1. Agregá un objeto dentro de `items` por cada obra/edición. **No inventes stock**: cargá un dato solo
   si lo confirmaste con la editorial/comiquería y anotá la fecha.
2. Guardá `manual.json` y validá:

   ```bash
   node tools/availability/validate_manual.js
   ```

3. Reiniciá la app (el archivo se lee de forma lazy y se cachea por proceso).

### Esquema del documento

```json
{
  "version": 1,
  "updatedAt": "2026-12-05T00:00:00Z",
  "items": []
}
```

- `version`: entero; hoy debe ser `1`. Una versión distinta se rechaza entera (la app sigue sin
  disponibilidad, no rompe).
- `updatedAt`: opcional, ISO-8601.
- `items`: lista; puede estar vacía.

### Esquema de un ítem

```json
{
  "editorial": "Ivrea",
  "title": "Monster",
  "available": true,
  "source": "manual",
  "fetchedAt": "2026-12-05T00:00:00Z",
  "externalId": "ivrea-monster",
  "url": "https://www.ivrea.com.ar/",
  "note": "Confirmado con la comiquería",
  "price": 25000,
  "currency": "ARS"
}
```

Obligatorios:

- `editorial`: editorial tal como se muestra (ej. `Ivrea`, `Panini`, `Ovni Press`).
- `title`: título de la obra/edición.
- `available`: `true` (hay stock) o `false` (agotado). Si **no sabés**, no cargues la fila: la
  ausencia significa **"sin dato"**, no "agotado".
- `fetchedAt`: fecha ISO-8601 con hora y zona (o `updatedAt` como alias).

Opcionales:

- `source`: por defecto `manual`. Reservado para futuras fuentes scrapeadas.
- `externalId`: id estable de la ficha en el origen. Sirve para **deduplicar y refrescar**; **no** se
  usa para cruzar con AniList.
- `url`, `note`: contexto para quien edita. La UI muestra la editorial y la fecha.
- `price`, `currency`: precio y moneda de 3 letras (`ARS`, `USD`, …).

`normalizedTitle` **no se escribe**: se deriva de `title` con
[`shared/recommendations/normalize.js`](../recommendations/normalize.js), el mismo normalizador que usa
el motor de recomendaciones.

## Cómo se cruza con las recomendaciones

- Clave de join: **título normalizado + editorial normalizada**. Las mayúsculas, acentos y ruido de
  edición (`Vol.`, `Kanzenban`, …) no afectan el match.
- Las recomendaciones sin editorial conocida (p. ej. candidatas de AniList que no traen `publisher`) no
  muestran badge: no se adivina la editorial por título.
- Si hay filas duplicadas para la misma clave (o el mismo `externalId`), gana la de `fetchedAt` más
  reciente.
- La disponibilidad **nunca** cambia el score, el orden, el límite ni bloquea una recomendación. Si
  `manual.json` falta, es inválido o no hay match, la recomendación se devuelve igual, sin badge.

## Scraping (pendiente de permiso)

No se implementa scraping en esta fase. Cualquier automatización futura requerirá **permiso escrito**
de la editorial y respetar `robots.txt`/ToS; mientras tanto, esas fuentes se cubren con `manual.json`.
