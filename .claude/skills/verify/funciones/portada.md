# Portada

## Partes
- `public/index.html` para `/` y `/es/`; `public/en/index.html` para `/en/`, generada por `scripts/portada-en.mjs` al compilar (`npm run build:client`), con los textos, `lang` y los metadatos en inglés.
- El título `#hero-title`: en castellano con el ¿ dibujado como el matraz del logo (`svg.q-mark`, y un `¿` oculto para lectores de pantalla); en inglés sin matraz.
- `#ask-home` con `#ask-box` (campo `.field` con `#question` y «Preguntar», y debajo `#busy` con el progreso y «Parar»), los ejemplos `#examples` y `details#options`.
- `form#form` solo lleva Turnstile: el campo y las opciones se unen a él con `form="form"`.
- `#gallery.featured`: preguntas destacadas, en filas `a.q-row` con filetes.
- Metadatos para compartir: `og:image` (`/og.png`, 1200×630) y `og:locale` (`es_ES` / `en_US`).

## Cómo se llega (como usuario)
- Abrir `/es/` o `/en/`, o cambiar de idioma con `#lang-switch`.

## Cómo se maneja
- `goto("/es/")` a 1366×900 y esperar a `#gallery a.q-row`.
- `#hero-title svg.q-mark` (1 en es, 0 en en) y `#hero-title .sr-only` = «¿».
- 4 `#examples button`: `data-q` en `scripts/ejemplos.json` y texto = la etiqueta corta (`ex.N_short`).
- `#ask-end` vacío mide 0 px de alto: no deja hueco.
- Foco: Tab hasta `#question` pone el borde de `.field` en la tinta; Tab hasta `#submit`, contorno de 2 px.
- Fuente: `document.fonts.check("650 16px Geist")` y «Probablemente» mide distinto a 600 y a 650.

## Trampas
- `wrangler dev` no ve `public/en/index.html` si se genera con el servidor arrancado: reinícialo.
- `/api/gallery` se guarda 5 minutos en el navegador: usa un contexto nuevo tras aprobar.
