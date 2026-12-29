/**
 * Acceso a D1 (#11): búsquedas, papers y clasificaciones. Sin ORM: consultas preparadas.
 *
 * Solo el servidor escribe lo que él mismo calcula (el plan y las clasificaciones de Jev): el
 * navegador orquesta la búsqueda, pero no puede guardar resultados, así que nadie puede
 * fabricar un veredicto en una búsqueda compartida.
 */

import { paperKeys } from "../core/dedupe";
import { withPublicAbstract } from "../core/excerpt";
import { slugify } from "../core/slug";
import type { Classification, Paper, PaperResult, Plan, VerdictLabel } from "../core/models";

// D1 admite hasta 100 parámetros por consulta: filas por INSERT según columnas
const MAX_PARAMS = 100;

export type { StoredSearch } from "../core/models";

/** Clave de la caché: la pregunta en inglés (o la original) en minúsculas, sin signos. */
export function normalizeQuestion(question: string, questionEn?: string | null): string {
  return (questionEn || question)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Clave canónica del paper (la misma que usa la deduplicación). */
export function paperKey(p: Paper): string {
  return paperKeys(p)[0] ?? `id:${p.source_id}`;
}

/** Id corto, aleatorio y no adivinable para las URL de las búsquedas. */
export function newSearchId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

export async function createSearch(db: D1Database, plan: Plan, now = Date.now()): Promise<string> {
  const id = newSearchId();
  await db
    .prepare(
      "INSERT INTO searches (id, question, question_en, question_norm, plan, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, plan.question, plan.question_en, normalizeQuestion(plan.question, plan.question_en), JSON.stringify(plan), slugify(plan.question), now, now)
    .run();
  return id;
}

/** INSERT de varias filas en trozos que respetan el límite de parámetros. */
function multiInsert(db: D1Database, head: string, rows: unknown[][], tail = ""): D1PreparedStatement[] {
  if (!rows.length) return [];
  const cols = rows[0]!.length;
  const per = Math.max(1, Math.floor(MAX_PARAMS / cols));
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const values = chunk.map(() => `(${Array(cols).fill("?").join(", ")})`).join(", ");
    out.push(db.prepare(`${head} VALUES ${values} ${tail}`).bind(...chunk.flat()));
  }
  return out;
}

/**
 * Guarda los papers clasificados de un lote y los enlaza a la búsqueda. Un lote de 10 son 4
 * consultas en una sola ida (`batch`), lejos del límite de 50 por invocación.
 */
export async function saveClassified(
  db: D1Database,
  searchId: string,
  results: PaperResult[],
  o: { model: string; humanFocus: boolean; phase?: "quick" | "exhaustive"; now?: number },
): Promise<void> {
  const now = o.now ?? Date.now();
  const search = await db.prepare("SELECT question_norm FROM searches WHERE id = ?").bind(searchId).first<{ question_norm: string }>();
  if (!search) return;
  const done = results.filter((r): r is PaperResult & { classification: Classification } => !!r.classification);
  if (!done.length) return;
  const keyed = done.map((r) => ({ key: paperKey(r.paper), r }));
  const next = await db
    .prepare("SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM search_papers WHERE search_id = ?")
    .bind(searchId)
    .first<{ pos: number }>();
  const start = next?.pos ?? 0;
  await db.batch([
    ...multiInsert(
      db,
      "INSERT INTO papers (key, data, updated_at)",
      // Abstract completo solo con licencia abierta; si no, el extracto (#21)
      keyed.map(({ key, r }) => [key, JSON.stringify(withPublicAbstract(r.paper)), now]),
      "ON CONFLICT (key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
    ),
    ...multiInsert(
      db,
      "INSERT OR REPLACE INTO classifications (paper_key, question_norm, model, human_focus, data, created_at)",
      keyed.map(({ key, r }) => [key, search.question_norm, o.model, o.humanFocus ? 1 : 0, JSON.stringify(r.classification), now]),
    ),
    ...multiInsert(
      db,
      "INSERT OR IGNORE INTO search_papers (search_id, paper_key, position)",
      keyed.map(({ key }, i) => [searchId, key, start + i]),
    ),
    // La fase solo avanza: de rápida a exhaustiva
    db
      .prepare("UPDATE searches SET updated_at = ?, phase = CASE WHEN ? = 'exhaustive' THEN 'exhaustive' ELSE phase END WHERE id = ?")
      .bind(now, o.phase ?? "quick", searchId),
  ]);
}

export interface RecentSearch {
  id: string;
  plan: Plan;
  phase: "quick" | "exhaustive";
  n: number;
  created_at: number;
}

/**
 * La búsqueda reciente (dentro del TTL, o de la galería de portada, que no caduca) de la misma pregunta: primero la escrita igual, luego una
 * exhaustiva, luego la de más papers, luego la más reciente. Solo cuentan los papers clasificados con el modelo actual.
 * Con `sameText` también vale la misma pregunta escrita exactamente igual, aunque el traductor la haya
 * traducido distinto (el slug solo sirve para usar el índice: dos preguntas largas pueden compartirlo).
 */
export async function findRecentSearch(
  db: D1Database,
  questionNorm: string,
  o: { model: string; ttlMs: number; minPapers: number; now?: number; sameText?: { slug: string; question: string } },
): Promise<RecentSearch | null> {
  const since = (o.now ?? Date.now()) - o.ttlMs;
  const row = await db
    .prepare(
      `SELECT s.id, s.plan, s.phase, s.created_at, s.slug, COUNT(c.paper_key) AS n
         FROM searches s
         JOIN search_papers sp ON sp.search_id = s.id
         JOIN classifications c
           ON c.paper_key = sp.paper_key AND c.question_norm = s.question_norm AND c.model = ? || CASE WHEN json_extract(s.plan, '$.field') = 'physical' THEN '+physical2' ELSE '' END
          AND c.human_focus = COALESCE(json_extract(s.plan, '$.human_focus'), 1)
        WHERE (s.question_norm = ? OR (s.slug = ? AND s.question = ?)) AND (s.created_at >= ? OR s.slug IN (SELECT slug FROM searches WHERE slug = s.slug GROUP BY slug HAVING MAX(gallery) = 1 AND MIN(gallery) != -1))
        GROUP BY s.id
       HAVING n >= ?
        -- Primero la escrita igual (la misma pregunta en otro idioma tiene la misma traducción); luego la
        -- de más evidencia: exhaustiva antes que rápida y, entre iguales, la de más papers
        ORDER BY s.question IS ? DESC, s.phase = 'exhaustive' DESC, n DESC, s.created_at DESC
        LIMIT 1`,
    )
    .bind(o.model, questionNorm, o.sameText?.slug ?? null, o.sameText?.question ?? null, since, o.minPapers, o.sameText?.question ?? null)
    .first<{ id: string; plan: string; phase: "quick" | "exhaustive"; created_at: number; n: number; slug: string | null }>();
  return row
    ? { id: row.id, plan: { ...(JSON.parse(row.plan) as Plan), slug: row.slug }, phase: row.phase, n: row.n, created_at: row.created_at }
    : null;
}

/** Clasificaciones ya guardadas de estos papers para esta pregunta y modelo (caché de #12). */
export async function cachedClassifications(
  db: D1Database,
  keys: string[],
  questionNorm: string,
  o: { model: string; humanFocus: boolean },
): Promise<Map<string, Classification>> {
  if (!keys.length) return new Map();
  const { results } = await db
    .prepare(
      `SELECT paper_key, data FROM classifications
        WHERE question_norm = ? AND model = ? AND human_focus = ? AND paper_key IN (${keys.map(() => "?").join(", ")})`,
    )
    .bind(questionNorm, o.model, o.humanFocus ? 1 : 0, ...keys)
    .all<{ paper_key: string; data: string }>();
  return new Map(results.map((r) => [r.paper_key, JSON.parse(r.data) as Classification]));
}

/**
 * La búsqueda con sus papers y clasificaciones, en orden de análisis, como texto JSON
 * (StoredSearch) montado por SQLite: el Worker no parsea ni serializa nada.
 */
export async function getSearchRaw(db: D1Database, id: string, model: string): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT json_object(
         'id', s.id, 'question', s.question, 'question_en', s.question_en, 'plan', json(s.plan), 'phase', s.phase,
         'created_at', s.created_at, 'updated_at', s.updated_at,
         'results', (
           SELECT json_group_array(json_object(
             'paper', json(x.paper),
             'classification', json(x.classification),
             'error', CASE WHEN x.classification IS NULL THEN 'Sin clasificación guardada' END))
           FROM (
             SELECT p.data AS paper, c.data AS classification
               FROM search_papers sp
               JOIN papers p ON p.key = sp.paper_key
               LEFT JOIN classifications c
                 ON c.paper_key = sp.paper_key AND c.question_norm = s.question_norm AND c.model = ? || CASE WHEN json_extract(s.plan, '$.field') = 'physical' THEN '+physical2' ELSE '' END
                AND c.human_focus = COALESCE(json_extract(s.plan, '$.human_focus'), 1)
              WHERE sp.search_id = s.id
              ORDER BY sp.position
           ) x
         )
       ) AS body
       FROM searches s WHERE s.id = ?`,
    )
    .bind(model, id)
    .first<{ body: string }>();
  return row?.body ?? null;
}

/** Lo que necesita la página de una pregunta (#17), reducido para no gastar CPU. */
export interface PageSearch {
  id: string;
  question: string;
  question_en: string | null;
  plan: Plan;
  phase: "quick" | "exhaustive";
  updated_at: number;
  // Papers analizados y cuántos responden a la pregunta (todos, no solo los que viajan)
  n_analyzed: number;
  n_relevant: number;
  // Indexación y galería de la pregunta (#18): aprobada para buscadores / oculta
  approved: boolean;
  hidden: boolean;
  // Marca de la galería y veredicto guardado («etiqueta|certeza|relevantes», #91)
  gallery: number;
  stored_verdict: string | null;
  results: PaperResult[];
}

/**
 * Papers que viajan a la página: los relevantes de más peso. Medido con 10 preguntas de ~600
 * papers: con los 200 de más peso, el titular y la certeza coinciden en las 10 con los de todos y
 * el reparto difiere como mucho 0,5 puntos. Con todos, parsear el JSON de una búsqueda grande se
 * comía el límite de 10 ms de CPU del Worker.
 */
export const PAGE_MAX_PAPERS = 200;
// Los de más peso, los que la página enseña con su extracto: solo esos traen el abstract
export const PAGE_EXCERPTS = 10;

// Clave de modelo de la clasificación según la disciplina guardada en el plan (ver classify.modelKey)
const MODEL_OF = "? || CASE WHEN json_extract(s.plan, '$.field') = 'physical' THEN '+physical2' ELSE '' END";

/**
 * La mejor búsqueda guardada de un slug (exhaustiva si la hay; si no, la de más papers) con
 * solo lo que usan el veredicto, el resumen y la página. SQLite filtra, ordena y monta el JSON:
 * ni probabilidades ni más abstracts que los de los papers con extracto viajan al Worker.
 */
export async function searchForPage(db: D1Database, slug: string, model: string): Promise<PageSearch | null> {
  const row = await db
    .prepare(
      `WITH best AS (
         -- La mejor: exhaustiva antes que rápida; luego la que más papers analizó; luego la más reciente
         SELECT * FROM searches WHERE slug = ?
          ORDER BY phase = 'exhaustive' DESC, (SELECT COUNT(*) FROM search_papers sp WHERE sp.search_id = searches.id) DESC, created_at DESC
          LIMIT 1
       ),
       classified AS (
         -- CROSS: empieza por la búsqueda elegida. Sin él, SQLite recorría search_papers entera en cada
         -- recuento (~148.000 filas leídas por página, el límite diario de D1 se iba en unas 35 visitas)
         SELECT p.data AS paper, c.data AS classification
           FROM best s
           CROSS JOIN search_papers sp ON sp.search_id = s.id
           JOIN papers p ON p.key = sp.paper_key
           JOIN classifications c
             ON c.paper_key = sp.paper_key AND c.question_norm = s.question_norm AND c.model = ${MODEL_OF}
            AND c.human_focus = COALESCE(json_extract(s.plan, '$.human_focus'), 1)
       )
       SELECT json_object(
         'id', s.id, 'question', s.question, 'question_en', s.question_en, 'plan', json(s.plan), 'phase', s.phase,
         'updated_at', s.updated_at,
         'approved', json(CASE WHEN (SELECT MAX(indexable) FROM searches WHERE slug = s.slug) = 1 THEN 'true' ELSE 'false' END),
         'hidden', json(CASE WHEN (SELECT MIN(gallery) FROM searches WHERE slug = s.slug) = -1 THEN 'true' ELSE 'false' END),
         'gallery', (SELECT MAX(gallery) FROM searches WHERE slug = s.slug),
         'stored_verdict', (SELECT MAX(verdict_label) || '|' || MAX(verdict_certainty) || '|' || MAX(verdict_relevant) FROM searches WHERE slug = s.slug),
         'n_analyzed', (SELECT COUNT(*) FROM classified),
         'n_relevant', (SELECT COUNT(*) FROM classified WHERE json_extract(classification, '$.answer') != 'not_addressed'),
         'results', (
           SELECT json_group_array(json_object(
             'paper', json_object(
               'source_id', json_extract(x.paper, '$.source_id'), 'title', json_extract(x.paper, '$.title'),
               'abstract', CASE WHEN x.rn <= ${PAGE_EXCERPTS} THEN COALESCE(json_extract(x.paper, '$.abstract'), '') ELSE '' END,
               'abstract_display', CASE WHEN x.rn <= ${PAGE_EXCERPTS} THEN COALESCE(json_extract(x.paper, '$.abstract_display'), '') ELSE '' END,
               'journal', json_extract(x.paper, '$.journal'),
               'year', json_extract(x.paper, '$.year'), 'url', json_extract(x.paper, '$.url'), 'oa_url', json_extract(x.paper, '$.oa_url'),
               'authors', substr(COALESCE(json_extract(x.paper, '$.authors'), ''), 1, 300),
               'publication_types', json(CASE WHEN json_extract(x.paper, '$.publication_types') LIKE '%etracted%'
                                             THEN '["Retracted Publication"]' ELSE '[]' END)),
             'classification', json_object(
               'answer', json_extract(x.classification, '$.answer'), 'raw_answer', json_extract(x.classification, '$.raw_answer'),
               'design', json_extract(x.classification, '$.design'), 'weight', json_extract(x.classification, '$.weight'),
               'relevance', json_extract(x.classification, '$.relevance'), 'humans', json_extract(x.classification, '$.humans'),
               'answer_confidence', json_extract(x.classification, '$.answer_confidence'),
               'uncertain', json(CASE WHEN json_extract(x.classification, '$.uncertain') THEN 'true' ELSE 'false' END),
               'design_confidence', 0, 'answer_probabilities', json('{}'), 'design_probabilities', json('{}')),
             'error', NULL))
           FROM (
             SELECT paper, classification,
                    ROW_NUMBER() OVER (ORDER BY json_extract(classification, '$.weight') DESC, json_extract(paper, '$.source_id')) AS rn
               FROM classified
              WHERE json_extract(classification, '$.answer') != 'not_addressed'
              ORDER BY rn
              LIMIT ${PAGE_MAX_PAPERS}
           ) x
         )
       ) AS body
       FROM best s`,
    )
    .bind(slug, model)
    .first<{ body: string | null }>();
  return row?.body ? (JSON.parse(row.body) as PageSearch) : null;
}

export const FEEDBACK_ANSWERS = ["yes", "no", "partial", "no_effect", "inconclusive", "not_relevant"] as const;
export type FeedbackAnswer = (typeof FEEDBACK_ANSWERS)[number];

/**
 * Reporte «esta clasificación está mal» (#19). La clasificación original la lee el servidor de D1
 * (la que se guardó al clasificar), así que el navegador no puede inventarla. null si la búsqueda
 * o el paper no existen.
 */
export async function saveFeedback(
  db: D1Database,
  o: { searchId: string; paperKey: string; suggested: FeedbackAnswer; comment: string | null; model: string; now?: number },
): Promise<number | null> {
  const row = await db
    .prepare(
      `SELECT s.question_norm, c.data AS original
         FROM searches s
         JOIN search_papers sp ON sp.search_id = s.id AND sp.paper_key = ?
         JOIN classifications c
           ON c.paper_key = sp.paper_key AND c.question_norm = s.question_norm
          AND c.model = ? || CASE WHEN json_extract(s.plan, '$.field') = 'physical' THEN '+physical2' ELSE '' END
          AND c.human_focus = COALESCE(json_extract(s.plan, '$.human_focus'), 1)
        WHERE s.id = ?`,
    )
    .bind(o.paperKey, o.model, o.searchId)
    .first<{ question_norm: string; original: string }>();
  if (!row) return null;
  const res = await db
    .prepare(
      "INSERT INTO feedback (search_id, kind, message, created_at, paper_key, question_norm, original, suggested) VALUES (?, 'classification', ?, ?, ?, ?, ?, ?)",
    )
    .bind(o.searchId, o.comment, o.now ?? Date.now(), o.paperKey, row.question_norm, row.original, o.suggested)
    .run();
  return Number(res.meta.last_row_id);
}

/** Reportes, del más reciente al más antiguo, como JSON montado por SQLite (para exportar). */
export async function listFeedback(db: D1Database, limit = 500): Promise<string> {
  const row = await db
    .prepare(
      `SELECT json_group_array(json_object(
         'id', id, 'created_at', created_at, 'search_id', search_id, 'paper_key', paper_key,
         'question_norm', question_norm, 'suggested', suggested, 'comment', message, 'original', json(original)
       )) AS body
       FROM (SELECT * FROM feedback WHERE kind = 'classification' ORDER BY created_at DESC LIMIT ?)`,
    )
    .bind(limit)
    .first<{ body: string }>();
  return row?.body ?? "[]";
}

// ---- administración, indexación y galería (#18)

export interface SlugRow {
  slug: string;
  question: string;
  searches: number;
  best_phase: string;
  papers: number;
  updated_at: number;
  indexable: boolean;
  gallery: number;
}

/** Preguntas (por slug), de la más reciente a la más antigua, con sus marcas. */
export async function listSlugs(db: D1Database, limit = 200): Promise<SlugRow[]> {
  const { results } = await db
    .prepare(
      `SELECT slug, MAX(question) AS question, COUNT(*) AS searches,
              MAX(CASE WHEN phase = 'exhaustive' THEN 'exhaustive' ELSE 'quick' END) AS best_phase,
              MAX((SELECT COUNT(*) FROM search_papers sp WHERE sp.search_id = searches.id)) AS papers,
              MAX(updated_at) AS updated_at, MAX(indexable) AS indexable, MIN(gallery) AS min_gallery, MAX(gallery) AS max_gallery
         FROM searches WHERE slug IS NOT NULL
        GROUP BY slug ORDER BY MAX(updated_at) DESC LIMIT ?`,
    )
    .bind(limit)
    .all<{ slug: string; question: string; searches: number; best_phase: string; papers: number; updated_at: number; indexable: number; min_gallery: number; max_gallery: number }>();
  return results.map((r) => ({
    slug: r.slug,
    question: r.question,
    searches: r.searches,
    best_phase: r.best_phase,
    papers: r.papers,
    updated_at: r.updated_at,
    indexable: r.indexable === 1,
    // Oculta gana a aprobada
    gallery: r.min_gallery === -1 ? -1 : r.max_gallery,
  }));
}

/** Marca una pregunta (todas sus búsquedas) como indexable y/o en la galería. */
export async function setSlugFlags(db: D1Database, slug: string, o: { indexable?: boolean; gallery?: -1 | 0 | 1 }): Promise<number> {
  const sets: string[] = [];
  const binds: unknown[] = [];
  if (o.indexable !== undefined) {
    sets.push("indexable = ?");
    binds.push(o.indexable ? 1 : 0);
  }
  if (o.gallery !== undefined) {
    sets.push("gallery = ?");
    binds.push(o.gallery);
  }
  if (!sets.length) return 0;
  const res = await db.prepare(`UPDATE searches SET ${sets.join(", ")} WHERE slug = ?`).bind(...binds, slug).run();
  return res.meta.changes ?? 0;
}

/** Borra una pregunta: sus búsquedas y enlaces a papers (papers y clasificaciones quedan como caché). */
export async function deleteSlug(db: D1Database, slug: string): Promise<number> {
  const [, res] = await db.batch([
    db.prepare("DELETE FROM search_papers WHERE search_id IN (SELECT id FROM searches WHERE slug = ?)").bind(slug),
    db.prepare("DELETE FROM searches WHERE slug = ?").bind(slug),
  ]);
  return res?.meta.changes ?? 0;
}

/** Preguntas para el sitemap: aprobadas para indexar y no ocultas. */
export async function indexedSlugs(db: D1Database): Promise<{ slug: string; updated_at: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT slug, MAX(updated_at) AS updated_at FROM searches WHERE slug IS NOT NULL
        GROUP BY slug HAVING MAX(indexable) = 1 AND MIN(gallery) != -1 ORDER BY slug LIMIT 45000`,
    )
    .all<{ slug: string; updated_at: number }>();
  return results;
}

export interface GalleryRow {
  slug: string;
  question: string;
  // Veredicto guardado (null en las preguntas aprobadas antes de #91 hasta que se recalcula)
  label: VerdictLabel | null;
  certainty: string | null;
  n_relevant: number | null;
}

/** Galería de portada: preguntas aprobadas, las más recientes primero (la portada filtra por idioma). */
export async function gallerySlugs(db: D1Database, limit = 48): Promise<GalleryRow[]> {
  const { results } = await db
    .prepare(
      `SELECT slug, MAX(question) AS question, MAX(verdict_label) AS label, MAX(verdict_certainty) AS certainty, MAX(verdict_relevant) AS n_relevant
         FROM searches WHERE slug IS NOT NULL
        GROUP BY slug HAVING MAX(gallery) = 1 AND MIN(gallery) != -1 ORDER BY MAX(updated_at) DESC LIMIT ?`,
    )
    .bind(limit)
    .all<GalleryRow>();
  return results;
}

/** Guarda el veredicto de una pregunta (todas sus búsquedas) para la galería. */
export async function saveVerdict(db: D1Database, slug: string, v: { label: VerdictLabel; certainty: string; relevant: number }): Promise<void> {
  await db
    .prepare("UPDATE searches SET verdict_label = ?, verdict_certainty = ?, verdict_relevant = ? WHERE slug = ?")
    .bind(v.label, v.certainty, v.relevant, slug)
    .run();
}
