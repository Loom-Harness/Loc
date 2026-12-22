// -------------------------------------------------------------------------
// Cross-context type-name collisions on one deployable
// (`loom.hosted-type-name-collision`).
//
// A deployable generates ONE project for every context it hosts, and every
// backend lays the domain types of that project out in a flat, per-kind
// namespace: `Domain/Enums/Status.cs`, `domain/order.ts`, `app/<context>/domain.py`,
// a single `value-objects.ts` / `events.py` module.  Two hosted contexts that
// each declare an `aggregate Order`, a `valueObject Money`, an `enum Status`,
// an `event Done`, a `workflow place`, a handler or a payload therefore write the same output path (java / .NET refuse
// with an emission-clobber crash) or the same module-level symbol (node /
// python / elixir silently keep one declaration and drop the other's fields).
// The names are legal within their own context, so no per-context check sees
// the clash; this one compares them across the contexts a deployable hosts.
//
// A root-level declaration is one declaration however many contexts see it;
// where a generator still writes it once per context,
// `hosted-shared-record-checks.ts` refuses that use.
//
// The names are compared case-insensitively: the emitted paths and file names
// are derived from them, and a case-insensitive filesystem merges two files
// whose names differ only by case.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { isBuiltinShared } from "../../../util/builtin-type-names.js";
import { plural } from "../../../util/naming.js";
import type { BoundedContextIR, PayloadIR, SystemIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { validateHostedSharedRecords } from "./hosted-shared-record-checks.js";

type TypeKind =
  | "aggregate"
  | "value object"
  | "enum"
  | "event"
  | "workflow"
  | "handler"
  | "payload";

/** A type a context sees: its kind, its name, the aggregate whose diagnostic
 *  already covers it, and whether it is a root-level record — one declaration
 *  folded into every context, which collides with a context's own record of
 *  that name but not with itself. */
type DeclaredType = [kind: TypeKind, name: string, mirrors?: string, rootLevel?: true];

/** The domain types a context declares, by kind.  A value object, enum or
 *  payload-family record (`payload`, `command`, `query`, `response`, `error`)
 *  declared at the root of a file (the shared kernel) is folded into every
 *  context but is ONE declaration that every backend emits once, so it is not a
 *  per-context declaration.  The built-in `Money` / `Currency` are reserved
 *  names, so every context that names them carries the same declaration and
 *  each backend emits identical content at the shared path. */
function declaredTypes(ctx: BoundedContextIR): DeclaredType[] {
  const out: DeclaredType[] = [];
  for (const a of ctx.aggregates) out.push(["aggregate", a.name]);
  for (const v of ctx.valueObjects)
    if (!v.systemLevel && !isBuiltinShared(v.name)) out.push(["value object", v.name]);
  for (const e of ctx.enums)
    if (!e.systemLevel && !isBuiltinShared(e.name)) out.push(["enum", e.name]);
  for (const e of ctx.events) out.push(["event", e.name]);
  for (const w of ctx.workflows) out.push(["workflow", w.name]);
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])])
    out.push(["handler", h.name, handlerAggregate(h.name, ctx)]);
  // An event is reachable as a same-named payload (already reported as the
  // event); a synthesized generic / union payload follows its arguments.
  const eventNames = new Set(ctx.events.map((e) => e.name));
  for (const p of ctx.payloads)
    if (!p.synthesized && !eventNames.has(p.name))
      out.push(
        p.systemLevel
          ? ["payload", p.name, undefined, true]
          : ["payload", p.name, mirroredAggregate(p, ctx)],
      );
  return out;
}

/** The aggregate a contract record (`command` / `query` / `response`) is named
 *  after — `<X>Response` for an aggregate or part `X`, `<Verb><Agg>Command`,
 *  `<Verb><Agg>Query`, `Get<Agg>ByIdQuery` — or undefined.  Every exposed context carries such a
 *  record per aggregate, so when the aggregate itself collides the record
 *  collides with it, and the aggregate's diagnostic already reports that. */
function mirroredAggregate(p: PayloadIR, ctx: BoundedContextIR): string | undefined {
  const suffixes: Record<string, string> = {
    response: "Response",
    command: "Command",
    query: "Query",
  };
  const suffix = suffixes[p.kind];
  if (!suffix || !p.name.endsWith(suffix)) return undefined;
  const stem = p.name.slice(0, -suffix.length);
  for (const a of ctx.aggregates) {
    if (p.kind === "response") {
      if (stem === a.name || a.parts.some((part) => part.name === stem)) return a.name;
    } else if (stem.endsWith(a.name) || stem.endsWith(`${a.name}ById`)) return a.name;
  }
  return undefined;
}

/** The aggregate a handler is named after — `<Verb><Agg>`, `Get<Agg>ById`,
 *  `List<Aggs>`, the names `handlers` gives the handlers it writes per
 *  aggregate — or undefined.  Renaming a colliding aggregate renames those
 *  handlers with it, so the aggregate's diagnostic reports them; a hand-named
 *  handler that still collides after the rename is reported then. */
function handlerAggregate(name: string, ctx: BoundedContextIR): string | undefined {
  for (const a of ctx.aggregates)
    if (name.endsWith(a.name) || name.endsWith(`${a.name}ById`) || name.endsWith(plural(a.name)))
      return a.name;
  return undefined;
}

export function validateHostedTypeNames(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);
  // One diagnostic per colliding (kind, name, context pair) — two deployables
  // hosting the same pair describe one defect.
  const seen = new Set<string>();
  for (const dep of sys.deployables) {
    const firstOwner = new Map<string, { ctx: string; rootLevel?: true }>();
    const hosted = dep.contextNames.flatMap((n) => ctxByName.get(n) ?? []);
    for (const ctx of hosted) {
      const ctxName = ctx.name;
      for (const [kind, name, mirrors, rootLevel] of declaredTypes(ctx)) {
        if (mirrors !== undefined) {
          const aggOwner = firstOwner.get(`aggregate/${mirrors.toLowerCase()}`)?.ctx;
          if (aggOwner !== undefined && aggOwner !== ctxName) continue;
        }
        const key = `${kind}/${name.toLowerCase()}`;
        const owner = firstOwner.get(key);
        if (owner === undefined) {
          firstOwner.set(key, { ctx: ctxName, rootLevel });
          continue;
        }
        const first = owner.ctx;
        if (first === ctxName || (owner.rootLevel && rootLevel)) continue;
        const id = `${key}/${first}/${ctxName}`;
        if (seen.has(id)) continue;
        seen.add(id);
        diags.push({
          severity: "error",
          message: diagMessage("loom.hosted-type-name-collision", {
            kind,
            name,
            ctxName,
            first,
            deployable: dep.name,
          }),
          source: `${sys.name}/${ctxName}/${name}`,
          code: "loom.hosted-type-name-collision",
        });
      }
    }
    validateHostedSharedRecords(sys.name, dep, hosted, seen, diags);
  }
}
