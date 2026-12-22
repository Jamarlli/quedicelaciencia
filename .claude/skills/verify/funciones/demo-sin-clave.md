# Demo sin clave

## Partes
- Botones de ejemplo de la portada (`#examples button[data-q]`): la etiqueta corta («Leche y huesos») y en `data-q` la pregunta guardada exacta de `scripts/ejemplos.json`.
- `POST /api/plan` sin clave: devuelve cualquier búsqueda guardada de esa pregunta, por antigua que sea, buscándola por la traducción al inglés o por el texto exacto (con preferencia por la escrita igual, para que cada idioma reciba la suya); si no hay ninguna, 401 con el mensaje `api.access`.
- Sin clave no se pintan `#refresh` ni `#exhaustive`.
- «¿Mal clasificado?» (`button.report`) sí funciona sin clave: `/api/feedback` no la pide y tiene su propio límite por IP.

## Cómo se llega (como usuario)
- Abrir `/es/` en un navegador sin la clave y pulsar un ejemplo, o escribir la pregunta.

## Cómo se maneja
- Contexto nuevo de Playwright (sin `localStorage`). `click('#examples button[data-q="¿La leche es buena para los huesos?"]')` y esperar a `#submit`.
- Debe haber `#verdict h2` y `#rows > li`; `#error` oculto; ni `#refresh` ni `#exhaustive`.
- Reporte: `click("button.report")`, elegir una respuesta y enviar. Debe salir el agradecimiento, no un error.
- Pregunta nueva: `fill` con otra y `click("#submit")`. `#error` debe contener «clave de acceso».

## Trampas
- Necesita que antes se haya hecho esa pregunta con clave (`pregunta.md`). Si no, el ejemplo da el error: es lo correcto, no un fallo.
- Con una sesión anterior con `?key=` el navegador recuerda la clave: usa siempre un contexto nuevo.
