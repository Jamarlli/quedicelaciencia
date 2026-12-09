# Marca de quedicelaciencia

## Concepto

Una **burbuja de diálogo** (la pregunta que hace cualquier persona) que contiene
**tres barras de evidencia** (lo que responden los papers). La barra más alta, en
verde, es la respuesta: lo que dice la mayoría de los estudios.

- Pregunta → evidencia → respuesta, en un solo símbolo.
- Sobrio y amable: formas redondeadas, un solo color de acento, nada alarmista.
- El logotipo es el texto `quedicelaciencia` en minúsculas, Geist SemiBold (600),
  convertido a trazados (no depende de que la fuente esté cargada).

## Archivos

| Archivo | Uso |
| --- | --- |
| `logo.svg` | Símbolo + logotipo en horizontal, sobre fondo claro |
| `logo-dark.svg` | Igual, para fondos oscuros (`#0D0D0D`) |
| `mark.svg` | Solo el símbolo (32×32) |
| `../favicon.svg` | Favicon; cambia a versión clara si el navegador está en modo oscuro |
| `../apple-touch-icon.png` | Icono de 180×180 para iOS (fondo blanco) |

## Colores

| Uso | Color |
| --- | --- |
| Tinta (burbuja y texto) | `#0D0D0D` |
| Acento (barra de respuesta) | `#10A37F` |
| Fondo / barras sobre la burbuja | `#FFFFFF` |
| En fondo oscuro: burbuja y texto | `#FFFFFF`, barras `#0D0D0D` |

El verde es el único color de la marca. Los colores de respuesta
(no `#E5484D`, parcial `#F5A524`, sin efecto `#6E7F99`) son de la interfaz y
**no** se usan en el logo.

## Geometría

- Rejilla de 32×32 unidades, pensada para caer en píxeles enteros a 16 y 32 px:
  cuerpo de la burbuja de x 2–30, y 2–24, radio 6, cola hacia abajo a la izquierda.
- Barras de 4 unidades de ancho con 2 de separación (2 px y 1 px a 16 px),
  alturas 6 / 10 / 14.
- Logotipo: texto a 30 unidades, separado 9 unidades del símbolo, con la altura
  de la x centrada en el cuerpo de la burbuja.

## Tamaños mínimos

- Símbolo: **16 px** (favicon). A 16 px las tres barras siguen separadas.
- Logo horizontal: **20 px de alto** en pantalla; por debajo, usar solo el símbolo.
- Margen libre alrededor: al menos la mitad del alto del símbolo.

## No hacer

- No cambiar el verde por otro color ni colorear las barras con los colores de respuesta.
- No añadir sombras, degradados ni contornos.
- No deformar ni reordenar las barras.

## Alternativas descartadas

1. **Anillo con punto verde** (el marcador provisional). Limpio y legible, pero
   genérico: recuerda a un botón de grabar o a una diana y no cuenta nada de
   preguntas ni de evidencia.
2. **Burbuja con punto verde** (rectangular y redonda). Transmite «conversación»,
   pero no «ciencia». La versión redonda se parece demasiado al icono de WhatsApp.
3. **Signo de interrogación con punto verde.** Muy directo, pero a 16 px el trazo
   queda fino y pierde presencia junto a otras pestañas.
4. **Lupa con punto.** Se lee como «buscar» en cualquier web; poco distintiva.
5. **Burbuja redonda con barras** y **burbuja en contorno con barras**: la redonda
   deja poco espacio para las barras y a 16 px se emborrona; la de contorno se ve
   recargada a tamaño pequeño. Se eligió la burbuja rellena alineada a la rejilla.
