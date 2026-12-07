// ---------------------------------------------------------------------------
// `loom.sensitive-served-unmasked` — a served `sensitive(…)` field must say who
// reads it (ruling 241).
//
// `field: T sensitive(pii)` tags the value as a data category; the tag alone
// redacts the synthesized `inspect` and nothing on the wire.  A field a read
// serves therefore declares how it is protected there: `mask unless <pred>`
// (redacted at the response boundary for every caller the predicate does not
// admit), or `internal` / `secret` (never served).  A tagged field with none of
// the three would be sent in cleartext to every caller allowed to read its
// aggregate, so the model is refused.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type { EnrichedBoundedContextIR, EnrichedLoomModel, FieldIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** Access roles that never reach an API read.  `forApiRead`
 *  (`src/ir/enrich/wire-projection.ts`) filters exactly these two out of the
 *  response projection, so a sensitive field carrying one is not disclosed.  Read off `FieldIR.access` rather than the
 *  recomputed wire shape: `sensitive(...)` is a PROPERTY-site declaration, so
 *  the property is the whole population, and the phase-6 projection helper
 *  stays on the far side of the phase boundary. */
const NOT_DISCLOSED_ON_READ: ReadonlySet<string> = new Set(["internal", "secret"]);

/** One error per sensitive field a read would serve in cleartext.  Ordered by
 *  system, context, aggregate then declaration order, so the output is
 *  stable. */
export function validateSensitiveServed(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  // `<system>/<context>` for a context inside a system; a bare `<context>` for
  // a top-level one (the same shape `allContexts` folds together, kept split
  // here only so the `source` can name the owning system).
  const scoped: { prefix: string; ctx: EnrichedBoundedContextIR }[] = [];
  for (const sys of loom.systems) {
    for (const sub of sys.subdomains) {
      for (const ctx of sub.contexts) scoped.push({ prefix: `${sys.name}/`, ctx });
    }
  }
  for (const ctx of loom.contexts) scoped.push({ prefix: "", ctx });

  for (const { prefix, ctx } of scoped) {
    for (const agg of ctx.aggregates) {
      for (const f of agg.fields) {
        const tags = f.sensitivity;
        if (!tags || tags.length === 0) continue;
        // Never served on a read.
        if (f.access && NOT_DISCLOSED_ON_READ.has(f.access)) continue;
        // Redacted at the response boundary for every caller the mask does not
        // admit (authorization.md 5).
        if (f.maskUnless) continue;
        diags.push({
          severity: "error",
          code: "loom.sensitive-served-unmasked",
          message: diagMessage("loom.sensitive-served-unmasked", {
            field: f.name,
            aggregate: agg.name,
            tags: tags.join(", "),
          }),
          source: `${prefix}${ctx.name}/${agg.name}.${f.name}`,
          origin: f.origin,
        });
      }
    }
  }
}

/** Every field of `ctx` that can carry a `sensitive(…)` tag, with its owner. */
function taggedFields(ctx: EnrichedBoundedContextIR): { owner: string; field: FieldIR }[] {
  const owners: { name: string; fields: readonly FieldIR[] }[] = [
    ...ctx.aggregates,
    ...ctx.aggregates.flatMap((a) => a.parts),
    ...ctx.valueObjects,
    ...ctx.events,
    ...ctx.payloads.filter((p) => p.kind !== "event"),
  ];
  return owners.flatMap((o) =>
    o.fields
      .filter((f) => (f.sensitivity?.length ?? 0) > 0)
      .map((field) => ({ owner: o.name, field })),
  );
}

/** `loom.sensitive-tag-unknown` (ruling 579): every tag a field carries is a
 *  category its subdomain's `sensitivity { … }` catalogue declares.  A context
 *  outside any subdomain has no catalogue, so every tag there is unknown. */
export function validateSensitivityCatalogue(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  const scoped: {
    prefix: string;
    ctx: EnrichedBoundedContextIR;
    subdomain?: string;
    tags: ReadonlySet<string>;
  }[] = [];
  for (const sys of loom.systems)
    for (const sub of sys.subdomains)
      for (const ctx of sub.contexts)
        scoped.push({
          prefix: `${sys.name}/`,
          ctx,
          subdomain: sub.name,
          tags: new Set(sub.sensitivityTags ?? []),
        });
  for (const ctx of loom.contexts) scoped.push({ prefix: "", ctx, tags: new Set() });
  for (const { prefix, ctx, subdomain, tags } of scoped) {
    for (const { owner, field } of taggedFields(ctx)) {
      for (const tag of field.sensitivity ?? []) {
        if (tags.has(tag)) continue;
        diags.push({
          severity: "error",
          code: "loom.sensitive-tag-unknown",
          message: diagMessage("loom.sensitive-tag-unknown", {
            tag,
            field: `${owner}.${field.name}`,
            subdomain: subdomain ?? "",
          }),
          source: `${prefix}${ctx.name}/${owner}.${field.name}`,
          origin: field.origin,
        });
      }
    }
  }
}
