# Disponibilidad editorial — análisis de robots y ToS

> Fecha de relevamiento: **2026-12-05**. Alcance: Ivrea (Argentina), Ovni Press y Panini
> (Argentina/España). Solo se leyeron páginas públicas de `robots.txt`, términos de uso y la home
> para ubicar los enlaces legales; **no** se scrapearon catálogos ni se sortearon protecciones.
> Este documento acompaña al change aspec `disponibilidad-editorial` (issue #159, padre #141).

## Resumen

| Editorial | Dominio | `robots.txt` | Términos de uso | Límites / auth | API o feed oficial | Veredicto |
|---|---|---|---|---|---|---|
| **Ivrea (AR)** | `ivrea.com.ar` | No existe (devuelve la home) | No publica ToS; footer "© Sibiu Producciones SAS — Todos los derechos reservados" | Sin API; compra derivada a terceros; no publica stock online | No | **Requiere permiso** · y **sin stock online** → carga manual/curada |
| **Ovni Press (retail)** | `ovnipress.net` | Permite catálogo y fichas; solo bloquea admin/carrito/búsqueda; sitemap público | El retail solo publica Política de Privacidad; el mayorista tiene ToS de uso personal/no comercial | Tiendanube: API con credenciales (no feed abierto); sitemap + JSON-LD público | No (abierto) | **Requiere permiso** · **candidata técnica principal** para scraping acotado |
| **Ovni Press (mayorista)** | `ovnipressmayorista.net` | PrestaShop `Disallow: /` (+ Cloudflare `Allow: /`): ambiguo/restrictivo | ToS: uso "exclusivamente privado y no comercial"; prohíbe reproducción y uso comercial sin autorización | PrestaShop; foco mayorista (mínimo 20 unidades) | No | **No usar para crawleo** (reglas restrictivas/ambiguas) |
| **Panini (AR)** | `tiendapanini.com.ar` | Bloquea `/*?`, `/catalog/`, `/customer/`, `/checkout/`, `/catalogsearch/` | ToS: prohíbe copiar/reproducir/distribuir salvo uso personal | Sin API/feed; tienda en mantenimiento (503) al relevar | No | **No viable automatizado / requiere permiso** |
| **Panini (ES)** | `panini.es` | Bloquea listados/paginación (`*product_list_*`, `*pnn_*`, `*price=*`) y bots; sitemap público | ToS del grupo: prohibido copiar/publicar/distribuir; solo uso personal; prohíbe uso comercial | Sin API/feed; catálogo grande (miles de refs.) | No | **No viable automatizado / requiere permiso** |

## Detalle y evidencia

### Ivrea (Argentina) — `https://www.ivrea.com.ar/`

- **robots.txt** — `https://www.ivrea.com.ar/robots.txt` (consultado 2026-12-05): responde
  `200 text/html` y devuelve el mismo HTML de la home (soft-404 de WordPress), es decir **no hay
  `robots.txt`**. Tampoco hay sitemap (`/sitemap.xml` y `/wp-sitemap.xml` devuelven HTML).
  Al no existir `robots.txt`, el estándar no impone restricciones de crawleo, pero eso no concede
  licencia de reutilización.
- **Términos de uso** — no hay página de términos/aviso legal. Las rutas candidatas
  (`/terminos-y-condiciones`, `/aviso-legal`, `/politica-de-privacidad`, `/legal`) devuelven todas el
  mismo HTML de la home (≈143.939 bytes) = soft-404. El footer solo declara
  **"© Sibiu Producciones SAS - Todos los derechos reservados."** → derechos reservados, sin licencia
  de reutilización de datos.
- **Stock / límites / API** — el sitio es catálogo + calendario de salidas. La compra se deriva a
  comiquerías/librerías y a una tienda de terceros; **no publica stock ni precio propio**. Sin API ni
  feed. Contacto de distribución: `distribucion@ivrea.com.ar`.
- **Veredicto: requiere permiso.** Además, como no hay dato de stock online (solo "en catálogo" y
  fechas de salida), la disponibilidad real debe cubrirse con **carga manual/curada**.

### Ovni Press — retail `https://www.ovnipress.net/` y mayorista `https://www.ovnipressmayorista.net/`

- **robots.txt (retail)** — `https://www.ovnipress.net/robots.txt` (consultado 2026-12-05):
  `200 text/plain`, plataforma Tiendanube. `User-agent: *` **permite** catálogo y fichas de producto;
  deshabilita `/admin/`, `/account/`, `/checkout/`, `/search/`, `/comprar*/` y variantes. Declara
  `Sitemap: https://www.ovnipress.net/sitemap.xml.gz`.
- **robots.txt (mayorista)** — `https://www.ovnipressmayorista.net/robots.txt` (consultado
  2026-12-05): PrestaShop + Cloudflare Managed content. El bloque PrestaShop declara
  `User-agent: *` / `Disallow: /` (con `Allow` solo para assets) mientras Cloudflare agrega
  `Allow: /`; reglas contradictorias y restrictivas → **no usar para crawleo**.
- **Dato estructurado** — las fichas del retail exponen JSON-LD `schema.org/Product` con `price` y
  `availability` (p. ej. `https://schema.org/InStock`). Técnicamente el dato de disponibilidad/precio
  es parseable sin DOM complejo.
- **Términos de uso** — el retail (`ovnipress.net`) solo publica **Política de Privacidad**, sin
  términos de uso. El sitio mayorista sí publica Términos y Condiciones
  (`https://www.ovnipressmayorista.net/content/3-terminos-y-condiciones`, consultado 2026-12-05):
  _"Ud. sólo podrá utilizar la información y materiales contenidos en el Sitio Web exclusivamente con
  fines privados y no comerciales... no podrán ser utilizados, copiados, reproducidos... para un uso
  distinto del estrictamente personal"_, y prohíbe _"Hacer uso comercial del Sitio Web sin
  autorización previa, por escrito"_. El ToS del mayorista nombra a **Buenavida Emprendimientos S.A.**,
  mientras que el footer dice **OVNI PRESS S.R.L.**; no se afirma que sea la misma entidad: por
  precaución se aplica al grupo como criterio conservador.
- **Límites / API** — Tiendanube ofrece Storefront/Admin API, pero **requiere credenciales de app**;
  no es un feed abierto. Hay sitemap público.
- **Veredicto: requiere permiso.** Es, sin embargo, la **candidata técnica principal** para un
  scraping acotado *si se obtiene permiso escrito* (robots permisivo + sitemap + JSON-LD de stock).

### Panini (Argentina) — `https://tiendapanini.com.ar/`

- **robots.txt** — `https://tiendapanini.com.ar/robots.txt` (consultado 2026-12-05):
  `200 text/plain`. Deshabilita `/index.php/`, `/*?` (todo query string), `/catalog/`, `/customer/`,
  `/checkout/`, `/review/`, `/catalogsearch/`; deja accesibles fichas de producto directas.
- **Términos de uso** — la ruta `https://tiendapanini.com.ar/terminos-y-condiciones` **no fue
  accesible al relevar**: la tienda respondía `503 Tienda en mantenimiento`. El texto citado proviene
  de una copia cacheada/indexada de esa misma página devuelta por una búsqueda web el 2026-12-05, no de
  un fetch directo: _"Queda prohibido copiar, reproducir, volver a publicar, descargar, enviar,
  transmitir o distribuir el material de la Aplicación en cualquier forma, salvo que sea para uso
  personal."_ y _"Toda la información contenida en el sitio web... están reservados y protegidos."_ →
  reutilización de datos prohibida sin autorización (no re-verificado por fetch directo).
- **Estado** — al relevar, la tienda respondía `503 Tienda en mantenimiento`.
- **Ojo** — `tiendapaniniargentina.com` es un **distribuidor tercero** (NEW RITA S.A.), no el editor;
  queda fuera de alcance.
- **Límites / API** — sin API ni feed público.
- **Veredicto: no viable automatizado / requiere permiso.** Solo carga manual o convenio.

### Panini (España) — `https://www.panini.es/`

- **robots.txt** — `https://www.panini.es/robots.txt` (consultado 2026-12-05): `200 text/plain`;
  declara sitemaps; deshabilita `/customer/account`, `/checkout/`, `/catalogsearch/result/`,
  `*product_list_*`, `*pnn_*` (paginación), `*price=*` y `*skip_default_filters=*`, además de
  bloquear bots de terceros (AhrefsBot, SemrushBot, etc.). Restringe listados/paginación y filtros;
  las fichas y el sitemap quedan accesibles.
- **Términos de uso** — `https://legals.paninigroup.com/en_GB/conditions/paninigroup` (consultado
  2026-12-05). La página es una SPA (Nuxt): el texto no viene en el HTML servido, por lo que el fetch
  directo solo devuelve el shell. La cita proviene de una copia cacheada/indexada de esa página
  devuelta por una búsqueda web el 2026-12-05 y **no se pudo re-verificar por fetch directo**: _"It is
  prohibited to copy, reproduce, publish, post or distribute by other means or on other websites or
  applications material taken from this Website, which is available for your personal use only."_ y
  _"It is prohibited to use this Application for commercial purposes..."_ → reutilización prohibida
  sin autorización. (Algunas páginas legales devuelven `403` a clientes que no son navegador; no se
  insistió.)
- **Límites / API** — sin API ni feed público; catálogo grande.
- **Veredicto: no viable automatizado / requiere permiso.**

## Short-list recomendada

1. **Carga manual/curada como base desde el primer día** para las tres editoriales. Es siempre
   admisible porque usa datos propios y observables (p. ej. "en catálogo", "última salida", "tomo
   agotado/reedición"), sin copiar material con copyright ni depender de scraping.
2. **Scraping acotado solo con permiso escrito**, empezando por **Ovni Press (retail)**: es la única
   con `robots.txt` permisivo para catálogo, sitemap público y `availability`/`price` en JSON-LD.
3. **Ivrea y Panini (AR/ES) fuera del scraping automatizado.** Ivrea no publica stock online (solo
   catálogo y calendario) y Panini prohíbe expresamente la reproducción/reutilización en sus ToS. Se
   cubren con carga manual.
4. **Pedir permiso formal antes de cualquier scraper**: Ivrea (`distribucion@ivrea.com.ar`), y los
   canales de contacto/legales de Ovni Press y Panini. Sin respuesta favorable, la fuente se queda en
   manual/curada.

> Mientras no haya permiso escrito, la recomendación es **no implementar scrapers** y sostener la
> disponibilidad como dato **opcional, informativo y de carga curada**, tal como define el change.
