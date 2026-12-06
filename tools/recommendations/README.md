# Recomendaciones locales — ETL offline

Herramientas Python para construir el dataset de recomendaciones a partir de AniList. **Solo
desarrollo/CI**: nada de esto se empaqueta ni se ejecuta en la app Electron. El runtime consume el
artefacto generado (`shared/recommendations/dataset/`) en JavaScript puro.

## Pipeline

```text
fetch_anilist.py   → caché cruda por página (.cache/anilist-raw/page-*.json)
build_features.py  → vocabulario podado + IDF + vectores sparse L2 (en memoria)
build_dataset.py   → dataset.json.gz + manifest.json (checksum, top-N, vocab)
```

### 1. Ingesta

```bash
python3 -m pip install -r tools/recommendations/requirements.txt
python3 tools/recommendations/fetch_anilist.py \
  --cache-dir .cache/anilist-raw \
  --max-items 5000
```

- GraphQL `Page(perPage: 50, media: MANGA, sort: POPULARITY_DESC)`.
- Backoff/retry con `Retry-After`, caché cruda por página y reanudación: volver a correr el comando
  no vuelve a pedir las páginas ya cacheadas.
- AniList rechaza pedir más de **5000 entradas** por un único walk de `Page`; el fetcher se detiene
  ahí. Para pasar de 5000 habría que particionar las consultas (p. ej. por año/género).

### 2. Dataset

```bash
python3 tools/recommendations/build_dataset.py \
  --raw-dir .cache/anilist-raw \
  --out-dir shared/recommendations/dataset \
  --top-n 5000 \
  --max-terms 1500 \
  --generated-at 2026-12-04T00:00:00Z   # fija la fecha para un checksum reproducible
```

Salida:

- `dataset.json.gz`: `{ version, generatedAt, anilistSnapshot, config, vocabulary, idf, items }`.
  Cada `item.vector` es un mapa sparse `{ "<índice de vocabulario>": peso }` ya L2-normalizado; nunca
  se serializan arrays densos.
- `manifest.json`: versión, fechas, top-N, tamaño de vocabulario, cantidad de obras, SHA-256 y bytes.

El contenedor gzip es determinístico (mtime fijo, claves ordenadas). El **checksum estable entre
corridas** exige pasar `--generated-at` explícito (o `anilist_snapshot`): sin él, `generatedAt` usa la
hora UTC actual y el payload —por lo tanto el hash— cambia entre ejecuciones sobre la misma caché.

## Representación

- Vocabulario podado a 1–2k términos (default 1500). AniList hoy expone ~420 tags, así que el límite
  actúa como guardarraíl para futuras expansiones.
- `idf[i]` corresponde a `vocabulary[i]`.
- Peso de un tag = `rank / 100`; géneros y demografía pesan 1.0.
- Se descartan tags spoiler (`isGeneralSpoiler`/`isMediaSpoiler`) y `rank <= 0`.
- El vector se normaliza a norma L2 = 1 y se emiten solo entradas no nulas.

## Tests

```bash
python3 -m unittest discover -s tools/recommendations/tests -t tools/recommendations -v
```

Los tests usan fixtures (`tests/fixtures/anilist_pages/`) y **no** tocan la red. Incluyen un
guardarraíl de tamaño: el dataset de fixture debe quedar por debajo de 32 KiB, y el dataset
commiteado se valida (checksum + esquema + presupuesto de 24 MiB) cuando está presente.

## Origen y atribución

Datos de obras: [AniList](https://anilist.co) vía su API GraphQL pública. El dataset se versiona como
asset de solo lectura; la app no consulta AniList para construir este índice.

## Fuera de alcance

- Scraping de disponibilidad editorial: change futuro `disponibilidad-editorial`.
- Motor runtime JS y UI: fase 2, fuera de este directorio.
