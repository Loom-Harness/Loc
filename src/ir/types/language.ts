// The ubiquitous-language dictionary — `language <Name> { term <T> { plural: P } }`.

export interface LanguageTermIR {
  /** The dictionary the term is declared in. */
  language: string;
  /** The term, spelled as the model names it (an aggregate or part name). */
  name: string;
  /** The declared plural; absent when the term declares none. */
  plural?: string;
  description?: string;
}
