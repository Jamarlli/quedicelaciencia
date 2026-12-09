/**
 * Sinónimos gratuitos para ampliar la consulta (sin LLM):
 * - MeSH (NLM, vía E-utilities de NCBI): términos de entrada del descriptor y descriptores
 *   padre, que a veces son el término de uso en la literatura ("Dairy Products" para "Milk").
 * - Wikidata: alias en inglés de la entidad (todas las disciplinas; p. ej. "black chocolate" →
 *   "dark chocolate"). Tiene ruido ("homework" → un disco de Daft Punk), por eso los
 *   candidatos se filtran después con Jev.
 */

import { termForms } from "../core/query";
import { type FetchFn, timing } from "./config";

const UA = { "User-Agent": "paper-jev (https://github.com/Jamarlli/quedicelaciencia)" };
const MAX_SYNONYMS = 8;

const clean = (s: string) => s.trim().toLowerCase();
const singular = (w: string) => (w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

// NCBI admite 3 peticiones/s sin API key: con varios conceptos en paralelo llegan 429
const RETRIES_429 = 3;

/** fetch que añade la clave de NCBI (10 peticiones/s en lugar de 3) a las llamadas a E-utilities. */
export function withNcbiKey(fetchFn: FetchFn, eutilsUrl: string, apiKey: string): FetchFn {
  if (!apiKey) return fetchFn;
  return (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    return fetchFn(url.startsWith(eutilsUrl) ? `${url}${url.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(apiKey)}` : input, init);
  };
}

async function getJson<T>(fetchFn: FetchFn, url: string): Promise<T | null> {
  try {
    for (let attempt = 0; ; attempt++) {
      const resp = await fetchFn(url, { headers: UA, signal: AbortSignal.timeout(8_000) });
      if (resp.status === 429 && attempt < RETRIES_429) {
        await timing.sleep(400 * (attempt + 1) + Math.random() * 300);
        continue;
      }
      return resp.ok ? ((await resp.json()) as T) : null;
    }
  } catch {
    return null;
  }
}

interface MeshRecord {
  ds_meshterms?: string[];
  ds_idxlinks?: { parent?: number | string }[];
}

export interface MeshLookup {
  // Términos de entrada del descriptor ("Cow Milk" para "Milk")
  synonyms: string[];
  // Descriptores padre en el árbol MeSH ("Dairy Products", "Beverages"… para "Milk")
  broader: string[];
  // Si el término no es un descriptor pero MeSH lo traduce a uno solo ("colds" → "Common Cold"):
  // su nombre, y las variantes automáticas del término que son ambiguas ("cold" también es
  // "Cold Temperature") y conviene no buscar
  specific?: string;
  ambiguous: string[];
}

const EMPTY: MeshLookup = { synonyms: [], broader: [], ambiguous: [] };
const usable = (t: string) => !t.includes(",") && !/\band\b/i.test(t);

async function meshIds(fetchFn: FetchFn, eutilsUrl: string, term: string): Promise<string[]> {
  const search = await getJson<{ esearchresult?: { idlist?: string[] } }>(
    fetchFn,
    `${eutilsUrl}/esearch.fcgi?${new URLSearchParams({ db: "mesh", term: `${term}[MeSH Terms]`, retmode: "json", retmax: "5" })}`,
  );
  return search?.esearchresult?.idlist ?? [];
}

/** Descriptor MeSH que corresponde al término: sus sinónimos, sus padres y variantes ambiguas. */
export async function meshLookup(
  fetchFn: FetchFn,
  eutilsUrl: string,
  term: string,
  { broader: withBroader = true } = {},
): Promise<MeshLookup> {
  const ids = await meshIds(fetchFn, eutilsUrl, term);
  if (!ids.length) return EMPTY;
  const summary = await getJson<{ result?: Record<string, MeshRecord> }>(
    fetchFn,
    `${eutilsUrl}/esummary.fcgi?${new URLSearchParams({ db: "mesh", id: ids.join(","), retmode: "json" })}`,
  );
  const wanted = new Set([clean(term), singular(clean(term))]);
  const isTerm = (t: string) => wanted.has(clean(t)) || wanted.has(singular(clean(t)));
  // El primer resultado no siempre es el bueno ("milk" → "Milk, Human"): se busca coincidencia exacta
  let record = ids.map((id) => summary?.result?.[id]).find((r) => (r?.ds_meshterms ?? []).some(isTerm));
  let specific: string | undefined;
  let ambiguous: string[] = [];
  if (!record) {
    // Sin coincidencia exacta solo vale una traducción inequívoca a un descriptor
    const only = ids.length === 1 ? summary?.result?.[ids[0]!] : undefined;
    specific = only?.ds_meshterms?.[0];
    if (!only || !specific || !usable(specific)) return EMPTY;
    record = only;
    const others = termForms(term).filter((v) => v !== clean(term) && !v.startsWith('"'));
    const counts = await Promise.all(others.map((v) => meshIds(fetchFn, eutilsUrl, v)));
    ambiguous = others.filter((_, i) => counts[i]!.length > 1);
  }
  // Sin las formas invertidas ("Disorder, Autistic"), las combinadas ("Bones and Bone Tissue")
  // ni el propio término
  // Singular y plural ("… Disorder" / "… Disorders"): las repeticiones van al final para que
  // no quiten hueco a términos distintos
  const seen = new Set<string>();
  const firsts: string[] = [];
  const repeats: string[] = [];
  for (const t of (record.ds_meshterms ?? []).filter((x) => usable(x) && !isTerm(x))) {
    const key = clean(t).split(" ").map(singular).join(" ");
    (seen.has(key) ? repeats : firsts).push(t);
    seen.add(key);
  }
  const synonyms = [...firsts, ...repeats].slice(0, MAX_SYNONYMS);
  const parents = withBroader ? [...new Set((record.ds_idxlinks ?? []).map((l) => String(l.parent ?? "")).filter(Boolean))] : [];
  if (!parents.length) return { synonyms, broader: [], specific, ambiguous };
  const names = await getJson<{ result?: Record<string, MeshRecord> }>(
    fetchFn,
    `${eutilsUrl}/esummary.fcgi?${new URLSearchParams({ db: "mesh", id: parents.join(","), retmode: "json" })}`,
  );
  const broader = parents
    .map((id) => names?.result?.[id]?.ds_meshterms?.[0])
    .filter((t): t is string => !!t && usable(t) && !isTerm(t))
    .slice(0, MAX_SYNONYMS);
  return { synonyms, broader: [...new Set(broader)], specific, ambiguous };
}

/** Términos de entrada MeSH del descriptor que corresponde exactamente al término. */
export async function meshSynonyms(fetchFn: FetchFn, eutilsUrl: string, term: string): Promise<string[]> {
  return (await meshLookup(fetchFn, eutilsUrl, term)).synonyms;
}

interface WikidataSearch {
  search?: { id: string; label?: string; match?: { text?: string } }[];
}

/** Id de Wikidata cuya etiqueta coincide exactamente con el término, o null. */
export async function wikidataEntity(fetchFn: FetchFn, url: string, term: string): Promise<string | null> {
  const data = await getJson<WikidataSearch>(
    fetchFn,
    `${url}?${new URLSearchParams({ action: "wbsearchentities", search: term, language: "en", type: "item", limit: "3", format: "json", origin: "*" })}`,
  );
  const hit = data?.search?.find((e) => clean(e.label ?? "") === clean(term));
  return hit?.id ?? null;
}

/** Alias en inglés de la entidad de Wikidata del término (sin siglas cortas como "IF"). */
export async function wikidataAliases(fetchFn: FetchFn, url: string, term: string): Promise<string[]> {
  const id = await wikidataEntity(fetchFn, url, term);
  if (!id) return [];
  const data = await getJson<{ entities?: Record<string, { aliases?: { en?: { value: string }[] } }> }>(
    fetchFn,
    `${url}?${new URLSearchParams({ action: "wbgetentities", ids: id, props: "aliases", languages: "en", format: "json", origin: "*" })}`,
  );
  const aliases = data?.entities?.[id]?.aliases?.en?.map((a) => a.value) ?? [];
  // Sin siglas cortas ("IF") ni alias que nombran otra cosa (revistas, discos…)
  return aliases
    .filter(
      (a) =>
        a.length >= 4 &&
        !/^[A-Z0-9-]+$/.test(a) &&
        !/\b(journal|magazine|album|film|song|band|company)\b/i.test(a) &&
        clean(a) !== clean(term),
    )
    .slice(0, MAX_SYNONYMS);
}
