/**
 * Snowballing: los estudios que citan las revisiones sistemáticas relevantes.
 *
 * Las revisiones ya hicieron una búsqueda exhaustiva, así que sus referencias son la
 * mejor fuente de estudios relevantes que nuestras consultas no encuentran. Se usa
 * OpenAlex: la búsqueda por DOI es gratis y el filtro `cited_by:W…|W…` devuelve las
 * referencias de varias revisiones a la vez (0,0001 $ por página).
 */

import type { SearchPage } from "../core/models";
import type { FetchFn } from "./config";
import { ANONYMOUS_NOTICE, type OpenAlexHooks, openalexGet, parseWork } from "./openalex";

const SELECT = "id,doi,title,publication_year,primary_location,type,cited_by_count,abstract_inverted_index,ids";
export const MAX_REVIEWS = 5;

/** Resuelve DOIs a IDs de OpenAlex (W…). Los que no existan se ignoran. */
export async function resolveDois(fetchFn: FetchFn, url: string, apiKey: string, dois: string[]): Promise<string[]> {
  const ids = await Promise.all(
    dois.slice(0, MAX_REVIEWS).map(async (doi) => {
      const params = new URLSearchParams({ select: "id" });
      if (apiKey) params.set("api_key", apiKey);
      try {
        const resp = await fetchFn(`${url}/doi:${encodeURIComponent(doi)}?${params}`);
        if (!resp.ok) return null;
        const id = ((await resp.json()) as { id?: string }).id;
        return id?.split("/").at(-1) ?? null;
      } catch {
        return null;
      }
    }),
  );
  return ids.filter((id): id is string => !!id && /^W\d+$/.test(id));
}

/** Una página de las referencias (con abstract) de las revisiones dadas, más citadas primero. */
export async function referencesPage(
  fetchFn: FetchFn,
  url: string,
  apiKey: string,
  ids: string[],
  cursor: string | undefined,
  pageSize: number,
  retries = 3,
  hooks: OpenAlexHooks = {},
): Promise<SearchPage> {
  const valid = ids.filter((id) => /^W\d+$/.test(id)).slice(0, MAX_REVIEWS);
  if (!valid.length) return { papers: [], hit_count: 0, next_cursor: null };
  const current = cursor || "*";
  const params = new URLSearchParams({
    filter: `cited_by:${valid.join("|")},has_abstract:true,type:article|review|preprint,is_retracted:false`,
    select: SELECT,
    sort: "cited_by_count:desc",
    per_page: String(pageSize),
    cursor: current,
  });
  if (apiKey) params.set("api_key", apiKey);
  const { text, anonymous } = await openalexGet(fetchFn, url, params, retries, hooks);
  const data = JSON.parse(text) as { meta?: { count?: number; next_cursor?: string | null }; results?: Parameters<typeof parseWork>[0][] };
  const results = data.results ?? [];
  const next = data.meta?.next_cursor;
  return {
    papers: results.map((w) => parseWork(w)).filter((p) => p !== null),
    hit_count: data.meta?.count ?? 0,
    next_cursor: results.length && next && next !== current ? next : null,
    ...(anonymous && apiKey ? { notice: ANONYMOUS_NOTICE } : {}),
  };
}
