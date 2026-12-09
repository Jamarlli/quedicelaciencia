# Cómo contribuir

¡Gracias por querer mejorar quedicelaciencia! Issues, commits y PR están en español, aunque puedes escribir en inglés.

## Antes de empezar

- Para errores o ideas, **abre un issue** con la plantilla que corresponda. Si es un fallo de clasificación concreto, usa el enlace «¿Mal clasificado?» de la web: queda registrado con el paper y la pregunta.
- Para cambios grandes, coméntalo antes en un issue para acordar el enfoque.

## Flujo de trabajo

1. Una rama por issue (`issue-<n>-<tema>`) desde `main`.
2. Cambios pequeños y con tests. `npm test` y `npm run typecheck` deben pasar; el CI los ejecuta en cada PR.
3. PR con `Closes #<n>`, explicando qué cambia, por qué y cómo se ha probado. Si el cambio afecta a la calidad de los veredictos, incluye una medición antes/después.
4. Se integra con *squash merge*.

## Principios del proyecto

- **Coste 0 € salvo Jev** (con tope de 5 €/mes): nada de servicios de pago ni LLM generativos.
- **Plan gratuito de Cloudflare**: 10 ms de CPU y 50 peticiones externas por invocación del Worker. Mide la CPU si tocas el Worker.
- **Neutralidad**: las reglas del veredicto se basan en señales verificables (diseño, retractaciones, grupos de autores…), no en juicios previos sobre temas.
- **Privacidad**: no guardar datos personales. Si añades algo que se guarde o se envíe a un tercero, actualiza `src/worker/info.ts` (página de privacidad).
- **Bilingüe**: los textos visibles van en `src/core/i18n.ts`, en español e inglés.

## Arrancar en local

Consulta el [README](README.md#arrancarlo-en-local): con el backend `fake` no necesitas ninguna clave.

## Licencia

Al contribuir, aceptas que tu aportación se publique con la [licencia MIT](LICENSE) del proyecto.
