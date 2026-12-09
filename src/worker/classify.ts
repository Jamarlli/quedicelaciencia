/**
 * Qué le preguntamos al modelo de decisión sobre cada abstract.
 *
 * Las instrucciones van en inglés (la literatura y el modelo lo están); la
 * pregunta del usuario puede ir en cualquier idioma dentro del `state`.
 */

import { paperWeight } from "../core/evidence";
import type { Classification, Paper, PaperResult } from "../core/models";
import {
  type Answer,
  type Choice,
  type ChoiceAnswer,
  DecisionError,
  type DecisionModel,
  type Noul,
  type NoulAnswer,
} from "./decision/base";

export const RELEVANCE_THRESHOLD = 0.5;
export const CONFIDENCE_THRESHOLD = 0.5;

export const QUESTIONS: { relevant: Noul; answer: Choice; design: Choice; humans: Noul } = {
  relevant: {
    type: "noul",
    instructions:
      "Does this abstract report its own findings (the study's results, or the pooled " +
      "results of a systematic review/meta-analysis) that directly address the `question`? " +
      "Mentioning the topic in the background or citing other studies does not count.",
  },
  answer: {
    type: "choice",
    instructions:
      "Based only on the findings this paper itself reports in the abstract, " +
      "how does it answer the `question`?",
    criteria: {
      yes: "The findings support an affirmative answer to the question.",
      no: "The findings support a negative answer (the opposite effect or harm).",
      partial: "Supports it only for some subgroups, outcomes or conditions, or the effect is weak.",
      no_effect: "Finds no significant effect or association.",
      inconclusive: "Evidence is insufficient, mixed or contradictory; the authors draw no firm conclusion.",
      not_addressed: "The paper does not answer the question.",
    },
  },
  design: {
    type: "choice",
    instructions: "What is the design of this study?",
    criteria: {
      meta_analysis: "Systematic review and/or meta-analysis.",
      rct: "Randomized controlled trial (including field experiments with random assignment).",
      quasi_experimental:
        "Quasi-experimental or natural experiment: difference-in-differences, regression discontinuity, instrumental variables, interrupted time series.",
      cohort: "Prospective or retrospective cohort study.",
      case_control: "Case-control study.",
      observational: "Other observational or correlational study (panel data, ecological or register data analysis).",
      cross_sectional: "Cross-sectional or survey study.",
      modelling: "Modelling, simulation or theoretical analysis.",
      animal_in_vitro: "Animal, cell or in vitro study.",
      narrative_review: "Narrative review, guideline, editorial or opinion.",
      qualitative: "Qualitative study (interviews, focus groups, ethnography).",
      other: "Any other design (case report, protocol, etc.).",
    },
  },
  humans: { type: "noul", instructions: "Is this a study in humans?" },
};

/**
 * Ciencias físicas (#61): la evidencia son medidas, límites experimentales, observaciones y
 * simulaciones, no ensayos ni cohortes. Con las preguntas generales Jev marcaba como relevante 1 de
 * 26 papers sobre materia oscura y WIMPs; con estas, 6 (y 7 de 13 sobre el Planeta Nueve frente a
 * 2), clasificando las búsquedas sin detección como «sin efecto» y las alternativas como «no».
 */
export const PHYSICAL_QUESTIONS: typeof QUESTIONS = {
  relevant: {
    type: "noul",
    instructions:
      "Does this abstract report its own results that bear on the `question`: experimental measurements or limits, " +
      "observations or data analyses, simulations compared with data, or a review summarizing such results? Results " +
      "that support, constrain, disfavor or fail to detect what the question asks about all count. Instrument or " +
      "method descriptions without results, and theory unrelated to the question, do not count.",
  },
  answer: {
    type: "choice",
    instructions: "Based only on the results this paper itself reports in the abstract, how do they bear on the `question`?",
    // Una búsqueda sin detección que solo fija límites no responde la pregunta: no concluyente.
    // Con «sin efecto», los límites a la masa absoluta del neutrino contaban en contra de que la tenga
    criteria: {
      yes: "The results support or provide evidence for an affirmative answer (a detection, a measurement or a fit favouring it).",
      no: "The results disfavor, exclude or rule out an affirmative answer, or support an alternative explanation.",
      partial: "Consistent only in some models, parameter ranges or conditions, or a tentative hint that is not significant.",
      no_effect: "A measurement precise enough to test the claim shows the effect is absent (consistent with zero where the question expects it).",
      inconclusive: "No detection that only sets limits (it neither confirms nor rules out the answer), or ambiguous results with no conclusion about the question.",
      not_addressed: "The paper does not bear on the question.",
    },
  },
  design: {
    type: "choice",
    instructions: "What kind of study is this?",
    criteria: {
      meta_analysis: "Review or combined analysis summarizing results of many experiments or observations.",
      measurement: "Experiment, measurement or observation producing new data (including searches that set limits).",
      modelling: "Theoretical model, calculation or simulation not directly fitted to new data.",
      narrative_review: "Narrative overview, perspective or opinion without new results.",
      other: "Anything else (instrument description, proposal, etc.).",
    },
  },
  humans: QUESTIONS.humans,
};

/** Preguntas a Jev según la disciplina de la pregunta. */
export function questionsFor(field?: string | null): typeof QUESTIONS {
  return field === "physical" ? PHYSICAL_QUESTIONS : QUESTIONS;
}

// Sufijo de la clave de caché de la variante de ciencias físicas (cambia si cambian sus preguntas)
export const PHYSICAL_KEY = "+physical2";

/** Clave de modelo de la caché: la variante de preguntas cambia las clasificaciones. */
export function modelKey(jevModel: string, field?: string | null): string {
  return field === "physical" ? `${jevModel}${PHYSICAL_KEY}` : jevModel;
}

export function buildState(paper: Paper, question: string, questionEn?: string | null) {
  return {
    // Si hay traducción, el modelo evalúa la versión inglesa (mismo idioma que el abstract)
    question: questionEn || question,
    title: paper.title,
    abstract: paper.abstract,
    year: paper.year ?? null,
    publication_types: paper.publication_types,
  };
}

export function toClassification(answers: Record<string, Answer>, humanFocus = true): Classification {
  const relevant = answers.relevant as NoulAnswer;
  const answer = answers.answer as ChoiceAnswer;
  const design = answers.design as ChoiceAnswer;
  const humans = answers.humans as NoulAnswer;
  const c: Classification = {
    relevance: relevant.p_yes,
    raw_answer: answer.choice,
    answer_probabilities: answer.probabilities,
    answer_confidence: answer.confidence,
    design: design.choice,
    design_confidence: design.confidence,
    design_probabilities: design.probabilities,
    humans: humans.p_yes,
    answer: relevant.p_yes >= RELEVANCE_THRESHOLD ? answer.choice : "not_addressed",
    uncertain: answer.confidence < CONFIDENCE_THRESHOLD,
    weight: 0,
  };
  c.weight = paperWeight(c, humanFocus);
  return c;
}

export async function classifyPaper(
  paper: Paper,
  question: string,
  model: DecisionModel,
  questionEn?: string | null,
  humanFocus = true,
  field?: string | null,
): Promise<PaperResult> {
  try {
    const answers = await model.decide(buildState(paper, question, questionEn), questionsFor(field));
    return { paper, classification: toClassification(answers, humanFocus), error: null };
  } catch (e) {
    if (e instanceof DecisionError) return { paper, classification: null, error: e.message };
    throw e;
  }
}
