/**
 * Páginas informativas (#20): cómo funciona y limitaciones; privacidad y aviso legal. En español e
 * inglés, renderizadas en el Worker (el contacto sale de CONTACT_EMAIL). Describen lo que la
 * aplicación hace hoy: si cambia el funcionamiento, hay que actualizarlas.
 */

import { type Lang, LANGS, t } from "../core/i18n";
import { esc } from "../core/marcado";
import { headHtml, siteFooter, siteHeader } from "./layout";

export type InfoPage = "how" | "privacy";

export const INFO_PATHS: Record<InfoPage, Record<Lang, string>> = {
  how: { es: "/es/como-funciona", en: "/en/how-it-works" },
  privacy: { es: "/es/privacidad", en: "/en/privacy" },
};


function contact(lang: Lang, email: string): string {
  if (email) return `<a href="mailto:${esc(email)}">${esc(email)}</a>`;
  return lang === "es"
    ? "la dirección de contacto del proyecto (se publicará aquí antes del lanzamiento)"
    : "the project's contact address (to be published here before launch)";
}

const HOW: Record<Lang, { title: string; body: string }> = {
  es: {
    title: "Cómo funciona y limitaciones",
    body: `
<p>quedicelaciencia resume qué dice la literatura científica sobre una pregunta. Busca papers, clasifica automáticamente lo que responde cada uno a partir de su <b>abstract</b> y pondera la evidencia según la calidad del estudio.</p>

<h2>1. De tu pregunta a una búsqueda</h2>
<ul>
  <li>Si la pregunta está en español, se traduce al inglés: primero desde tu navegador con <b>MyMemory</b>; si falla, en nuestro servidor con el traductor de <b>Cloudflare Workers AI</b>.</li>
  <li>Se extraen los conceptos y se añaden sinónimos de <b>MeSH</b> (tesauro de la Biblioteca Nacional de Medicina de EE. UU.) y <b>Wikidata</b>. Un modelo los filtra para quedarse solo con los que significan lo mismo.</li>
</ul>

<h2>2. Búsqueda de papers</h2>
<ul>
  <li>Fuentes: <b>Europe PMC</b> (biomedicina, incluye PubMed), <b>OpenAlex</b> (todas las disciplinas), <b>Semantic Scholar</b> y, en física, matemáticas e informática, <b>arXiv</b>.</li>
  <li>Solo se usan papers con abstract. Si un mismo paper aparece en varias fuentes, se fusiona.</li>
  <li>La <b>búsqueda rápida</b> analiza unos 100 papers: primero los de mayor diseño (revisiones sistemáticas, ensayos) y los más citados. La <b>búsqueda exhaustiva</b> sigue con el resto, con las referencias de las revisiones sistemáticas y con temas relacionados.</li>
</ul>

<h2>3. Clasificación de cada abstract</h2>
<p>Cada abstract lo clasifica <b>Jev</b>, un modelo de decisión de TypeSafe (no es un chatbot ni genera texto). Decide:</p>
<ul>
  <li>si el paper aporta resultados propios que responden a la pregunta;</li>
  <li>qué responde: <i>sí</i>, <i>no</i>, <i>parcial</i>, <i>sin efecto</i> o <i>no concluyente</i>;</li>
  <li>el diseño del estudio (meta-análisis, ensayo aleatorizado, cohorte…);</li>
  <li>si el estudio es en humanos.</li>
</ul>
<p>En ciencias físicas se usan preguntas adaptadas a medidas, límites experimentales y simulaciones.</p>

<h2>4. Veredicto</h2>
<ul>
  <li>Cada paper pesa según su diseño (una revisión sistemática pesa más que un estudio observacional), su relevancia y la confianza de la clasificación. En preguntas de salud, los estudios en animales o in vitro pesan menos.</li>
  <li><b>Correcciones de fiabilidad</b>:
    <ul>
      <li>los papers retractados no cuentan;</li>
      <li>muchos papers del mismo grupo de autores cuentan como menos;</li>
      <li>si los estudios están divididos y hay muchas revisiones sistemáticas, el titular sigue a las revisiones.</li>
    </ul>
  </li>
  <li>El titular refleja qué lado reúne más peso; la <b>certeza</b>, cuánta evidencia hay y lo coherente que es.</li>
  <li>El resumen en lenguaje llano se redacta con plantillas (no con un modelo generativo) y cita los estudios en los que se apoya.</li>
</ul>

<h2>Qué NO es</h2>
<ul>
  <li><b>No es una revisión sistemática</b>. Es un resumen automático, útil para orientarse, que puede equivocarse.</li>
  <li><b>Solo lee abstracts</b>, no el texto completo, y los abstracts a veces exageran o simplifican.</li>
  <li><b>No es consejo médico ni profesional</b>. Para decisiones de salud, consulta a un profesional sanitario.</li>
</ul>

<h2>Limitaciones conocidas</h2>
<ul>
  <li><b>Sesgo de publicación</b>: los resultados positivos se publican más que los negativos.</li>
  <li><b>Idioma</b>: casi toda la literatura indexada está en inglés.</li>
  <li><b>Cobertura</b>: muchas editoriales no comparten sus abstracts, y las fuentes tienen límites de uso. Algunos papers relevantes pueden quedar fuera.</li>
  <li><b>Clasificación automática</b>: Jev comete errores, sobre todo con abstracts ambiguos. Si ves uno, usa «¿Mal clasificado?»: nos ayuda a mejorar.</li>
  <li><b>La pregunta importa</b>: una pregunta vaga o con términos ambiguos da peores resultados.</li>
</ul>

<h2>Créditos</h2>
<p>Gracias a <a href="https://europepmc.org">Europe PMC</a> (EMBL-EBI), <a href="https://openalex.org">OpenAlex</a> (OurResearch; sus datos incluyen los de Unpaywall), <a href="https://www.semanticscholar.org">Semantic Scholar</a> (Allen Institute for AI), <a href="https://www.ncbi.nlm.nih.gov">NCBI</a> (MeSH y E-utilities) y <a href="https://www.wikidata.org">Wikidata</a>. Thank you to arXiv for use of its open access interoperability. Clasificación con <a href="https://typesafe.ai">Jev</a> (TypeSafe). Alojado en Cloudflare. Código abierto con licencia MIT.</p>`,
  },
  en: {
    title: "How it works and limitations",
    body: `
<p>quedicelaciencia summarizes what the scientific literature says about a question. It searches for papers, automatically classifies what each one answers based on its <b>abstract</b>, and weighs the evidence by study quality.</p>

<h2>1. From your question to a search</h2>
<ul>
  <li>If the question is in Spanish, it is translated into English: first from your browser with <b>MyMemory</b>; if that fails, on our server with <b>Cloudflare Workers AI</b>.</li>
  <li>The concepts are extracted and synonyms from <b>MeSH</b> (the US National Library of Medicine thesaurus) and <b>Wikidata</b> are added. A model filters them so that only true synonyms remain.</li>
</ul>

<h2>2. Searching for papers</h2>
<ul>
  <li>Sources: <b>Europe PMC</b> (biomedicine, includes PubMed), <b>OpenAlex</b> (all disciplines), <b>Semantic Scholar</b> and, for physics, mathematics and computer science, <b>arXiv</b>.</li>
  <li>Only papers with an abstract are used. If the same paper appears in several sources, the records are merged.</li>
  <li>The <b>quick search</b> analyses about 100 papers, starting with the strongest designs (systematic reviews, trials) and the most cited. The <b>exhaustive search</b> continues with the rest, the references of systematic reviews and related topics.</li>
</ul>

<h2>3. Classifying each abstract</h2>
<p>Each abstract is classified by <b>Jev</b>, a decision model by TypeSafe (not a chatbot; it does not generate text). It decides:</p>
<ul>
  <li>whether the paper reports its own findings that answer the question;</li>
  <li>what it answers: <i>yes</i>, <i>no</i>, <i>partial</i>, <i>no effect</i> or <i>inconclusive</i>;</li>
  <li>the study design (meta-analysis, randomized trial, cohort…);</li>
  <li>whether it studies humans.</li>
</ul>
<p>For physical-science questions, adapted questions about measurements, experimental limits and simulations are used.</p>

<h2>4. Verdict</h2>
<ul>
  <li>Each paper is weighted by its design (a systematic review weighs more than an observational study), its relevance and the confidence of the classification. In health questions, animal or in vitro studies weigh less.</li>
  <li><b>Reliability corrections</b>:
    <ul>
      <li>retracted papers do not count;</li>
      <li>many papers from the same group of authors count as fewer;</li>
      <li>if studies are divided and there are many systematic reviews, the headline follows the reviews.</li>
    </ul>
  </li>
  <li>The headline reflects which side gathers more weight; the <b>certainty</b> reflects how much evidence there is and how consistent it is.</li>
  <li>The plain-language summary is written from templates (not by a generative model) and cites the studies it relies on.</li>
</ul>

<h2>What it is NOT</h2>
<ul>
  <li><b>It is not a systematic review</b>. It is an automatic summary, useful to get oriented, and it can be wrong.</li>
  <li><b>It only reads abstracts</b>, not full texts, and abstracts sometimes exaggerate or oversimplify.</li>
  <li><b>It is not medical or professional advice</b>. For health decisions, consult a healthcare professional.</li>
</ul>

<h2>Known limitations</h2>
<ul>
  <li><b>Publication bias</b>: positive results are published more often than negative ones.</li>
  <li><b>Language</b>: almost all indexed literature is in English.</li>
  <li><b>Coverage</b>: many publishers do not share their abstracts, and the sources have usage limits. Some relevant papers may be missing.</li>
  <li><b>Automatic classification</b>: Jev makes mistakes, especially with ambiguous abstracts. If you spot one, use “Wrong classification?”: it helps us improve.</li>
  <li><b>The question matters</b>: a vague question or ambiguous terms give worse results.</li>
</ul>

<h2>Credits</h2>
<p>Thanks to <a href="https://europepmc.org">Europe PMC</a> (EMBL-EBI), <a href="https://openalex.org">OpenAlex</a> (OurResearch; its data include Unpaywall's), <a href="https://www.semanticscholar.org">Semantic Scholar</a> (Allen Institute for AI), <a href="https://www.ncbi.nlm.nih.gov">NCBI</a> (MeSH and E-utilities) and <a href="https://www.wikidata.org">Wikidata</a>. Thank you to arXiv for use of its open access interoperability. Classification by <a href="https://typesafe.ai">Jev</a> (TypeSafe). Hosted on Cloudflare. Open source under the MIT license.</p>`,
  },
};

function privacy(lang: Lang, email: string, analytics = false): { title: string; body: string } {
  const who = contact(lang, email);
  if (lang === "es") {
    return {
      title: "Privacidad y aviso legal",
      body: `
<h2>Qué guardamos</h2>
<ul>
  <li><b>Las preguntas y sus resultados</b>: los papers encontrados (con un extracto del abstract, salvo licencia abierta) y sus clasificaciones. Sirven para no repetir el trabajo (una misma pregunta se reutiliza durante 30 días, y las destacadas en la portada, mientras lo estén) y para la página propia de cada pregunta.</li>
  <li><b>Los reportes de «¿Mal clasificado?»</b>: la respuesta que propones y, si lo escribes, tu comentario.</li>
  <li><b>Contadores de uso por hora</b>, para limitar abusos. No guardamos tu IP: solo un resumen cifrado (hash) con una clave secreta que cambia cada día, que no permite identificarte ni seguirte de un día a otro. Se borran a los dos días.</li>
  <li><b>Un contador de visitas</b> propio: la página que abres, la web de la que vienes, el país, si es móvil u ordenador, el tiempo que la tienes a la vista y si haces una pregunta (no su texto). Tampoco guarda tu IP ni usa cookies: cada visitante es un hash con una clave que cambia cada día.</li>
  <li><b>El gasto agregado</b> de los servicios de pago, sin relación con ninguna persona.</li>
</ul>

<h2>Qué no guardamos</h2>
<ul>
  <li>No hay cuentas, ni nombres, ni emails, ni tu IP.</li>
  <li><b>No usamos cookies.</b> Tu navegador guarda en su almacenamiento local el idioma que eliges (y, en la versión de pruebas, la clave de acceso). No sale de tu navegador.</li>
</ul>

<h2>Las búsquedas son públicas</h2>
<p>Cada búsqueda tiene un enlace que cualquiera puede abrir. Las preguntas revisadas pueden aparecer en la portada o en buscadores. <b>No escribas datos personales</b> en la pregunta ni en los comentarios.</p>

<h2>Servicios que intervienen</h2>
<ul>
  <li><b>Cloudflare</b>: aloja la web y la base de datos. Su captcha invisible, Turnstile, comprueba que no eres un robot.${
    analytics ? " Sus estadísticas de visitas (Web Analytics) cuentan páginas vistas sin cookies y sin guardar tu IP." : ""
  }</li>
  <li><b>MyMemory</b> y <b>OpenAlex</b>: tu navegador les envía directamente la pregunta (para traducirla) y la búsqueda, con tu IP, como al visitar cualquier web.</li>
  <li><b>TypeSafe (Jev)</b>: nuestro servidor le envía la pregunta y los abstracts para clasificarlos.</li>
  <li><b>Europe PMC, Semantic Scholar, arXiv, NCBI y Wikidata</b>: nuestro servidor les envía los términos de búsqueda.</li>
</ul>

<h2>Tus derechos</h2>
<p>Puedes pedir que se borre una búsqueda o un reporte, o preguntar cualquier cosa sobre estos datos, escribiendo a ${who}. Como no guardamos datos que te identifiquen, indica el enlace de la búsqueda o el texto del reporte.</p>

<h2>Aviso legal</h2>
<ul>
  <li>La información es un <b>resumen automático</b> de abstracts, sin garantía de exactitud. No es consejo médico ni profesional.</li>
  <li>Los abstracts y los datos de los papers pertenecen a sus autores y editoriales. Se muestra un extracto con enlace al original, salvo si la licencia es abierta.</li>
  <li>El código de quedicelaciencia es abierto, con licencia MIT.</li>
</ul>`,
    };
  }
  return {
    title: "Privacy and legal notice",
    body: `
<h2>What we store</h2>
<ul>
  <li><b>Questions and their results</b>: the papers found (with an excerpt of the abstract, unless its license is open) and their classifications. They avoid repeating work (the same question is reused for 30 days, and featured questions on the home page for as long as they are featured) and power each question's own page.</li>
  <li><b>“Wrong classification?” reports</b>: the answer you propose and, if you write one, your comment.</li>
  <li><b>Hourly usage counters</b>, to limit abuse. We do not store your IP: only an encrypted digest (hash) with a secret key that changes every day, which cannot identify you or follow you from one day to the next. They are deleted after two days.</li>
  <li><b>Our own visit counter</b>: the page you open, the website you come from, your country, whether you use a phone or a computer, how long the page is on screen and whether you ask a question (not its text). It does not store your IP or use cookies either: each visitor is a hash with a key that changes every day.</li>
  <li><b>Aggregate spending</b> on paid services, not linked to anyone.</li>
</ul>

<h2>What we do not store</h2>
<ul>
  <li>No accounts, names, emails or your IP.</li>
  <li><b>We use no cookies.</b> Your browser keeps the language you choose (and, in the test version, the access key) in its local storage. It never leaves your browser.</li>
</ul>

<h2>Searches are public</h2>
<p>Every search has a link that anyone can open. Reviewed questions may appear on the home page or in search engines. <b>Do not write personal data</b> in the question or in comments.</p>

<h2>Services involved</h2>
<ul>
  <li><b>Cloudflare</b>: hosts the website and the database. Its invisible captcha, Turnstile, checks that you are not a robot.${
    analytics ? " Its visitor statistics (Web Analytics) count page views without cookies and without storing your IP." : ""
  }</li>
  <li><b>MyMemory</b> and <b>OpenAlex</b>: your browser sends them the question (to translate it) and the search directly, with your IP, as when visiting any website.</li>
  <li><b>TypeSafe (Jev)</b>: our server sends it the question and the abstracts to classify them.</li>
  <li><b>Europe PMC, Semantic Scholar, arXiv, NCBI and Wikidata</b>: our server sends them the search terms.</li>
</ul>

<h2>Your rights</h2>
<p>You can ask us to delete a search or a report, or ask anything about these data, by writing to ${who}. Since we store nothing that identifies you, include the search link or the report text.</p>

<h2>Legal notice</h2>
<ul>
  <li>The information is an <b>automatic summary</b> of abstracts, with no guarantee of accuracy. It is not medical or professional advice.</li>
  <li>Abstracts and paper data belong to their authors and publishers. An excerpt with a link to the original is shown, unless the license is open.</li>
  <li>quedicelaciencia's code is open source under the MIT license.</li>
</ul>`,
  };
}

// Lo propio de las páginas de texto; el resto, en /site.css
const STYLE = `
  main.col { padding-top: 56px; }
  main.col > * { max-width: var(--read); }
  h1 { margin: 0 0 16px; font-size: 46px; line-height: 1.08; font-weight: 600; letter-spacing: -0.03em; text-wrap: balance; }
  h2 { margin: 48px 0 8px; font-size: 22px; line-height: 1.25; font-weight: 600; letter-spacing: -0.015em; }
  p, li { color: var(--muted); }
  b { color: var(--ink); font-weight: 500; }
  li { margin: 6px 0; }
  main a { color: var(--accent-ink); }
  .more { margin-top: 48px; padding-top: 16px; border-top: 1px solid var(--line); font-size: 15px; }
  @media (max-width: 600px) { main.col { padding-top: 28px; } h1 { font-size: 34px; } }
`;

export function renderInfoPage(page: InfoPage, lang: Lang, origin: string, email = "", analytics = false): string {
  const content = page === "how" ? HOW[lang] : privacy(lang, email, analytics);
  const other: Lang = lang === "es" ? "en" : "es";
  const alternates = Object.fromEntries(LANGS.map((l) => [l, `${origin}${INFO_PATHS[page][l]}`])) as Record<Lang, string>;
  const links = (["how", "privacy"] as InfoPage[])
    .map((p) => `<a href="${INFO_PATHS[p][lang]}">${p === "how" ? HOW[lang].title : privacy(lang, email).title}</a>`)
    .join(" · ");
  const description = t(lang, page === "how" ? "info.how_description" : "info.privacy_description");
  return `${headHtml({ lang, title: `${content.title} — quedicelaciencia`, description, url: alternates[lang], origin, alternates, index: true, ogType: "website", style: STYLE })}
<body>
${siteHeader(lang, INFO_PATHS[page][other])}
<main class="col">
  <h1>${esc(content.title)}</h1>
  ${content.body}
  <p class="more">${links}</p>
</main>
${siteFooter(lang)}
</body>
</html>`;
}
