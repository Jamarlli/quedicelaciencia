/**
 * Slug de la URL de una pregunta (#17): «¿La leche es buena para los huesos?» →
 * «la-leche-es-buena-para-los-huesos». Sin tildes ni signos, en minúsculas, hasta 80 caracteres
 * cortando por palabra.
 */
export const SLUG_MAX = 80;

export function slugify(question: string): string {
  const words = question
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ñ/g, "n")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  let slug = "";
  for (const w of words) {
    const next = slug ? `${slug}-${w}` : w;
    if (next.length > SLUG_MAX) break;
    slug = next;
  }
  return slug || "pregunta";
}

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
