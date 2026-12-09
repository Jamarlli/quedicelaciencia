/**
 * arXiv (#57): física, matemáticas, informática… donde casi toda la literatura es preprint.
 *
 * API Atom de export.arxiv.org: gratis, sin clave, 1 petición cada 3 s y sin CORS (por eso va
 * por el Worker). No hay orden por citas, solo por relevancia. El XML se lee con expresiones
 * regulares: es un formato fijo y así no hace falta un parser (Workers no tiene DOMParser).
 */

import { decodeHTML } from "entities";

import type { Paper, SearchPage, SortOrder } from "../core/models";
import { type FetchFn, timing } from "./config";
import { SearchError } from "./europepmc";

export interface ArxivRequest {
  query: string;
  sort: SortOrder;
  cursor?: string;
  pageSize: number;
  titleAbsOnly: boolean;
}

/**
 * Nuestra consulta («(milk OR milks) AND "bone density"») en la sintaxis de arXiv: cada término o
 * frase se busca en el abstract (`abs:`) o en todo (`all:`); se conservan AND, OR y paréntesis.
 */
export function toArxivQuery(query: string, titleAbsOnly = true): string {
  const field = titleAbsOnly ? "abs" : "all";
  const tokens = query.match(/"[^"]*"|\(|\)|[^\s()"]+/g) ?? [];
  return tokens
    .map((t) => {
      if (t === "(" || t === ")") return t;
      if (/^(AND|OR)$/i.test(t)) return t.toUpperCase();
      if (/^NOT$/i.test(t)) return "ANDNOT";
      const term = t.replace(/[:]/g, " ").trim();
      return term.startsWith('"') ? `${field}:${term}` : `${field}:${term.replace(/"/g, "")}`;
    })
    .join(" ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")");
}

const tag = (xml: string, name: string) => {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? decodeHTML(m[1]!).replace(/\s+/g, " ").trim() : null;
};

export function parseEntry(entry: string): Paper | null {
  const idUrl = tag(entry, "id");
  const title = tag(entry, "title");
  const abstract = tag(entry, "summary");
  const id = idUrl?.match(/arxiv\.org\/abs\/(.+?)(v\d+)?$/)?.[1];
  if (!id || !title || !abstract) return null;
  const journal = tag(entry, "arxiv:journal_ref");
  const doi = tag(entry, "arxiv:doi");
  const authors = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)].map((m) => decodeHTML(m[1]!).trim());
  const year = Number(tag(entry, "published")?.slice(0, 4)) || null;
  return {
    source_id: `ARXIV:${id}`,
    source: "arxiv",
    title,
    abstract,
    // Sin DOI de revista, el de arXiv (DataCite): el mismo que usa OpenAlex para el preprint
    doi: (doi ?? `10.48550/arXiv.${id}`).toLowerCase(),
    year,
    journal,
    authors: authors.length ? authors.join(", ") : null,
    // Publicado en revista si arXiv lo indica; si no, preprint (la versión publicada gana al deduplicar)
    publication_types: journal || doi ? ["journal-article"] : ["preprint"],
    url: `https://arxiv.org/abs/${id}`,
    oa_url: `https://arxiv.org/abs/${id}`,
    // La licencia de arXiv varía por paper y la API no la da: se trata como no abierta
    license: null,
    cited_by_count: null,
  };
}

export async function searchPage(fetchFn: FetchFn, url: string, req: ArxivRequest, retries = 2): Promise<SearchPage> {
  const start = Number(req.cursor) || 0;
  const params = new URLSearchParams({
    search_query: toArxivQuery(req.query, req.titleAbsOnly),
    start: String(start),
    max_results: String(req.pageSize),
    sortBy: "relevance",
    sortOrder: "descending",
  });
  let problem = "";
  for (let attempt = 0; attempt <= retries; attempt++) {
    // arXiv pide 3 s entre peticiones; ante un fallo, se espera algo más
    if (attempt) await timing.sleep(3000 * attempt);
    let resp: Response;
    try {
      resp = await fetchFn(`${url}?${params}`, { signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      problem = `error de red: ${e}`;
      continue;
    }
    if (resp.status === 429 || resp.status >= 500) {
      problem = `HTTP ${resp.status}`;
      continue;
    }
    const xml = await resp.text();
    if (!resp.ok) throw new SearchError(`arXiv devolvió HTTP ${resp.status}: ${xml.slice(0, 200)}`);
    const total = Number(tag(xml, "opensearch:totalResults") ?? NaN);
    if (Number.isNaN(total)) {
      problem = "respuesta sin totalResults";
      continue;
    }
    const entries = xml.split("<entry>").slice(1);
    const papers = entries.map(parseEntry).filter((p): p is Paper => p !== null);
    const next = start + entries.length;
    return { papers, hit_count: total, next_cursor: entries.length && next < total ? String(next) : null };
  }
  throw new SearchError(`arXiv no respondió bien tras ${retries + 1} intentos (${problem})`);
}
