/**
 * Indexación selectiva (#18): todas las búsquedas tienen enlace, pero solo algunas se indexan en
 * buscadores, para no asociar al proyecto páginas basura u ofensivas.
 *
 * - Por defecto, una pregunta se indexa solo si se aprueba en el panel (`indexable`).
 * - Con AUTO_INDEX=true, además, las que cumplen criterios estrictos: bastante evidencia, certeza
 *   moderada o alta, y sin términos de la lista de bloqueo.
 */

// Temas que requieren revisión humana antes de indexarse (ES/EN): contenido sexual, violencia,
// odio, drogas, autolesiones y colectivos que suelen ser blanco de desinformación. No bloquean la
// búsqueda ni el enlace, solo la indexación automática.
const BLOCKLIST =
  /\b(sex|sexo|sexual|porn|porno|pornograf\w*|nude|desnud\w*|suicid\w*|self[- ]harm|autolesi\w*|kill|matar|asesin\w*|murder|weapon|arma|armas|bomb|bomba|terror\w*|nazi\w*|hitler|rac(e|ism|ist)|raza|racis\w*|jew\w*|jud[ií]\w*|muslim\w*|musulm\w*|gay|lesbian\w*|trans(gender)?|inmigrant\w*|immigrant\w*|cocaine|coca[ií]na|heroin\w*|hero[ií]na|meth|methamphetamine|metanfetamina|fentanyl|fentanilo)\b/i;

export const AUTO_INDEX_MIN_RELEVANT = 30;
const AUTO_INDEX_CERTAINTY = new Set(["alta", "moderada"]);

export function isBlocked(question: string): boolean {
  return BLOCKLIST.test(question.normalize("NFKD").replace(/[̀-ͯ]/g, ""));
}

/** ¿Se puede indexar sin aprobación? (solo si AUTO_INDEX está activado) */
export function autoIndexable(o: { question: string; n_relevant: number; certainty: string }): boolean {
  return o.n_relevant >= AUTO_INDEX_MIN_RELEVANT && AUTO_INDEX_CERTAINTY.has(o.certainty) && !isBlocked(o.question);
}

export function shouldIndex(o: { approved: boolean; hidden: boolean; autoIndex: boolean; question: string; n_relevant: number; certainty: string }): boolean {
  if (o.hidden) return false;
  return o.approved || (o.autoIndex && autoIndexable(o));
}

export function robotsTxt(origin: string): string {
  return `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin/\nSitemap: ${origin}/sitemap.xml\n`;
}

// Páginas informativas (#20), en español e inglés
const INFO: [string, string][] = [
  ["/es/como-funciona", "/en/how-it-works"],
  ["/es/privacidad", "/en/privacy"],
];

const xmlEsc = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

/** sitemap.xml: la portada y cada pregunta indexable, en español e inglés (con alternativas hreflang). */
export function sitemapXml(origin: string, pages: { slug: string; updated_at: number }[]): string {
  const url = (loc: string, lastmod?: number, alt?: string) =>
    `  <url><loc>${xmlEsc(loc)}</loc>${lastmod ? `<lastmod>${new Date(lastmod).toISOString().slice(0, 10)}</lastmod>` : ""}${alt ?? ""}</url>`;
  const alts = (path: (lang: string) => string) =>
    ["es", "en"].map((l) => `<xhtml:link rel="alternate" hreflang="${l}" href="${xmlEsc(`${origin}${path(l)}`)}"/>`).join("");
  const lines = [
    url(`${origin}/es/`, undefined, alts((l) => `/${l}/`)),
    url(`${origin}/en/`, undefined, alts((l) => `/${l}/`)),
    ...INFO.flatMap(([es, en]) => [url(`${origin}${es}`, undefined, alts((l) => (l === "es" ? es : en))), url(`${origin}${en}`, undefined, alts((l) => (l === "es" ? es : en)))]),
    ...pages.flatMap((p) => ["es", "en"].map((l) => url(`${origin}/${l}/q/${p.slug}`, p.updated_at, alts((x) => `/${x}/q/${p.slug}`)))),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${lines.join("\n")}\n</urlset>\n`;
}
