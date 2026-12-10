// ---------------------------------------------------------------------------
// Extern operation seam — the .NET domain extension point (extern (b)).
//
// An `operation X(...) extern { precondition … }` declares business logic the
// DSL can't express: the body carries only preconditions, and the mutation is
// hand-written by the user.  The aggregate emitter (`emit/entity.ts`) emits a
// real `X(...)` method that runs the preconditions, calls a `private partial
// XCore(...)` HOOK, then re-asserts invariants — the framework flow (load →
// preconditions → hook → invariants → save) is unchanged; only *what the hook
// is* changed, from an injected external `I<Op><Agg>Handler` to a MEMBER of the
// aggregate (so it reaches the aggregate's own `private` state natively — no
// setter widening; finding S10 fixed by construction).
//
// This module emits the *implementing* half: a SCAFFOLD-ONCE, user-owned
// partial file `Domain/<Plural>/<Agg>.Extern.cs` (`public sealed partial class
// <Agg>`) with one `XCore` implementing partial per extern op whose body
// `throw`s until filled.  The `loom:scaffold-once` marker on line 1 tells the
// CLI writer to PRESERVE the on-disk copy on regen (see
// `src/util/scaffold-once.ts`), so a filled-in hook survives every regenerate.
//
// Loud both ways: a MISSING implementation is a COMPILE error (`private partial`
// is an extended partial method — CS8795 with no implementing declaration), and
// an UNFILLED implementation is a runtime `NotImplementedException` (never a
// silent no-op — the pathology the injected dev-stub had).
// ---------------------------------------------------------------------------

import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { operationBodyUsesCurrentUser } from "../../../ir/util/op-gates.js";
import { escapeCsharpIdent, plural, upperFirst } from "../../../util/naming.js";
import { ROLE_ROOT } from "../layout.js";
import { renderCsType } from "../render-expr.js";

/** The C# param list for an extern op's hook — mirrors the aggregate method's
 *  signature EXACTLY (the implementing partial must match the defining one):
 *  the op's domain-typed params, plus a trailing `User currentUser` when the
 *  op references `currentUser`. */
function hookParams(op: AggregateIR["operations"][number]): string {
  const base = op.params.map((p) => `${renderCsType(p.type)} ${escapeCsharpIdent(p.name)}`);
  return [...base, ...(operationBodyUsesCurrentUser(op) ? ["User currentUser"] : [])].join(", ");
}

/** Render the scaffold-once user-owned extern-hook partial for an aggregate
 *  that declares ≥1 extern op — `Domain/<Plural>/<Agg>.Extern.cs`.  Returns
 *  `undefined` when the aggregate has no extern op (nothing to scaffold). */
export function renderExternHookImpl(agg: AggregateIR, ns: string): string | undefined {
  const externOps = agg.operations.filter((o) => o.extern);
  if (externOps.length === 0) return undefined;
  const anyUsesUser = externOps.some(operationBodyUsesCurrentUser);

  const hooks = externOps
    .map((op) => {
      const retType = op.returnType ? renderCsType(op.returnType) : "void";
      const msg = `extern operation '${op.name}' on ${agg.name} is not implemented — write its body in Domain/${plural(agg.name)}/${agg.name}.Extern.cs`;
      return (
        `    /// <summary>Hand-written domain hook for \`${op.name}\` — runs after the\n` +
        `    /// framework asserts the operation's preconditions and BEFORE it re-asserts\n` +
        `    /// invariants and saves.  A MEMBER of ${agg.name}, so it may mutate private\n` +
        `    /// state and add domain events (\`_domainEvents.Add(...)\`) directly.</summary>\n` +
        `    private partial ${retType} ${upperFirst(op.name)}Core(${hookParams(op)})\n` +
        // A braced body: the line you replace sits inside the method, so a
        // hook added to the model later merges in after the closing brace
        // instead of beside your edit (`generate --merge`).
        `    {\n` +
        `        throw new ExternNotImplementedException(${JSON.stringify(msg)});\n` +
        `    }`
      );
    })
    .join("\n\n");

  return `// This file is yours: it is written only when it is missing, and
// regeneration never overwrites it, so your implementation survives.
// Replace each \`throw\` with the operation's real domain logic.
// CA1822 (could be static) is silenced for the scaffold: the compiler only
// exempts a bare NotImplementedException body, and yours will read instance state.
#pragma warning disable CA1822
using System;
using System.Collections.Generic;
using System.Linq;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.Events;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
using ${ns}.${ROLE_ROOT.Domain}.Common;${anyUsesUser ? `\nusing ${ns}.Auth;` : ""}

namespace ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)};

public sealed partial class ${agg.name}
{
${hooks}
}
`;
}
