# Hacer una pregunta (con clave)

## Partes
- Plan (`POST /api/plan`), búsqueda en las fuentes, clasificación por lotes y veredicto.
- Búsqueda exhaustiva opcional (`#exhaustive`) y «Actualizar» (`#refresh`) para una pregunta guardada.

## Cómo se llega (como usuario)
- Abrir `/es/?key=prueba` (la clave se recuerda en `localStorage`), escribir la pregunta y pulsar «Preguntar» (o Enter).

## Cómo se maneja
- `page.goto("/es/?key=prueba")`, `fill("input[name=question]", …)`, `click("#options summary")`, `fill("input[name=limit]", "15")`, `click("#submit")`. Las opciones y el campo están fuera de `form#form` y se unen a él con `form="form"`: `new FormData(form)` los lee igual.
- Esperar a que `#submit` deje de estar desactivado. Debe haber texto en `#verdict h2`, filas en `#rows > li` y la URL de la página en `#share-url`.

## Trampas
- Con los primeros resultados el campo (`#ask-box`, con el progreso y «Parar») baja de `#ask-home` a `#ask-end`, al final de la página. El foco tiene que seguir en él.
- La petición a `/api/search` no lleva el límite (se aplica al juntar los papers): para comprobarlo, cuenta `#rows > li`.
- Con el límite por defecto (100 papers) tarda 2-3 minutos en local.
- Si la pregunta ya estaba guardada en los últimos 30 días, sale de la caché: aparece `#refresh` y no se vuelve a buscar.
- En modo fake los veredictos son aleatorios: no compruebes el titular, solo que existe.
