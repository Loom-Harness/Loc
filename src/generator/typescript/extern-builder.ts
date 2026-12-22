import type { AggregateIR, BoundedContextIR } from "../../ir/types/loom-ir.js";
import { operationBodyUsesCurrentUser } from "../../ir/util/op-gates.js";
import { enumPool, valueObjectPool } from "../../ir/util/reachable-types.js";
import { lowerFirst } from "../../util/naming.js";
import { tsImportSlot } from "../_imports/ts.js";
import { renderOperationReturnType } from "./emit/aggregate.js";
import {
  aggregateBaseModule,
  aggregateExternModule,
  authModule,
  barrel,
  NODE_MODULES,
} from "./layout.js";
import { renderTsType } from "./render-expr.js";
import { T, TT } from "./ts-symbols.js";

// ---------------------------------------------------------------------------
// Extern operation seam — the TS/Hono domain extension point
// (extern-domain-extension-point.md §3a, decision (b)).
//
// An `operation X(...) extern` declares case-1 business logic the DSL can't
// express: preconditions in the body, the mutation hand-written by the user.
// The extension point is a MEMBER of the aggregate, not an injected per-op
// handler registry — a `protected abstract
// <op>Extern(...)` hook (emitted on the abstract `<Agg>Base` by
// `emit/aggregate.ts`) that the operation method calls between preconditions
// and invariants.
//
// This module emits the co-located, USER-OWNED implementation: a SCAFFOLD-ONCE
// concrete subclass `class <Agg> extends <Agg>Base` (`domain/<agg>.ts`) whose
// default `<op>Extern` bodies `raise` loudly.  It carries the
// `loom:scaffold-once` marker so `ddd generate` re-runs PRESERVE the user's
// filled-in implementation (see `src/util/scaffold-once.ts`).  A missing impl
// is BOTH a compile error (unimplemented abstract) and a loud runtime throw; a
// newly-added extern op fails the build until its hook is written — mirrors the
// Elixir analog (`src/generator/elixir/vanilla/extern-emit.ts`, #1841).
//
// Everyone still imports the concrete `<Agg>` from `domain/<agg>`, so nothing
// downstream changes.
// ---------------------------------------------------------------------------

/** Emit the scaffold-once concrete subclass for an aggregate with ≥1 extern op.
 *  Returns "" when the aggregate has no extern op (caller skips it). */
export function buildExternSubclassFile(agg: AggregateIR, ctx: BoundedContextIR): string {
  const externOps = agg.operations.filter((o) => o.extern);
  if (externOps.length === 0) return "";

  const slug = lowerFirst(agg.name);
  const methods: string[] = [];
  const sigScanParts: string[] = [];
  for (const op of externOps) {
    const usesUser = operationBodyUsesCurrentUser(op);
    // Params are `_`-prefixed (unused in the throwing stub — keeps the emitted
    // file's Biome lint clean); the user renames them when filling in the body.
    const params = [
      ...op.params.map((p) => `_${p.name}: ${renderTsType(p.type)}`),
      usesUser ? `_currentUser: ${TT.User}` : "",
    ]
      .filter(Boolean)
      .join(", ");
    const ret = op.returnType ? renderOperationReturnType(op.returnType, ctx) : "void";
    sigScanParts.push(params, ret);
    const hookName = `${lowerFirst(op.name)}Extern`;
    const msg = `extern operation '${op.name}' on ${agg.name} is not implemented — write its body in ${slug}.extern.ts`;
    methods.push(
      // `NotImplementedError`, not a bare `Error`: an unfilled seam is an ABSENT
      // implementation, not a server fault, and the router's ladder maps this
      // class to 501 carrying the message above.  A bare `Error` fell through to
      // the generic 500 `"internal"` arm — the same answer a real crash gives,
      // with the file-to-fill-in hint discarded on the way out.
      `  protected override ${hookName}(${params}): ${ret} {\n` +
        `    throw new ${T.NotImplementedError}(${JSON.stringify(msg)});\n` +
        `  }`,
    );
  }

  // Header imports = whatever the override SIGNATURES reference (blank the
  // string literals first so a name inside the throw message can't count).
  const scan = sigScanParts.join(" ").replace(/"(?:\\.|[^"\\])*"/g, '""');
  const refersTo = (n: string): boolean => new RegExp(`\\b${n}\\b`).test(scan);
  // Kept in the emitted file's ASCII import order (Biome's sorter): the
  // kernel's `../kernel/errors` sorts before the sibling `./<agg>.base`.
  const imports: string[] = [
    `import { NotImplementedError } from "${NODE_MODULES.errors}";`,
    `import { ${agg.name}Base } from "${aggregateBaseModule(agg.name)}";`,
  ];
  // Re-export the entity-part classes (emitted in `<agg>.base.ts`) so
  // `domain/<agg>` stays the single import surface: consumers (repositories,
  // the wire mapper) import `<Agg>` + its parts from here regardless of the
  // base/subclass split.
  if (agg.parts.length > 0) {
    imports.push(
      `export { ${agg.parts.map((p) => p.name).join(", ")} } from "${aggregateBaseModule(agg.name)}";`,
    );
  }
  imports.push(tsImportSlot(barrel("ids")));
  imports.push(tsImportSlot(authModule("user-types")));
  const voEnum = [
    ...new Set([...valueObjectPool(ctx).map((v) => v.name), ...enumPool(ctx).map((e) => e.name)]),
  ]
    .filter(refersTo)
    .sort();
  if (voEnum.length > 0)
    imports.push(`import { ${voEnum.join(", ")} } from "${barrel("value-objects")}";`);

  return `// This file is yours: it is written only when it is missing, and
// regeneration never overwrites it, so your implementation survives.
// Replace each \`throw\` with the operation's real domain logic.
${imports.join("\n")}

/**
 * ${agg.name} — the concrete aggregate.  Loom generates the machinery in
 * \`${slug}.base.ts\` (regenerated each run) and leaves each \`extern\` operation's
 * hand-written body to you here.  Every \`*Extern\` method is the body of an
 * \`operation … extern\`: mutate \`this._<field>\` directly and call
 * \`this._raiseEvent(...)\` to emit; the framework runs the operation's
 * preconditions before and re-asserts invariants after.
 */
export class ${agg.name} extends ${agg.name}Base {
${methods.join("\n\n")}
}
`;
}

/** The generated `domain/<agg>.ts` of an aggregate with extern operations:
 *  a re-export of the user's subclass (and the parts it re-exports), so every
 *  import of `domain/<agg>` reaches the concrete class. */
export function externReexportFile(agg: AggregateIR): string {
  const slug = lowerFirst(agg.name);
  return `// ${agg.name} is implemented in ./${slug}.extern.ts (yours); this module re-exports it.
export * from "${aggregateExternModule(agg.name)}";
`;
}
