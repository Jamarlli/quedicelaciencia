/**
 * Búsqueda en Semantic Scholar (buena cobertura en informática, psicología y ciencias sociales).
 *
 * https://api.semanticscholar.org/api-docs/graph — `/paper/search` (relevancia, offset +
 * limit, hasta 1.000 resultados). Sin clave, el cupo compartido suele estar agotado (429),
 * así que la fuente solo se activa con SEMANTIC_SCHOLAR_API_KEY (1 petición/s con clave).
 * No hay orden por citas en páginas pequeñas (la búsqueda masiva devuelve 1.000 por página,
 * demasiado para la CPU del plan gratuito), así que solo se usa la relevancia.
 */

import { type Paper, type SearchPage, normalizeDoi, paperUrl } from "../core/models";
import { type FetchFn, timing } from "./config";
import { SearchError, stripHtml } from "./europepmc";

const FIELDS = "title,abstract,externalIds,year,venue,citationCount,publicationTypes,authors";
// /paper/search no admite offset + limit por encima de 1.000
const MAX_RESULTS = 1000;

interface S2Paper {
  paperId?: string;
  title?: string | null;
  abstract?: string | null;
  externalIds?: { DOI?: string; PubMed?: string; PubMedCentral?: string } | null;
  year?: number | null;
  venue?: string | null;
  citationCount?: number | null;
  publicationTypes?: string[] | null;
  authors?: { name?: string | null }[] | null;
}

/**
 * La búsqueda por relevancia de Semantic Scholar no admite AND/OR: se queda con el primer
 * término de cada grupo ("(milk OR milks) AND (bone OR bones)" → "milk bone").
 */
export function toPlainQuery(query: string): string {
  const groups = query.split(/\s+AND\s+/i).map((g) =>
    g
      .replace(/^\(|\)$/g, "")
      .split(/\s+OR\s+/i)[0]!
      .replace(/[()"]/g, "")
      .trim(),
  );
  return groups.filter(Boolean).join(" ");
}

export function parsePaper(p: S2Paper): Paper | null {
  if (!p.paperId || !p.title || !p.abstract) return null;
  const paper: Paper = {
    source_id: `S2:${p.paperId}`,
    source: "semanticscholar",
    title: stripHtml(p.title),
    abstract: stripHtml(p.abstract),
    doi: normalizeDoi(p.externalIds?.DOI),
    pmid: p.externalIds?.PubMed ?? null,
    pmcid: p.externalIds?.PubMedCentral ?? null,
    year: p.year ?? null,
    journal: p.venue || null,
    authors: (p.authors ?? []).map((a) => a.name).filter(Boolean).join(", ") || null,
    publication_types: p.publicationTypes ?? [],
    cited_by_count: p.citationCount ?? null,
  };
  paper.url = paperUrl(paper) ?? `https://www.semanticscholar.org/paper/${p.paperId}`;
  return paper;
}

export interface S2Request {
  query: string;
  // Semantic Scholar pagina por posición: el cursor es el offset
  cursor?: string;
  pageSize: number;
}

export async function searchPage(
  fetchFn: FetchFn,
  url: string,
  apiKey: string,
  req: S2Request,
  // Pocos reintentos: si Semantic Scholar está saturada, mejor seguir sin ella que esperar
  retries = 1,
): Promise<SearchPage> {
  const offset = Number(req.cursor) || 0;
  const limit = Math.min(req.pageSize, MAX_RESULTS - offset);
  if (limit <= 0) return { papers: [], hit_count: 0, next_cursor: null };
  const params = new URLSearchParams({
    query: toPlainQuery(req.query),
    fields: FIELDS,
    offset: String(offset),
    limit: String(limit),
  });
  const headers: Record<string, string> = apiKey ? { "x-api-key": apiKey } : {};

  let problem = "";
  for (let attempt = 0; attempt <= retries; attempt++) {
    // Con clave el límite es de 1 petición por segundo: esperar al menos eso antes de reintentar
    if (attempt) await timing.sleep(1200 * 2 ** (attempt - 1));
    let resp: Response;
    try {
      resp = await fetchFn(`${url}?${params}`, { headers });
    } catch (e) {
      problem = `error de red: ${e}`;
      continue;
    }
    if (resp.status === 429 || resp.status >= 500) {
      problem = `HTTP ${resp.status}`;
      continue;
    }
    const text = await resp.text();
    if (!resp.ok) throw new SearchError(`Semantic Scholar devolvió HTTP ${resp.status}: ${text.slice(0, 200)}`);
    let data: { total?: number; next?: number; data?: S2Paper[] };
    try {
      data = JSON.parse(text);
    } catch {
      problem = "respuesta no JSON";
      continue;
    }
    if (data.total === undefined) {
      problem = `respuesta incompleta: ${text.slice(0, 100)}`;
      continue;
    }
    const results = data.data ?? [];
    const next = data.next;
    return {
      papers: results.map((p) => parsePaper(p)).filter((p): p is Paper => p !== null),
      // Su total cuenta coincidencias sueltas (cientos de miles) y solo se pueden recorrer 1.000
      hit_count: Math.min(data.total, MAX_RESULTS),
      next_cursor: results.length && next !== undefined && next > offset && next < MAX_RESULTS ? String(next) : null,
    };
  }
  throw new SearchError(`Semantic Scholar no respondió bien tras ${retries + 1} intentos (${problem})`);
}
