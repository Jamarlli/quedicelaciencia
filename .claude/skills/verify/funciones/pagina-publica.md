# Página pública de una pregunta

## Partes
- `GET /es/q/<slug>` y `/en/q/<slug>`, HTML del Worker (`src/worker/page.ts`) con la mejor búsqueda guardada del slug. No caduca y no pide clave.

## Cómo se llega (como usuario)
- Desde el enlace de compartir tras una búsqueda, la galería de la portada o un buscador.

## Cómo se maneja
- Contexto con `javaScriptEnabled: false`, `goto("/es/q/<slug>")`: HTTP 200, `h1` con la pregunta y `.verdict h2` con el titular.

## Trampas
- Se guarda 10 minutos en la caché del borde: tras cambiar datos puede salir la versión anterior.
- Un slug sin búsqueda da 404 con un botón para hacerla.
