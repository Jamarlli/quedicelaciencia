/**
 * Ampliación de la consulta sin LLM: candidatos de tesauros gratuitos (MeSH, Wikidata) y de
 * los papers relevantes, filtrados con Jev (una sola llamada por lote de candidatos).
 */

import { FIELD_LABELS, type FieldKey } from "../core/models";
import { type ConceptGroup, termForms } from "../core/query";
import type { FetchFn, Settings } from "./config";
import type { ChoiceAnswer, DecisionModel, NoulAnswer, Question } from "./decision/base";
import { meshLookup, wikidataAliases, wikidataEntity } from "./thesaurus";

// Umbral alto: un sinónimo malo mete ruido en todas las consultas
export const ACCEPT_THRESHOLD = 0.85;
// Términos más amplios (padres MeSH): medido con Jev en 19 casos (2 pasadas), los buenos
// ("dairy products" para milk, "autism spectrum disorder" para autism) sacan 0,72–0,86 y los
// malos ("beverages", "skeleton", "cardiovascular system"…) como mucho 0,67
export const BROADER_THRESHOLD = 0.7;
const MAX_CONCEPTS = 4;
const MAX_CANDIDATES = 24;

/** Pregunta a Jev, para cada candidato, si sirve; devuelve los aceptados. */
async function jevFilter(
  model: DecisionModel,
  question: string,
  items: { text: string; instructions: string; threshold?: number }[],
): Promise<Set<number>> {
  if (!items.length) return new Set();
  const questions: Record<string, Question> = {};
  items.forEach((it, i) => (questions[`c${i}`] = { type: "noul", instructions: it.instructions }));
  const answers = await model.decide({ question }, questions);
  const accepted = new Set<number>();
  items.forEach((it, i) => {
    if (((answers[`c${i}`] as NoulAnswer | undefined)?.p_yes ?? 0) >= (it.threshold ?? ACCEPT_THRESHOLD)) accepted.add(i);
  });
  return accepted;
}

/**
 * Agrupa términos contiguos en conceptos de varias palabras si Wikidata los conoce
 * ("intermittent" + "fasting" → "intermittent fasting").
 */
async function detectPhrases(fetchFn: FetchFn, s: Settings, terms: string[]): Promise<string[]> {
  const pairs = terms.slice(0, -1).map((t, i) => (!t.startsWith('"') && !terms[i + 1]!.startsWith('"') ? `${t} ${terms[i + 1]}` : null));
  const known = await Promise.all(pairs.map((p) => (p ? wikidataEntity(fetchFn, s.wikidataUrl, p) : Promise.resolve(null))));
  const concepts: string[] = [];
  for (let i = 0; i < terms.length; i++) {
    if (known[i]) {
      concepts.push(pairs[i]!);
      i++;
    } else {
      concepts.push(terms[i]!);
    }
  }
  return concepts;
}

/** Conceptos de la pregunta con sus sinónimos aceptados. Ante cualquier fallo, sin sinónimos. */
export async function buildGroups(
  fetchFn: FetchFn,
  s: Settings,
  model: DecisionModel | null,
  question: string,
  terms: string[],
): Promise<ConceptGroup[]> {
  const plain = terms.map((t) => ({ concept: t, synonyms: [] }));
  // Con el backend fake el filtro sería aleatorio: sin ampliación
  if (!s.expandQuery || !model || model.name === "fake") return plain;
  try {
    const concepts = await detectPhrases(fetchFn, s, terms);
    const lookups = await Promise.all(
      concepts.slice(0, MAX_CONCEPTS).map(async (concept) => {
        const bare = concept.replace(/"/g, "");
        const [mesh, wiki] = await Promise.all([
          meshLookup(fetchFn, s.eutilsUrl, bare),
          wikidataAliases(fetchFn, s.wikidataUrl, bare),
        ]);
        // Sin las formas que ya cubre el propio concepto ("child" para "children")
        const own = new Set(termForms(bare));
        const fresh = (xs: string[]) =>
          [...new Set(xs.map((x) => x.toLowerCase()))].filter((x) => x !== bare && !termForms(x).some((f) => own.has(f)));
        const synonyms = fresh([...mesh.synonyms, ...wiki]);
        return {
          synonyms,
          broader: fresh(mesh.broader).filter((x) => !synonyms.includes(x)),
          specific: mesh.specific?.toLowerCase(),
          ambiguous: mesh.ambiguous,
        };
      }),
    );
    const items: { concept: number; text: string; instructions: string; threshold?: number }[] = [];
    // Primero todos los sinónimos, luego los términos amplios (si hay que recortar, se pierden estos)
    lookups.forEach(({ synonyms }, ci) => {
      const concept = concepts[ci]!.replace(/"/g, "");
      for (const text of synonyms) {
        items.push({
          concept: ci,
          text,
          instructions:
            `In research on the question, do papers that use the term "${text}" refer to "${concept}" ` +
            `(a synonym, spelling variant or specific type of it)? Answer no if "${text}" means something else.`,
        });
      }
    });
    lookups.forEach(({ broader }, ci) => {
      const concept = concepts[ci]!.replace(/"/g, "");
      for (const text of broader) {
        items.push({
          concept: ci,
          text,
          instructions:
            `Would a systematic review answering the question also search for studies on "${text}" because ` +
            `such studies are mostly about "${concept}" or report "${concept}" results (for example, "citrus fruits" ` +
            `when the question is about oranges)? Answer no if "${text}" is a wide category where "${concept}" is ` +
            `only a small part (for example, "food" or "plants" for oranges).`,
          threshold: BROADER_THRESHOLD,
        });
      }
    });
    const limited = items.slice(0, MAX_CANDIDATES);
    const accepted = await jevFilter(model, question, limited);
    return concepts.map((concept, ci) => {
      const kept = limited.filter((it, i) => it.concept === ci && accepted.has(i)).map((it) => it.text);
      const group: ConceptGroup = {
        concept,
        // "dairy products" → también "dairy" (para "dairy intake", "dairy consumption"…)
        synonyms: [...new Set(kept.flatMap((t) => [t, ...(t.match(/^(\w+) (?:products|foods?)$/)?.slice(1) ?? [])]))],
      };
      // "colds" → "common cold" aceptado: ya no hace falta la variante ambigua "cold"
      const { specific, ambiguous } = lookups[ci] ?? {};
      if (specific && kept.includes(specific) && ambiguous?.length) group.exclude = ambiguous;
      return group;
    });
  } catch (e) {
    console.warn(`ampliación de la consulta falló: ${e}`);
    return plain;
  }
}

/** Disciplina de la pregunta según Jev (null con el backend fake o si falla). */
export async function detectField(model: DecisionModel | null, question: string): Promise<FieldKey | null> {
  if (!model || model.name === "fake") return null;
  try {
    const answers = await model.decide(
      { question },
      {
        field: {
          type: "choice",
          instructions: "Which research field does this question belong to?",
          criteria: {
            health: "Human health, medicine, nutrition, psychology or human behaviour.",
            life: "Biology, ecology, agriculture or animals (not human health).",
            social: "Economics, education, sociology, politics or public policy.",
            physical: "Physics, chemistry, engineering, energy, climate or earth sciences.",
            other: "Anything else.",
          },
        },
      },
    );
    const choice = (answers.field as { choice?: string } | undefined)?.choice;
    return choice && choice in FIELD_LABELS ? (choice as FieldKey) : null;
  } catch (e) {
    console.warn(`detección de disciplina falló: ${e}`);
    return null;
  }
}

// Asignación de temas a conceptos (PRF). Calibrado con Jev en 79 temas de 8 preguntas, 2 pasadas:
// 76/79 en ambas, sin perder los buenos claros (ADHD → hyperactivity, osteoporosis → bones…)
export const ASSIGN_THRESHOLD = 0.85;
export const ASSIGN_VETO = 0.8;

const conceptOf = (group: string) => group.replace(/^\(/, "").split(/\s+OR\s+/i)[0]!.replace(/[()"]/g, "").trim();

/**
 * Pseudo-relevance feedback: asigna cada tema frecuente de los papers relevantes al concepto de
 * la pregunta del que es otro nombre, una forma más específica o una medida (ADHD →
 * hyperactivity, osteoporosis → bones), o a ninguno. Dos preguntas por tema en la misma llamada:
 * - «review»: a qué concepto lo asociaría una revisión sistemática (acierta los buenos, pero
 *   también acepta cosas solo relacionadas: calcium → bones);
 * - «counter»: con contraejemplos de «solo relacionado»; si dice «ninguno» con seguridad, veta.
 */
export async function assignTopics(
  model: DecisionModel,
  question: string,
  topics: string[],
  groups: string[],
): Promise<{ topic: string; group: number }[]> {
  if (model.name === "fake" || !topics.length || !groups.length) return [];
  const concepts = groups.map(conceptOf);
  const criteria: Record<string, string> = Object.fromEntries(concepts.map((c, i) => [`c${i}`, `The concept "${c}" (searched as ${groups[i]}).`]));
  criteria.none = "None of the concepts: a different exposure or outcome, a broader or generic topic, a study design, a statistic or a place.";
  const items = topics.slice(0, MAX_CANDIDATES / 2);
  const questions: Record<string, Question> = {};
  items.forEach((t, i) => {
    questions[`r${i}`] = {
      type: "choice",
      criteria,
      instructions:
        `Would a systematic review answering the question also search for studies on "${t}" as the same thing as one of the ` +
        `question's concepts (a synonym, a more specific form, or a common measure or diagnosis of it, e.g. "bone density" for "bones")? ` +
        `Pick that concept, or "none" for study designs, statistics, places, other exposures or outcomes, and broader or generic topics.`,
    };
    questions[`k${i}`] = {
      type: "choice",
      criteria,
      instructions:
        `Is "${t}" another name, a more specific form, or a common measure or diagnosis of one of the question's concepts ` +
        `(e.g. "bone density" or "osteoporosis" for "bones", "cocoa" for "chocolate")? Pick that concept. Pick "none" if "${t}" ` +
        `is only related to a concept (a cause, a component, a nutrient, a mechanism, a broader category or a neighbouring ` +
        `condition, e.g. "calcium" for "bones", "sweeteners" for "sugar"), or a design, statistic or place.`,
    };
  });
  const answers = await model.decide({ question }, questions);
  const assigned: { topic: string; group: number }[] = [];
  items.forEach((topic, i) => {
    const r = answers[`r${i}`] as ChoiceAnswer | undefined;
    const k = answers[`k${i}`] as ChoiceAnswer | undefined;
    if (!r || r.choice === "none" || !/^c\d+$/.test(r.choice)) return;
    if ((r.probabilities[r.choice] ?? 0) < ASSIGN_THRESHOLD || (k?.probabilities.none ?? 0) >= ASSIGN_VETO) return;
    const group = Number(r.choice.slice(1));
    if (group < groups.length) assigned.push({ topic, group });
  });
  return assigned;
}

/**
 * Versión anterior del PRF (sin grupos): los temas que Jev considera útiles para la pregunta.
 */
export async function filterRelatedTopics(model: DecisionModel, question: string, topics: string[]): Promise<string[]> {
  if (model.name === "fake") return [];
  const items = topics.slice(0, MAX_CANDIDATES).map((text) => ({
    text,
    instructions:
      `Is "${text}" the same exposure or the same outcome as in the question, or a more specific ` +
      `measure of it (for example, "bone density" for "bone health")? Answer no for study designs ` +
      `(e.g. clinical trial), populations (e.g. children), disciplines (e.g. pediatrics) and generic or unrelated topics.`,
  }));
  const accepted = await jevFilter(model, question, items);
  return items.filter((_, i) => accepted.has(i)).map((it) => it.text);
}
