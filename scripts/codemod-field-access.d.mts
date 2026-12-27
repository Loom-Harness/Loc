export function moveFieldAccess(text: string, report?: (at: number) => void): string;
export function rewrite(file: string, text: string, report?: (at: number) => void): string;
export interface SpellingEdit {
  re: { [Symbol.matchAll](text: string): Iterable<RegExpMatchArray> };
  to(m: RegExpMatchArray): string;
}
export const FIELD_ACCESS_FORMS: { forth: SpellingEdit; back: SpellingEdit };
export function readsAccessInFront(grammar: string): boolean;
