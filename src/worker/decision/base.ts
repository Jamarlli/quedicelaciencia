/**
 * Tipos de pregunta/respuesta propios, independientes del backend.
 *
 * Reflejan los primitivos de Jev (noul, choice, score) para que el backend de
 * Jev sea una traducción directa, pero cualquier otro modelo (p. ej. uno abierto
 * en local) puede implementar `DecisionModel` con estos mismos tipos.
 */

/** Pregunta sí/no. Respuesta: probabilidad de "sí". */
export interface Noul {
  type: "noul";
  instructions: string;
}
/** Elegir una opción. `criteria` = {clave: descripción}. */
export interface Choice {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
}
/** Puntuar en niveles ordenados (2-10), de menor a mayor. */
export interface Score {
  type: "score";
  instructions: string;
  criteria: string[];
}
export type Question = Noul | Choice | Score;

export interface NoulAnswer {
  type: "noul";
  p_yes: number;
}
export interface ChoiceAnswer {
  type: "choice";
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}
export interface ScoreAnswer {
  type: "score";
  score: number;
  probabilities: number[];
  confidence: number;
}
export type Answer = NoulAnswer | ChoiceAnswer | ScoreAnswer;

/** Fallo del backend de decisión (red, auth, respuesta inválida). */
export class DecisionError extends Error {}

export interface DecisionModel {
  readonly name: string;
  decide(state: string | Record<string, unknown>, questions: Record<string, Question>): Promise<Record<string, Answer>>;
}
