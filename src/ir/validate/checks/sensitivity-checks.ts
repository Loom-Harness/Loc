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
// aggregate, so the model is refused.  The rule holds at every depth
// (`sensitivePaths`): any field on the path to the tagged one may declare the
// protection.  A value object's own field takes no mask
// (`loom.mask-value-object-field`), so there the message points at its holder.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { declaredReadObservers } from "../../plan/read-observers.js";
import { sensitivePathName, sensitivePaths } from "../../plan/sensitive-paths.js";
import type {
  EnrichedBoundedContextIR,
  EnrichedLoomModel,
  FieldIR,
  TypeIR,
} from "../../types/loom-ir.js";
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
      for (const p of sensitivePaths(agg, ctx)) {
        // Never served on a read, or redacted at the response boundary for every
        // caller the mask does not admit (authorization.md 5): the tagged field
        // itself, or one that holds it.
        const protectedBy = (f: FieldIR): boolean =>
          (f.access !== undefined && NOT_DISCLOSED_ON_READ.has(f.access)) ||
          f.maskUnless !== undefined;
        if (p.readers.some(protectedBy)) continue;
        const tags = p.field.sensitivity!.join(", ");
        const path = sensitivePathName(p);
        diags.push({
          severity: "error",
          code: "loom.sensitive-served-unmasked",
          message:
            p.owner?.kind === "valueobject"
              ? diagMessage("loom.sensitive-served-unmasked#value-object", {
                  field: path,
                  aggregate: agg.name,
                  holder: p.owner.holder,
                  valueObject: p.owner.name,
                  tags,
                })
              : diagMessage("loom.sensitive-served-unmasked", {
                  field: path,
                  aggregate: agg.name,
                  tags,
                }),
          source: `${prefix}${ctx.name}/${agg.name}.${path}`,
          origin: p.field.origin,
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
    for (const { observer, aggregate } of declaredReadObservers(ctx)) {
      for (const tag of observer.tags ?? []) {
        if (tags.has(tag)) continue;
        const owner = aggregate?.name ?? ctx.name;
        diags.push({
          severity: "error",
          code: "loom.sensitive-tag-unknown",
          message: diagMessage("loom.sensitive-tag-unknown", {
            tag,
            field: `${owner}'s onDisclose`,
            subdomain: subdomain ?? "",
          }),
          source: `${prefix}${ctx.name}/${owner}`,
          origin: observer.origin,
        });
      }
    }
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

/** A command's result is stored in the request-dedupe table and replayed to a
 *  repeat of the request, so a result that carries a `sensitive(…)` field is
 *  refused: the command returns an id, and the caller reads the record. */
export function validateSensitiveCommandResults(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  for (const ctx of [...loom.contexts, ...loom.systems.flatMap(systemContexts)]) {
    const commands = [
      ...(ctx.commandHandlers ?? []).map((h) => ({ name: h.name, returns: h.returnType })),
      ...ctx.aggregates.flatMap((a) =>
        a.operations
          .filter((o) => o.visibility === "public")
          .map((o) => ({ name: `${a.name}.${o.name}`, returns: o.returnType })),
      ),
    ];
    for (const c of commands) {
      const field = c.returns && sensitiveMember(ctx, c.returns, new Set());
      if (!field) continue;
      diags.push({
        severity: "error",
        code: "loom.command-sensitive-result",
        message: diagMessage("loom.command-sensitive-result", { command: c.name, field }),
        source: `${ctx.name}/${c.name}`,
      });
    }
  }
}

function systemContexts(sys: EnrichedLoomModel["systems"][number]): EnrichedBoundedContextIR[] {
  return sys.subdomains.flatMap((sub) => sub.contexts);
}

/** `<Owner>.<field>` of the first `sensitive` field a value of type `t`
 *  carries, at any depth; `undefined` when it carries none. */
function sensitiveMember(
  ctx: EnrichedBoundedContextIR,
  t: TypeIR,
  seen: Set<string>,
): string | undefined {
  switch (t.kind) {
    case "array":
      return sensitiveMember(ctx, t.element, seen);
    case "optional":
      return sensitiveMember(ctx, t.inner, seen);
    case "genericInstance":
      return sensitiveMember(ctx, t.arg, seen);
    case "union":
      return firstDefined(t.variants, (v) => sensitiveMember(ctx, v, seen));
    case "entity":
    case "valueobject": {
      if (seen.has(t.name)) return undefined;
      seen.add(t.name);
      const owners = [
        ...ctx.aggregates,
        ...ctx.aggregates.flatMap((a) => a.parts),
        ...ctx.valueObjects,
        ...ctx.payloads,
      ];
      const owner = owners.find((o) => o.name === t.name);
      if (!owner) return undefined;
      // A `<Agg>Response` / `<Part>Response` record names its source's members,
      // and the tags sit on the source.
      const source = owners.find((o) => `${o.name}Response` === t.name);
      return firstDefined<FieldIR>(owner.fields, (f) => {
        const declared = source?.fields.find((x) => x.name === f.name) ?? f;
        if (declared.access && NOT_DISCLOSED_ON_READ.has(declared.access)) return undefined;
        if (declared.sensitivity?.length) return `${(source ?? owner).name}.${f.name}`;
        return sensitiveMember(ctx, f.type, seen);
      });
    }
    default:
      return undefined;
  }
}

function firstDefined<T>(xs: readonly T[], f: (x: T) => string | undefined): string | undefined {
  for (const x of xs) {
    const found = f(x);
    if (found) return found;
  }
  return undefined;
}
