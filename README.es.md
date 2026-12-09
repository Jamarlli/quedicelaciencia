# quedicelaciencia

[English](README.md)

[![CI](https://github.com/Jamarlli/quedicelaciencia/actions/workflows/ci.yml/badge.svg)](https://github.com/Jamarlli/quedicelaciencia/actions/workflows/ci.yml)

**¿Qué dice la ciencia sobre tu pregunta?** Escribes una pregunta (p. ej. *«¿La leche es buena para los huesos?»*) y **[quedicelaciencia](https://quedicelaciencia.pages.dev)** busca papers, clasifica lo que responde cada uno a partir de su abstract y resume la evidencia, ponderada por la calidad de cada estudio y citando los trabajos clave.

![Captura de quedicelaciencia: página de la pregunta «¿La leche es buena para los huesos?»](docs/screenshot.png)

- **Toda la ciencia**: salud, ciencias sociales, física…, en español e inglés.
- **Sin LLM**: la clasificación la hace [Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev), un modelo de decisión de TypeSafe que no genera texto; los resúmenes salen de plantillas.
- **Gratis y abierto**: todo corre en el plan gratuito de Cloudflare. El único coste es Jev, con un tope de 5 €/mes. Licencia MIT.

Qué hace exactamente, sus limitaciones y qué datos guarda están explicados para cualquier persona en las páginas [Cómo funciona](https://quedicelaciencia.pages.dev/es/como-funciona) y [Privacidad](https://quedicelaciencia.pages.dev/es/privacidad) (código: `src/worker/info.ts`).

## Cómo funciona

1. **Plan** (`POST /api/plan`):
   - Traduce la pregunta al inglés (MyMemory desde el navegador o, si falla, Workers AI).
   - Extrae los conceptos y añade sinónimos y términos amplios de MeSH y Wikidata, filtrados con Jev.
   - Detecta la disciplina.
   - Si la misma pregunta ya se buscó en los últimos 30 días, la reutiliza sin coste. Las destacadas en la portada no caducan mientras lo estén.
2. **Búsqueda** en Europe PMC, OpenAlex (desde el navegador, con el cupo de cada persona), Semantic Scholar y, en física e informática, arXiv. Luego:
   - deduplica los resultados y prioriza los de mejor diseño y más citados;
   - en la búsqueda exhaustiva, sigue también las referencias de las revisiones sistemáticas y los temas de los papers relevantes.
3. **Clasificación** (`POST /api/classify`, lotes de 10): Jev decide, para cada abstract:
   - si responde la pregunta;
   - qué responde (sí, no, parcial, sin efecto, no concluyente);
   - el diseño del estudio;
   - si es en humanos.

   Hay preguntas adaptadas para ciencias físicas. De cada paper se consultan también en OpenAlex las retractaciones y el enlace de acceso abierto.
4. **Veredicto** (`src/core/evidence.ts`):
   - cada paper pesa según su diseño, relevancia y confianza;
   - correcciones de fiabilidad: retractados, grupos de autores y desempate por revisiones;
   - un titular según el lado que reúne más peso y una certeza inspirada en GRADE;
   - un resumen en lenguaje llano con citas (`src/core/summary.ts`).

**El navegador orquesta** la búsqueda (`src/core/pipeline.ts`) en trozos pequeños para respetar los límites del plan gratuito de Workers: 10 ms de CPU y 50 peticiones externas por invocación. El Worker (Hono) sirve la API, guarda búsquedas y clasificaciones en **D1** y renderiza las páginas públicas de cada pregunta (`/es/q/…`).

```
src/core/     lógica compartida navegador ↔ Worker (consultas, veredicto, resumen, orquestación, i18n)
src/worker/   API y páginas: fuentes, Jev, D1, límites, gasto, indexación
src/client/   interfaz (esbuild → public/app.js) y panel de administración (public/admin/)
public/       web estática e imágenes para compartir
migrations/   esquema de D1
test/         tests unitarios (Vitest; D1 local con Miniflare); test/live: APIs reales
e2e/          tests de navegador (Playwright)
```

## Arrancarlo en local

Requiere Node ≥ 20. No hace falta ninguna clave: con `PAPERJEV_BACKEND=fake` los papers son reales (Europe PMC) y las clasificaciones, aleatorias y deterministas.

```sh
git clone https://github.com/Jamarlli/quedicelaciencia.git && cd quedicelaciencia
npm install
cp .env.example .env                                   # tal cual: backend fake, sin claves
npx wrangler d1 migrations apply paper-jev --local     # base de datos local
npm run dev                                            # http://127.0.0.1:8787
```

En Windows, clona en una ruta corta (p. ej. `C:\dev\paper-jev`): la base de datos local vive varios niveles por debajo (`.wrangler/state/v3/d1/…`) y, si la ruta completa pasa de 260 caracteres, las migraciones fallan con un «internal error».

Para clasificar con Jev de verdad, pon `PAPERJEV_BACKEND=jev` y `TYPESAFE_API_KEY` en `.env`. El resto de variables están explicadas en `.env.example`: claves de fuentes, topes de gasto, límites por IP, Turnstile y panel de administración.

## Tests

```sh
npm test               # unitarios (sin red ni claves; D1 local en memoria)
npm run typecheck
npm run test:e2e       # navegador contra wrangler dev (backend fake)
npm run test:live      # contra las APIs reales (Europe PMC, traductor y Jev si hay clave)
E2E_BASE_URL=https://… E2E_ACCESS_KEY=… E2E_ADMIN_KEY=… npm run test:e2e   # contra un despliegue
```

## Despliegue

```sh
npx wrangler login
npx wrangler d1 create paper-jev                      # solo la primera vez: pon su id en wrangler.jsonc
npx wrangler d1 migrations apply paper-jev --remote   # tras cada migración nueva
npm run deploy
npx wrangler secret put TYPESAFE_API_KEY              # y el resto de secretos de .env.example
```

**Despliegue automático**: cada push a `main` con el CI en verde se despliega solo (`.github/workflows/deploy.yml`). El workflow aplica las migraciones, publica, comprueba `/api/config` y pasa los tests de navegador contra producción. Necesita dos secretos del repositorio:
- `CLOUDFLARE_API_TOKEN`: plantilla «Edit Cloudflare Workers» más los permisos «D1: Edit» y «Cloudflare Pages: Edit»;
- `CLOUDFLARE_ACCOUNT_ID`.

**Dominio**: la web pública es `https://quedicelaciencia.pages.dev`, un proyecto de Pages (`pages-proxy/`) que reenvía todo al Worker por un *service binding*, así el Worker sigue viendo la IP real de cada visitante. Casi nunca cambia; para publicarlo, desde `pages-proxy/`: `node ../node_modules/wrangler/bin/wrangler.js pages deploy --branch main`. Las páginas pedidas a `*.workers.dev` se redirigen a ese dominio (`CANONICAL_HOST`); la API responde en los dos.

**Cuotas gratuitas de Cloudflare.** El plan gratuito **no cobra**: al superar una cuota devuelve error hasta que se renueva.

| Servicio | Cuota gratuita |
|---|---|
| Workers | 100.000 peticiones/día; 10 ms de CPU por petición |
| D1 | 5 GB; 5 M de filas leídas y 100.000 escritas al día |
| Workers AI (traductor) | 10.000 *neurons*/día |

**Protección del gasto y del uso**:
- **tope mensual de Jev** (`BUDGET_MONTHLY_EUR`; panel en `GET /api/usage` con `x-admin-key`);
- **límites por IP** (la IP nunca se guarda: solo un hash con sal diaria);
- **Turnstile** (captcha invisible);
- **caché** de búsquedas y clasificaciones.

**Estadísticas**: con `WEB_ANALYTICS_TOKEN` (token del sitio en Cloudflare Web Analytics) las páginas cuentan visitas sin cookies ni datos personales, y la página de privacidad lo menciona.

**Administración**: en `/admin/` (con `ADMIN_KEY`) se aprueban las preguntas que se indexan en buscadores y salen en la galería, se ocultan o borran, y se exportan los reportes de «¿Mal clasificado?».

## Créditos

[Europe PMC](https://europepmc.org) (EMBL-EBI), [OpenAlex](https://openalex.org) (OurResearch; incluye datos de Unpaywall), [Semantic Scholar](https://www.semanticscholar.org) (AI2), [arXiv](https://arxiv.org) (*thank you to arXiv for use of its open access interoperability*), [NCBI](https://www.ncbi.nlm.nih.gov) (MeSH, E-utilities), [Wikidata](https://www.wikidata.org), [MyMemory](https://mymemory.translated.net), clasificación con [Jev](https://typesafe.ai) (TypeSafe) y alojamiento en [Cloudflare](https://www.cloudflare.com).

## Contribuir

Lee [CONTRIBUTING.md](CONTRIBUTING.md). Licencia [MIT](LICENSE).
