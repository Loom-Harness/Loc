// The model's rules in the reference OpenAPI document: one `x-rules` vendor
// extension per operation (owner rulings 661, 663, 667).
//
// The shapes and statuses of an operation say what a request and a response
// look like; `x-rules` says what the server must check to answer it, so a
// server written in another stack can be built and judged against the same
// model.  It is rendered from `entryRules` alone, the same plan facts the
// briefs read (`test/system/entry-rules-census.test.ts`):
//
//   x-rules:
//     tenancy        the entry's tenant frame (`tenantOwned`, `crossTenant`,
//                    `registry`, `callerTenant`, …), present under a tenancy
//     selfScope      on the registry: how the claim binds to the row id
//     requires       each gate as written, `beforeLoad`, `afterLoad` or
//                    `inBody`; 403
//     allowedWhen    on a `can_<op>` probe, the gates that fold into its
//                    `{ allowed }` answer
//     invariants     each rule a save of a written aggregate checks, with the
//                    `errors[].code` a refusal carries when the rule is named
//                    and `brokenByBody: 500` where an operation body runs: a
//                    state it computes that breaks the rule is a bug
//     preconditions  the operation's own `precondition`s
//     references     each persisted reference and where it must resolve
//                    (`row-tenant`: refused like a missing row outside it)
//     update         `merge-patch` on the canonical update
//     concurrency    `ifMatch: optional` where the write reads `If-Match`,
//                    `etag: true` where the read sends one
//
// A rule is stated as the model spells it.  It is never translated into a
// JSON-Schema keyword: only some rules are expressible there, and a rule half
// translated would read as the whole rule.

import { type EntryRules, entryRules, refusal } from "../ir/plan/entry-rules.js";
import { type Entry, entrySurface, httpEntries } from "../ir/plan/entry-surface.js";
import type { BoundedContextIR, DeployableIR, SystemIR } from "../ir/types/loom-ir.js";

type Json = Record<string, unknown>;

/** The `x-rules` object of every api entry of `d`, keyed `<method> <path>`. */
export function operationRules(
  sys: SystemIR,
  d: DeployableIR,
  contexts: readonly BoundedContextIR[],
): Map<string, Json> {
  const out = new Map<string, Json>();
  const surface = entrySurface({ deployable: d, contexts, sys });
  for (const entry of httpEntries(surface)) {
    if (entry.role !== "api" || entry.trigger.via !== "http") continue;
    const rules = renderRules(entry, entryRules(entry, { sys, contexts }), !!sys.tenancy);
    out.set(`${entry.trigger.method} ${entry.trigger.path}`, rules);
  }
  return out;
}

/** One entry's rules as the `x-rules` object; empty sections are left out. */
function renderRules(entry: Entry, rules: EntryRules, tenancy: boolean): Json {
  const out: Json = {};
  if (tenancy) out.tenancy = entry.tenancy;
  if (rules.floor?.selfScope) out.selfScope = rules.floor.selfScope;
  const refusing = rules.gates.filter((g) => !g.folds);
  if (refusing.length > 0) {
    out.requires = refusing.map((g) => ({
      rule: g.source ?? "(derived)",
      rung: g.rung,
    }));
  }
  const folding = rules.gates.filter((g) => g.folds);
  if (folding.length > 0) out.allowedWhen = folding.map((g) => g.source ?? "(derived)");
  const invariants = rules.saves.flatMap((s) =>
    s.invariants.map((i) => ({
      aggregate: s.aggregate,
      rule: i.source,
      ...(i.key ? { code: i.key } : {}),
      // Absent, a break refuses the request (422).
      ...(i.defect ? { brokenByBody: refusal("internal").status } : {}),
    })),
  );
  if (invariants.length > 0) out.invariants = invariants;
  const preconditions = rules.saves.flatMap((s) =>
    s.preconditions.map((p) => ({ rule: p.source, ...(p.key ? { code: p.key } : {}) })),
  );
  if (preconditions.length > 0) out.preconditions = preconditions;
  const references = rules.saves.flatMap((s) =>
    s.references.map((r) => ({
      aggregate: s.aggregate,
      field: r.part ? `${r.part}.${r.field}` : r.field,
      target: r.target,
      scope: r.scope,
    })),
  );
  if (references.length > 0) out.references = references;
  if (rules.update) out.update = rules.update;
  if (rules.concurrency.ifMatch || rules.concurrency.etag) {
    out.concurrency = {
      ...(rules.concurrency.ifMatch ? { ifMatch: "optional" } : {}),
      ...(rules.concurrency.etag ? { etag: true } : {}),
    };
  }
  return out;
}
