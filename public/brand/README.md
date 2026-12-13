# Marca de quedicelaciencia

## Concepto

Un **¿ que también es un matraz Erlenmeyer**. El cuello es el palo del ¿, y la ladera y la base son la curva, dibujada en recto. El matraz va vacío: la pregunta todavía no tiene respuesta, y la respuesta la ponen los estudios.

- El punto del ¿ es el único detalle en color, en el verde de la web.
- En el icono (favicon e iOS; también el avatar de X, que no está en el repo) se da la vuelta: fondo verde, matraz negro y punto blanco. El punto siempre es la pieza de otro color.
- El logotipo es el texto `quedicelaciencia` en minúsculas, Geist SemiBold (600), convertido a trazados (no depende de que la fuente esté cargada).

## Archivos

| Archivo | Uso |
| --- | --- |
| `logo.svg` | Símbolo + logotipo en horizontal, sobre fondo claro |
| `logo-dark.svg` | Igual, para fondos oscuros (`#0D0D0D`) |
| `mark.svg` | Solo el símbolo, sobre fondo claro |
| `../favicon.svg` | Favicon: cuadrado verde con el símbolo ajustado a la rejilla de 16 px; vale en modo claro y oscuro |
| `../apple-touch-icon.png` | Icono de 180×180 para iOS (fondo verde) |

## Colores

| Uso | Color |
| --- | --- |
| Tinta (matraz y texto) | `#0D0D0D` |
| Punto del ¿ | `#10A37F` |
| En fondo oscuro | matraz y texto `#FFFFFF`, el punto sigue en `#10A37F` |
| Icono | fondo `#10A37F`, matraz `#0D0D0D`, punto `#FFFFFF` |

Los colores de respuesta (no `#E5484D`, parcial `#F5A524`, sin efecto `#6E7F99`) son de la interfaz y **no** se usan en el logo.

## Geometría

- Rejilla de 256 unidades. El trazo mide 32 y es igual en el cuello, la ladera y la base; esquinas exteriores con radio 10; las de dentro, 5; la punta del lado derecho, 6, y el arranque del cuello, 4.
- El lado derecho sube solo un 40 %: esa abertura es lo que hace que se lea ¿ y no un triángulo.
- Favicon: la misma forma ajustada a píxeles enteros a 16 px (trazo de 2 px, punto de 2×2), dentro de un cuadrado verde con radio de 3 px.
- Horizontal: el símbolo mide un 30 % más que el logotipo (de la ascendente a la descendente) y va centrado con él; separación del 42 % del ancho del símbolo. En la cabecera se pinta a 27 px de alto, para que el texto quede del mismo tamaño que antes. En móvil, la portada lo baja a 22 px (regla en `index.html`).

## Tamaños mínimos

- Símbolo: **16 px** (favicon).
- Logo horizontal: **20 px de alto** en pantalla; por debajo, usar solo el símbolo.
- Margen libre alrededor: como mínimo, el alto del punto del ¿.

## No hacer

- No estirarlo ni girarlo: boca abajo se convierte en un ?.
- No usar los colores de respuesta ni pintar el matraz de verde.
- No llenarlo de líquido, ni ponerle burbujas, sombras, degradados o contornos.

## Alternativas descartadas

1. **Burbuja de diálogo con barras** (el logo anterior). Juntaba dos clichés: el bocadillo de chat y el gráfico de barras.
2. **¿ con raya abajo.** A 16 px parecía el símbolo de la silla de ruedas.
3. **Barra del veredicto partida.** Parecía una pastilla.
4. **Tres puntos de certeza.** Parecían el «escribiendo…» de un chat.
5. **¿ matraz redondo con líquido.** De lejos recordaba a una bomba de dibujos.
6. **Erlenmeyer con líquido.** La base quedaba más gruesa que el lado.
