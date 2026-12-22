---
name: verify
description: Comprueba quedicelaciencia (paper-jev) de verdad: arranca una copia local aislada del Worker (wrangler dev, backend fake, sin Jev), la recorre en el navegador como un visitante con y sin clave de acceso y guarda capturas en .verify/. Úsala antes de dar por hecho cualquier cambio que se vea en la web, la API o las páginas de las preguntas.
---

# Verify de quedicelaciencia

La superficie principal es la web (portada `/es/`, `/en/` y páginas públicas `/es/q/<slug>`). La API (`/api/*`) se ve a través de ella. El panel `/admin/` y el despliegue en producción quedan fuera: la producción la comprueban los tests de navegador del workflow Deploy.

## Arrancar

Copia propia en el puerto 8790, con la base de datos en una carpeta nueva y sin Jev ni claves de fuentes de pago (`wrangler dev` lee `.env`: las `--var` vacías las anulan). Lo que sí sale a la red: las fuentes sin clave (Europe PMC, OpenAlex, arXiv), MeSH y el traductor Workers AI de la cuenta de Cloudflare, que en remoto consume del cupo diario gratuito.

```powershell
$P = "$env:TEMP\verify-paperjev-$(Get-Date -Format yyyyMMddHHmm)"
npx wrangler d1 migrations apply paper-jev --local --persist-to $P
npx wrangler dev --port 8790 --ip 127.0.0.1 --persist-to $P --var PAPERJEV_BACKEND:fake --var ACCESS_KEY:prueba --var ADMIN_KEY:admin --var TYPESAFE_API_KEY: --var OPENALEX_API_KEY: --var SEMANTIC_SCHOLAR_API_KEY: --var NCBI_API_KEY: --var TURNSTILE_SITE_KEY:1x00000000000000000000AA --var TURNSTILE_SECRET:1x0000000000000000000000000000000AA
```

Lánzalo en segundo plano. Está listo cuando el log dice `Ready on http://127.0.0.1:8790` y `GET /api/config` devuelve 200 (la primera vez compila `public/app.js` con `npm run build:client`). Se para deteniendo esa tarea, nunca matando procesos por nombre.

## Diagnóstico

`curl http://127.0.0.1:8790/api/config` debe dar `"backend":"fake"` y `"access_required":true`. Si da otro backend o no exige clave, esa copia no la arrancaste tú: no la manejes.

## Manejar

`node .claude/skills/verify/recorrer.mjs .verify/<fecha>` (Playwright 1.65.2 con sandbox; la primera vez, `npx playwright install chromium`). Variables opcionales: `BASE_URL`, `ACCESS_KEY` y `ADMIN_KEY` si arrancaste con otras. Necesita una base de datos nueva: si la pregunta de la leche ya está guardada, no hay búsqueda que comprobar. Recorre las funciones de `funciones/` en este orden: pregunta con clave (lanzada con Enter) → ejemplo sin clave (con «¿Mal clasificado?») → pregunta nueva sin clave → página pública sin JavaScript → galería → la misma pregunta en inglés, aprobada → portada → móvil y oscuro → anchos → imágenes y metadatos para compartir. Tarda 2-4 minutos: las búsquedas van de verdad a Europe PMC, OpenAlex y arXiv.

Selectores reales: `input[name=question]`, `#submit` («Preguntar», desactivado mientras busca), `#options summary`, `input[name=limit]` e `input[name=title_abs_only]` (fuera del formulario, con `form="form"`), `#examples button[data-q]`, `#ask-home`, `#ask-end` y `#ask-box` (el campo y el progreso, que bajan al final con resultados), `#busy` y `#stop`, `#verdict h2`, `#rows > li`, `#legend button[aria-pressed]`, `#refresh`, `#exhaustive`, `#error`, `#share-url`, `#gallery a.q-row` (con `.pt` y `.v`), `#rows button.report` y su `form.report-form`; en la página pública, `.verdict h2.answer`, `.vbar` y `#top .count` con `ol.papers > li`.

## Prueba

En `.verify/<fecha>/` (ignorada por git), y `resultado.json` con cada comprobación (`ok`, `detail`). El script sale con código 1 si alguna falla. Enseña las capturas, no el código.

- `01-con-clave.png` a `05-galeria-es.png`: el recorrido de las funciones.
- De la `06` a la `17`, sin el aviso del modo fake (en producción no sale).
- `06-portada-es.png` y `07-portada-en.png`, a 1366 en claro.
- `08` a `15`: el resultado del ejemplo en el cliente y la página pública, a 1366 y a 390 (móvil), en claro y oscuro (`08-resultado-1366-claro.png` … `15-publica-390-oscuro.png`).
- `16-portada-390-claro.png` y `17-portada-390-oscuro.png`.
- `18-respuestas-360.png`: las 8 respuestas en los dos idiomas, en `respuestas.html` (también en la carpeta) con `site.css`.
- `og.png` y `es-no_effect.png`, copiadas del servidor.

Además de que cada paso funcione, comprueba: el foco sigue en el campo tras Enter y al teclear mientras llegan resultados; `/api/search` va con `title_abs_only` y salen tantos papers como el límite; el matraz solo en castellano; los ejemplos son preguntas de `scripts/ejemplos.json` con su etiqueta corta; las destacadas con punto, línea del veredicto y flecha en los dos idiomas; foco visible; Geist cargada con su eje de peso; en oscuro, fondo, logo y matraz; sin scroll horizontal a 320, 360, 390 y 1366 en la portada, el resultado, las páginas públicas y las informativas; a 360 nada se sale de su caja y la respuesta no se parte; la barra de la página pública cabe en la primera pantalla del móvil; el número de «Estudios con más peso» es el de filas; las imágenes miden 1200×630; `og:image` y `og:locale` en `/es/`, `/en/` y `/es/como-funciona`.

## Limpiar

Para la tarea de `wrangler dev` que arrancaste y borra su carpeta `$P` (ruta absoluta). `.verify/` se queda.

## Ayudantes

- `recorrer.mjs`: el recorrido de arriba. Para la comprobación del foco retrasa 4 s el segundo lote de `/api/classify` en esa pestaña.
- `scripts/ejemplos.mjs` (del repo): analiza las preguntas de ejemplo; con `BASE_URL=http://127.0.0.1:8790 ACCESS_KEY=prueba ADMIN_KEY=admin EXHAUSTIVA=false` sirve también contra esta copia. El modo `veredicto` recalcula el veredicto guardado de las destacadas.
