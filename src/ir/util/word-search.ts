// The word search of a query condition, `matches(q, this.title, this.note)`, as its
// readers take it: the queryability gate, both node query renderers, the index
// suggestion and the mask refusal.

import type { ExprIR, TypeIR } from "../types/loom-ir.js";
import { walkExprDeep } from "./walk.js";

type Call = Extract<ExprIR, { kind: "call" }>;

export interface WordSearch {
  /** What is asked. */
  readonly asked: ExprIR;
  /** What is searched, in the order written. */
  readonly fields: readonly ExprIR[];
}

const unwrapped = (e: ExprIR): ExprIR => (e.kind === "paren" ? unwrapped(e.inner) : e);

/** The word search `e` is, or null. */
export function wordSearch(e: ExprIR): WordSearch | null {
  const call = unwrapped(e);
  if (call.kind !== "call" || !(call as Call).stdlibMatches) return null;
  const [asked, ...fields] = call.args;
  return asked ? { asked, fields } : null;
}

/** Does the condition `e` search words anywhere? */
export function hasWordSearch(e: ExprIR): boolean {
  let found = false;
  walkExprDeep(e, (n) => {
    if (wordSearch(n)) found = true;
  });
  return found;
}

/** A field a search reads as it is stored: one of the filtered row, or of the row
 *  of this type that an `exists` binds. */
export interface SearchedField {
  readonly field: string;
  readonly row?: TypeIR;
}

function storedField(e: ExprIR): SearchedField | undefined {
  const x = unwrapped(e);
  if (x.kind === "ref") return x.refKind === "this-prop" ? { field: x.name } : undefined;
  if (x.kind !== "member") return undefined;
  if (x.receiver.kind === "this") return { field: x.member };
  return x.receiver.kind === "ref" && x.receiver.refKind === "row"
    ? { field: x.member, row: x.receiverType }
    : undefined;
}

/** The fields of the word search `e` is; none where it is another expression. */
export function searchedFields(e: ExprIR): SearchedField[] {
  return wordSearch(e)?.fields.flatMap((f) => storedField(f) ?? []) ?? [];
}

/** Whether `e` is a field of a row, read as it is stored: what a search takes. */
export const isStoredField = (e: ExprIR): boolean => storedField(e) !== undefined;
