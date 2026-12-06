
### Requirement: Motor local de recomendaciones con fallback obligatorio

The system SHALL construir primero la lista local de candidatas: excluir títulos owned tras
normalización (`normalize.js`), inferir mercado del usuario por país de editorial (`countryInference.js`
+ `publisher-countries.json`), excluir candidatas fuera de mercado (`recommendationEngine.js` +
`catalog.json`), y permitir menos de 10 resultados si el mercado local no alcanza; en desktop el motor
corre en el proceso main de Electron (canal IPC `recommendation:get`, clamp de `limit` 1–10)
reutilizando `shared/recommendations` en JS, sin portar `LocalRecommendationEngine.cs`. La respuesta de
`recommendation:get` SHALL incluir, además de `items`, `blockedByImportCount` y el objeto `inference`
con el `breakdown` por país (series, volúmenes y editoriales), para poder explicar un resultado sin
confianza.

#### Scenario: Recomendar solo mercado local en desktop

- **WHEN** se solicita recomendación para un perfil con colección owned
- **THEN** el proceso main ejecuta `shared/recommendations` en JS (sin portar `LocalRecommendationEngine.cs`) y devuelve solo no-owned del mercado inferido, permitiendo menos de 10 resultados si el mercado local no alcanza

#### Scenario: Recomendación vía IPC local con fallback

- **WHEN** el renderer o el bot invoca el canal IPC de recomendación con `profileId` válido y `limit`
- **THEN** el proceso main devuelve la lista local, con `limit` clampeado a 1–10, sin backend .NET ni error si no hay resultados

#### Scenario: Respuesta con desglose de mercado

- **WHEN** la inferencia de mercado no es confiable
- **THEN** la respuesta incluye `inference.breakdown` (país → series/volúmenes/editoriales) y `blockedByImportCount`, para que el consumidor pueda explicar el motivo

### Requirement: Mapa de editoriales por país ampliado con aliases

The system SHALL mantener `shared/recommendations/publisher-countries.json` con las editoriales y sus
**aliases** relevantes, de modo que una variante de nombre resuelva al mismo país que su forma canónica
(por ejemplo, `ovni` → `Argentina`, igual que `ovni press`); las editoriales desconocidas (`Unknown`)
NO SHALL contar para ningún país.

#### Scenario: Alias de editorial resuelve al país

- **WHEN** una entry tiene editorial `ovni` (variante de `ovni press`)
- **THEN** cuenta para el país `Argentina` en la inferencia de mercado

#### Scenario: Editorial desconocida no cuenta

- **WHEN** una entry tiene editorial `Unknown`
- **THEN** no suma a ningún país en la inferencia de mercado


### Requirement: Recomendaciones dinámicas desde el grafo de AniList

The system SHALL obtener candidatas de recomendación desde el grafo de recomendaciones de AniList a
partir de las obras de la colección del perfil (semillas), agregando el `rating` colaborativo y
puntuando las candidatas por su similitud temática con el perfil de gustos. El sistema SHALL identificar
cada candidata por su `ExternalId` de AniList y SHALL incluir una portada y una razón que nombre la
semilla que la trajo.

#### Scenario: Recomendaciones derivadas de la colección

- **WHEN** el perfil tiene obras vinculadas a AniList y la fuente responde
- **THEN** `recommendation:get` devuelve hasta `limit` candidatas con `provider: 'anilist'`, ordenadas
  por `rating` agregado más similitud, cada una con su portada y su razón ("Porque tenés {semilla}")

#### Scenario: Una candidata recomendada por varias semillas sube de posición

- **WHEN** el mismo título es recomendado por dos o más semillas distintas
- **THEN** sus ratings se suman y su posición mejora respecto de una candidata con una sola semilla

### Requirement: Feedback del usuario sobre las recomendaciones

The system SHALL permitir marcar una recomendación como **"No viable"** (descarte persistente por
perfil) y como **"Ya lo tengo"** (vínculo con un manga propio). El descarte NO SHALL volver a
recomendarse para ese perfil. "Ya lo tengo" SHALL vincular la obra a un manga existente del usuario o
crear uno nuevo con el nombre que el usuario indique, y NO SHALL volver a recomendarse.

#### Scenario: Descartar una recomendación

- **WHEN** el usuario marca una recomendación como "No viable"
- **THEN** se registra el descarte para ese perfil y esa obra no vuelve a aparecer en recomendaciones
  posteriores

#### Scenario: "Ya lo tengo" con título distinto al registrado

- **WHEN** el usuario marca una recomendación como "Ya lo tengo" y elige (o crea) el manga
  correspondiente en su colección
- **THEN** se guarda el vínculo externo de ese manga y la obra no vuelve a recomendarse, aunque el
  nombre local difiera del nombre en AniList

#### Scenario: Auto-match por título

- **WHEN** una candidata coincide por título normalizado con un manga de la colección del perfil
- **THEN** se considera ya poseída y no se muestra

### Requirement: Lista de diez con relleno y refresco

The system SHALL mostrar hasta `limit` recomendaciones (default 10) y SHALL rellenar la lista cuando el
usuario descarta o marca una tarjeta, de modo que se sigan viendo `limit` mientras haya candidatas. El
sistema SHALL ofrecer un control de refresco que devuelva un lote nuevo sin repetir lo ya visto, y SHALL
indicar cuando no haya más candidatas disponibles.

#### Scenario: Relleno tras descartar

- **WHEN** el usuario descarta una recomendación de una lista de diez y hay más candidatas
- **THEN** entra la siguiente candidata y la lista sigue mostrando diez

#### Scenario: Refresco sin repetir

- **WHEN** el usuario pulsa refrescar
- **THEN** se devuelven hasta `limit` candidatas nuevas que excluyen lo ya visto, lo descartado y lo
  que ya está en la colección

#### Scenario: Sin más candidatas

- **WHEN** no quedan candidatas que pasen los filtros
- **THEN** el sistema devuelve las que haya con la marca de agotado y la UI lo indica deshabilitando el
  refresco

### Requirement: Memoria de lo ya visto con vencimiento

The system SHALL recordar las recomendaciones ya mostradas a un perfil durante un período configurable
(`seenTtlDays`, default 30) para no repetirlas, y SHALL volver a permitirlas una vez vencido el período
si el usuario no las marcó como "No viable" ni como "Ya lo tengo".

#### Scenario: No repetir lo visto dentro del período

- **WHEN** el usuario refresca dentro de `seenTtlDays` desde que se mostró una candidata
- **THEN** esa candidata no vuelve a aparecer

#### Scenario: Lo visto vuelve tras vencer el período

- **WHEN** una candidata se mostró hace más de `seenTtlDays` y el usuario no la marcó
- **THEN** puede volver a recomendarse

### Requirement: Fallback local obligatorio ante fallo de AniList

The system SHALL mantener el motor local de recomendaciones como respuesta cuando la fuente dinámica
esté deshabilitada, no haya semillas resolubles, o AniList no responda (sin red, timeout, error HTTP o
rate limit). El error NO SHALL propagarse al consumidor.

#### Scenario: AniList no disponible

- **WHEN** AniList no responde o falla para todas las semillas
- **THEN** la respuesta es la del motor local con `provider: 'local'` y sin error visible

#### Scenario: Fallo parcial de semillas

- **WHEN** falla la consulta de una semilla pero otras responden
- **THEN** las recomendaciones se arman con las semillas que sí respondieron

### Requirement: Dataset local versionado de AniList

The system SHALL incluir en el bundle un dataset local e inmutable construido a partir de AniList,
comprimido como `dataset.json.gz` y acompañado por un `manifest.json` que declare versión, fecha de
generación, top-N, tamaño de vocabulario, cantidad de obras y checksum SHA-256, y SHALL rechazar un
dataset inválido, corrupto o incompatible sin interrumpir la aplicación. El dataset SHALL contener
tags/géneros/demografía, popularidad, volúmenes, `isAdult` y el identificador de AniList de cada obra.

El dataset SHALL representar los vectores de cada obra de forma **sparse** (solo entradas no nulas,
como mapa `índice→peso`), con **IDF precalculado** y vocabulario de tags podado a 1–2k términos; NO
SHALL serializar arrays densos de floats. El dataset SHALL limitarse a un top-N de obras por
popularidad (default 5000, el tope de un walk de `Page` de AniList; 10k requiere particionar consultas).

#### Scenario: Dataset válido disponible

- **WHEN** la app arranca con un dataset local válido
- **THEN** el motor de recomendaciones puede usarlo sin hacer requests a AniList

#### Scenario: Dataset inválido o ausente

- **WHEN** el dataset no existe, no parsea, o su checksum/versión no coinciden
- **THEN** la app registra el error y continúa con el flujo de recomendaciones actual (AniList en vivo y motor local), sin romper la UI

#### Scenario: Representación sparse acotada

- **WHEN** se genera el dataset
- **THEN** cada vector de obra contiene solo entradas no nulas, el IDF está precalculado y el vocabulario está podado, de modo que el `.json.gz` se mantiene bajo el presupuesto de tamaño

### Requirement: Motor de similitud local low-end

The system SHALL calcular recomendaciones en JavaScript puro, sin GPU ni modelos neuronales, usando
similitud de coseno entre el vector de gustos del perfil y los vectores sparse del dataset, con
memoria acotada y carga lazy del `.json.gz`. El vector del perfil SHALL construirse a partir de las
obras owned, resolviendo el id de AniList por `MangaExternalRef` cuando exista.

#### Scenario: Recomendar sin red

- **WHEN** el perfil tiene obras y el dataset local está disponible, pero no hay conexión
- **THEN** `recommendation:get` devuelve hasta `limit` candidatas ordenadas por similitud, sin consultar AniList

#### Scenario: Perfil sin vínculos externos

- **WHEN** las obras owned no tienen `MangaExternalRef`
- **THEN** el vector se arma con los tokens del motor local (título, editorial, géneros) y la recomendación sigue funcionando

### Requirement: Orquestación de fuentes con fallback

The system SHALL resolver las recomendaciones según `recommendations.source` (`auto` por defecto):
usar el dataset local primero, completar con el grafo de AniList si faltan candidatas y, por último,
con el motor local actual. Los filtros de owned, "No viable", "Ya visto" y +18 SHALL aplicarse una
sola vez sobre la lista final.

#### Scenario: Fuente auto con dataset corto

- **WHEN** el dataset local devuelve menos de `limit` candidatas tras los filtros
- **THEN** el sistema completa la lista con AniList en vivo y luego con el motor local, sin duplicar ítems

#### Scenario: Fuente forzada

- **WHEN** `recommendations.source` es `local` o `anilist`
- **THEN** el sistema usa únicamente esa fuente y aplica el fallback solo ante error, informando el estado
