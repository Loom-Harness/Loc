// For-comprehension primitive: emitFor renders a `For { each: <coll>,
// <item> => <markup> }` list comprehension.  The collection expression
// and the per-item markup body walk through the shared engine; the
// framework-divergent iteration shape (`.map` + keyed Fragment / Vue
// `v-for` / Svelte `{#each}`) is delegated to the active target's
// `renderForEach` seam — the markup-structural analogue of `match` /
// ternary children, NOT the domain-level collection ops the expression
// renderers own.

import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { giveUp } from "../give-up.js";
import { lambdaArg, namedArgValue, positionalArgs } from "../shared/args.js";
import { viewOverDirectRead } from "../shared/direct-read.js";
import { cellRowAggregate, extendRowScope } from "../shared/row-field-type.js";
import type { ChildSlot } from "../target.js";
import type { WalkContext } from "../walker-core.js";
import { emitExpr, enterScope, propagateChildFlags, targetIdent, walk } from "../walker-core.js";
import { emitQueryView } from "./controls.js";

/** `For { each: <coll>, empty?: <markup>, <item> => <markup> }`.
 *
 *  Surface:
 *    - `each:` — the collection expression (or the first positional
 *      non-lambda arg).  Required.
 *    - the item renderer — the first positional lambda (`o => Card { … }`),
 *      whose param binds to the emitted iteration variable.  Required.
 *    - `empty:` — optional markup rendered when the collection is empty
 *      (`empty: Empty("No orders yet.")`).  A plain markup arg (no item
 *      binding), so it's grammar-clean — unlike `key:` below.  Lowers to
 *      Svelte's native `{:else}`, a TSX `length === 0 ? … : .map(…)`
 *      ternary, a Vue `v-if` sibling `<template>`, and a HEEx
 *      `Enum.empty?/1` guard.
 *
 *  The list key is the synthesised loop index.  A source-level `key:`
 *  override isn't offered: the grammar can't place a second lambda arg
 *  next to a brace-body item lambda (`o => Card { … }`), so it would be
 *  unwritable in practice; the `renderForEach` seam still takes a
 *  `keyExpr` so a programmatic IR (or a future grammar) can supply one.
 *
 *  Lowers to the target's native iteration via `renderForEach`. */
export function emitFor(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
  /** The slot this `For` occupies — a children SEQUENCE (splice admissible)
   *  or a single-expression VALUE slot (it is not).  Handed straight to the
   *  target: only the target knows whether ITS children slot is a real list
   *  literal, and the walker is the only layer that knows WHICH slot this is.
   *  Defaults to the restrictive answer, like every other `ChildSlot`. */
  slot: ChildSlot = "value",
): string {
  const positionals = positionalArgs(call);
  // Collection: `each:` named arg, else the first positional non-lambda.
  const collArg = namedArgValue(call, "each") ?? positionals.find((a) => a.kind !== "lambda");
  if (!collArg) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-missing",
      `For: missing 'each:' collection expression (e.g. For { each: orders, o => … })`,
    );
  }
  const view = viewOverDirectRead(call, collArg, ctx);
  if (view) return emitQueryView(view, ctx, depth);
  // Item renderer: first positional lambda, else a `render:` named lambda.
  const itemLam =
    positionals.find((a): a is ExprIR & { kind: "lambda" } => a.kind === "lambda") ??
    lambdaArg(call, "render");
  if (!itemLam) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-missing",
      `For: missing item lambda (e.g. For { each: orders, o => Card { … } })`,
    );
  }
  if (!itemLam.body) {
    // Block-body lambdas have no markup result — a For item must be an
    // expression (markup).  Surface the gap rather than emit nothing.
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-invalid",
      `For: item lambda must be an expression body, not a block`,
    );
  }

  const collExpr = emitExpr(collArg, ctx);
  // The loop binder is spelled through `escapeIdent` (a Dart-reserved /
  // F#-keyword name); the synthesised index derives from the SOURCE name, so it
  // is never itself a keyword (`classIdx`, not `class_Idx` / ``class``Idx).
  const itemVar = targetIdent(ctx, itemLam.param);
  const indexVar = `${itemLam.param}Idx`;

  // Walk the per-item markup with the item param bound to the emitted
  // iteration variable (its own name — the target spells the loop
  // binding identically) AND with the aggregate that item IS recorded on
  // `listRowAggregates`.
  //
  // The second half is `extendRowScope`, the same scope opener `Table` and
  // `DataGrid` cells use: `For` is the third row-rendering primitive and it
  // was the one left out, so every resolution built on the row-aggregate map
  // (`apiReadMemberType` → `IdLink`'s optional guard; the op-form refusal's
  // reason) answered "unknown" for a `For` item.  `cellRowAggregate` reads the
  // enclosing `QueryView`'s recording through both the bare-ref and the
  // server-paged `rows.items` spellings, exactly as the cell path does.
  const bodyCtx: WalkContext = enterScope(
    extendRowScope(ctx, itemLam.param, itemVar, cellRowAggregate(collArg, ctx)),
    { kind: "row", param: itemLam.param, collection: collArg },
  );
  // The `"value"` slot is F-024: this body renders into a VALUE position, so a
  // nested `For` must splice rather than emit a statement (Feliz FS0747 /
  // Flutter `...`).  Orthogonal to the row scope above — one says what `item`
  // resolves to, the other says how the body is allowed to render.
  const body = walk(itemLam.body, bodyCtx, depth + 1, "value");
  propagateChildFlags(ctx, bodyCtx);

  // Optional empty-state arm — plain markup (no item binding), walked in
  // the parent ctx so its child flags mutate `ctx` directly.
  const emptyArg = namedArgValue(call, "empty");
  const emptyBody = emptyArg ? walk(emptyArg, ctx, depth + 1, "value") : undefined;

  // TSX wraps each iteration in a keyed `<Fragment>` — flag the shell
  // to import it.  Vue/Svelte iterate natively and never read this.
  if (ctx.target.framework === "react") ctx.usesFragment = true;

  return ctx.target.renderForEach(
    collExpr,
    itemVar,
    indexVar,
    indexVar,
    body,
    depth,
    emptyBody,
    slot,
  );
}
