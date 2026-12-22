# Mapa de funciones de quedicelaciencia

Punto de partida de cada recorrido: la copia de la verify arrancada (puerto 8790, backend fake, `ACCESS_KEY=prueba`, `ADMIN_KEY=admin`) y el diagnóstico en verde. Nunca se maneja una copia que no arrancó la verify.

- `pregunta.md`: hacer una pregunta con la clave de acceso.
- `demo-sin-clave.md`: lo que ve un visitante sin clave (ejemplos guardados y rechazo de preguntas nuevas).
- `pagina-publica.md`: la página de cada pregunta, sin JavaScript.
- `galeria.md`: preguntas aprobadas en la portada, según el idioma.
- `portada.md`: la portada en los dos idiomas (título, ejemplos, opciones y destacadas).
- `movil-oscuro.md`: el móvil (390, 360 y 320 px) y el tema oscuro.

Convenciones: selectores por id y atributos estables (`#submit`, `data-q`), esperar a que `#submit` vuelva a estar activo en vez de esperar un tiempo fijo.
