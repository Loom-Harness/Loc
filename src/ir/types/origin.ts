// ---------------------------------------------------------------------------
// Origin spine — provenance chain from a structural IR node back to the
// `.ddd` source that produced it (or the macro call / derivation that did,
// when there is no direct source span).
//
// See https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/source-map-and-debugging.md §4 for the north star and
// the pinned design decisions (byte offsets not line/col, a chain not a
// single span, inline field not a side-table).
// ---------------------------------------------------------------------------

/** Byte-offset span into a `.ddd` source, same shape as `ProvSite.source.span`
 *  (`loom-ir.ts`). */
export interface OriginSpan {
  start: number;
  end: number;
}

/** Carried by a binding, and by whatever names it, where the IR's name is not the
 *  author's: on an `op-call` it is the written name of its `target`.
 *  `util/written-name.ts` reads it. */
export interface Written {
  written?: string;
}

/** A real span of user-written `.ddd` text. */
export interface SourceRef {
  kind: "source";
  path: string;
  span: OriginSpan;
}

/** A construct synthesized by a macro — points at the `with <macro>(...)`
 *  call site.  `inner` optionally chains to a more specific origin (e.g. a
 *  nested macro invocation) when one is known. */
export interface MacroRef {
  kind: "macro";
  macro: string;
  call: SourceRef;
  inner?: OriginRef;
}

/** A construct derived by the toolchain with no source of its own — e.g.
 *  auto-`findAll`, `wireShape`.  `from` optionally chains to the origin of
 *  the fact it was derived from. */
export interface DerivedRef {
  kind: "derived";
  reason: string;
  from?: OriginRef;
}

/** Provenance chain back to the `.ddd` source (or macro call, or
 *  derivation) that produced an IR node. */
export type OriginRef = SourceRef | MacroRef | DerivedRef;

/** True when the node was produced by a MACRO rather than written by the
 *  author — i.e. it has no declaration header in the `.ddd` to point a
 *  "declare X here" diagnostic at.  Both spellings the expander produces
 *  count: a `macro` ref when the `with <macro>(...)` call site has a CST, and
 *  the `macro:<name>` derived ref when it doesn't (a nested invocation).
 *
 *  A rule that tells the author to edit a declaration must consult this
 *  first — the alternative is a diagnostic naming a line that does not
 *  exist. */
export function isMacroEmitted(origin: OriginRef | undefined): boolean {
  if (!origin) return false;
  if (origin.kind === "macro") return true;
  return origin.kind === "derived" && origin.reason.startsWith("macro:");
}

/** The name of the macro that produced the node, when one did — the
 *  `with <macro>(...)` the author would have to edit, since the member
 *  itself has no header of its own.  Mirrors `isMacroEmitted`'s two
 *  spellings; `undefined` for anything author-written or purely derived. */
export function macroNameOf(origin: OriginRef | undefined): string | undefined {
  if (!origin) return undefined;
  if (origin.kind === "macro") return origin.macro;
  if (origin.kind === "derived" && origin.reason.startsWith("macro:")) {
    return origin.reason.slice("macro:".length);
  }
  return undefined;
}

/** Walk the chain to the nearest real source span: a `macro` resolves
 *  through its `call`, a `derived` resolves through `from` (if present).
 *  Returns `undefined` only for a bare `derived` ref with no `from` chain. */
export function resolveToSource(origin: OriginRef | undefined): SourceRef | undefined {
  if (!origin) return undefined;
  switch (origin.kind) {
    case "source":
      return origin;
    case "macro":
      return origin.call;
    case "derived":
      return resolveToSource(origin.from);
  }
}
