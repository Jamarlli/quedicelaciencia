# Móvil y tema oscuro

## Partes
- `public/site.css`: tamaños por debajo de 760, 600, 380 y 340 px (cabecera corta con «EN» y «Otra pregunta», logo más pequeño, respuesta a 48 y 42 px) y tokens del tema oscuro con `prefers-color-scheme`.
- La respuesta (`h2.answer`) lleva la última palabra y el punto en `.nw`, que no se parte.

## Cómo se llega (como usuario)
- Un móvil, o el sistema en modo oscuro.

## Cómo se maneja
- Contexto con `isMobile`, `deviceScaleFactor: 2` y viewport 390×844; `colorScheme: "dark"` para el oscuro.
- Sin scroll horizontal: `document.documentElement.scrollWidth <= innerWidth` a 320, 360, 390 y 1366.
- A 360, `scrollWidth <= clientWidth` en `.nav a`, `.try button`, `#legend button`, `.vlegend > span`, `.q-row .v` y `.answer`, y ninguno se sale de la pantalla.
- `.answer .nw` con una sola caja (`getClientRects().length === 1`) a 360 y 390, y ninguna palabra partida.
- En `/es/q/<slug>` a 390×844, `.vbar` acaba antes de 844 px: pregunta, respuesta, certeza y barra en la primera pantalla.
- Oscuro: fondo de `body` `rgb(17, 19, 18)`, `.brand img` con `currentSrc` en `logo-dark.svg`, `.q-mark .flask` en `rgb(240, 241, 240)` y `.q-mark .dot` en `rgb(16, 163, 127)`.

## Trampas
- Con `setViewportSize` en un contexto de escritorio basta para medir anchos; las capturas del móvil, con `isMobile`.
- A 320 px la cabecera va justa (sobran unos 11 px; a 360, unos 20): un texto más largo en «Otra pregunta» o «New question» la desborda.
