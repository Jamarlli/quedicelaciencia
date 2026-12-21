# Galería de la portada

## Partes
- `POST /api/admin/searches/<slug>` con `x-admin-key` y `{"gallery": 1}` la aprueba; `GET /api/gallery` la lista; la portada solo enseña las preguntas escritas en su idioma (`looksSpanish`), 6 como mucho.
- Al aprobar se guarda el veredicto en `searches` (`verdict_label`, `verdict_certainty`, `verdict_relevant`); `/api/gallery` lo devuelve como `label`, `certainty` y `n_relevant`. Si cambia, se actualiza al pintar la página de la pregunta.

## Cómo se llega (como usuario)
- Javier aprueba en `/admin/`; el visitante ve «preguntas destacadas» bajo la caja de la portada.

## Cómo se maneja
- `fetch` a la API de administración y después un contexto nuevo: `goto("/es/")` y buscar `#gallery a[href="/es/q/<slug>"]`. En `/en/` no debe estar.
- Cada fila (`#gallery a.q-row`) lleva el punto `.pt` del color de la respuesta, la pregunta en `.q`, la línea del veredicto en `.v` («Probablemente no · certeza baja · 9 estudios responden» / «Probably not · low certainty · 9 studies answer») y la flecha.

## Trampas
- Para que `/en/` tenga destacadas hay que aprobar una pregunta escrita en inglés. Si la búsqueda en inglés sale de la caché con la española (misma traducción), pulsa `#refresh` para que tenga su propia página.
- Una fila aprobada antes de guardar el veredicto sale sin `.v`, solo con la pregunta y la flecha: `node scripts/ejemplos.mjs veredicto` lo rellena.
- `/api/gallery` lleva `max-age=300`: en el mismo navegador sigue la lista vieja 5 minutos. Usa un contexto nuevo.
- Con `ACCESS_KEY` activa, el `POST` de administración daba 401 hasta el PR #85: si vuelve a pasar, es una regresión.
