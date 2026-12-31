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
// aggregate, so the model is refused.  The rule holds on every row a context
// serves (`servedRows`) and at every depth (`sensitivePaths`): any field on the
// path to the tagged one may declare the protection.  A value object's own field takes no mask
// (`loom.mask-value-object-field`), so there the message points at its holder.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { contextsOf, everyContext } from "../../plan/mask-stores.js";
import { declaredReadObservers } from "../../plan/read-observers.js";
import {
  type UntaggedCopy,
  untaggedCopies,
  untaggedMigrationCopies,
} from "../../plan/sensitive-copies.js";
import {
  type SensitivePath,
  sensitivePathName,
  sensitivePaths,
} from "../../plan/sensitive-paths.js";
import { sensitiveValues } from "../../plan/sensitive-values.js";
import { type ServedRow, servedRows } from "../../plan/served-rows.js";
import type {
  BoundedContextIR,
  EnrichedBoundedContextIR,
  EnrichedLoomModel,
  FieldIR,
  LoomModel,
  SystemIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { fieldMask } from "../../util/mask-of.js";
import { isNeverRead } from "../../util/wire-access.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** One error per sensitive field a read would serve in cleartext.  Ordered by
 *  system, context, owner then declaration order, so the output is
 *  stable. */
export function validateSensitiveServed(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const scoped = [
    ...loom.systems.flatMap((sys) => {
      const contexts = systemContexts(sys);
      return contexts.map((ctx) => ({ prefix: `${sys.name}/`, ctx, contexts }));
    }),
    ...loom.contexts.map((ctx) => ({ prefix: "", ctx, contexts: [ctx] })),
  ];
  for (const { prefix, ctx, contexts } of scoped) {
    for (const row of servedRows(ctx, contexts)) {
      const at = `${prefix}${ctx.name}/${row.name}`;
      for (const p of sensitivePaths(row, ctx)) {
        // Never served on a read, or redacted at the response boundary for every
        // caller the mask does not admit (authorization.md 5): the tagged field
        // itself, or one that holds it.
        if (p.readers.some((f) => isNeverRead(f) || fieldMask(f) !== undefined)) continue;
        diags.push(servedInClear(row, p, at));
      }
    }
  }
}

/** Refuse each served value computed from a tagged field that is protected by
 *  not being served (`src/ir/plan/sensitive-values.ts`). */
export function validateSensitiveValues(
  ctx: EnrichedBoundedContextIR,
  sys: SystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  for (const { unit, via, exit } of sensitiveValues(ctx, contextsOf(sys, ctx)).found) {
    const source = `${ctx.name}/${unit}`;
    const refuse = (message: string): void => {
      diags.push({
        severity: "error",
        code: "loom.sensitive-served-unmasked",
        message,
        source,
      });
    };
    switch (exit) {
      case "derived":
        refuse(diagMessage("loom.sensitive-served-unmasked#derived", { unit, via }));
        break;
      case "result":
        refuse(diagMessage("loom.sensitive-served-unmasked#answered", { unit, via }));
        break;
      case "echoed":
        refuse(diagMessage("loom.sensitive-served-unmasked#echoed", { unit, via }));
        break;
    }
  }
}

/** Refuse each tagged value stored in a field without its tag
 *  (`src/ir/plan/sensitive-copies.ts`). */
export function validateSensitiveCopies(
  contexts: readonly EnrichedBoundedContextIR[],
  diags: LoomDiagnostic[],
): void {
  const served = servedFields(contexts);
  for (const c of untaggedCopies(contexts).found)
    refuseCopy(c, `${c.ctx}/${c.unit}`, served, diags);
}

/** The same for what a `migration` block writes. */
export function validateSensitiveMigrationCopies(loom: LoomModel, diags: LoomDiagnostic[]): void {
  const served = servedFields(everyContext(loom));
  for (const c of untaggedMigrationCopies(loom).found) refuseCopy(c, c.unit, served, diags);
}

/** The fields a read serves in clear, each with whether it is a projection's column, which
 *  takes no `mask unless` of its own. */
function servedFields(contexts: readonly BoundedContextIR[]): ReadonlyMap<FieldIR, boolean> {
  return new Map(
    contexts.flatMap((ctx) =>
      servedRows(ctx, contexts).flatMap((row) =>
        [...row.fields, ...(row.parts ?? []).flatMap((p) => p.fields)]
          .filter((f) => !isNeverRead(f) && !fieldMask(f))
          .map((f) => [f, row.kind === "queryProjection"] as const),
      ),
    ),
  );
}

function refuseCopy(
  { unit, via, target, tags, field, counts }: UntaggedCopy,
  source: string,
  served: ReadonlyMap<FieldIR, boolean>,
  diags: LoomDiagnostic[],
): void {
  const column = served.get(field);
  const tag = `sensitive(${tags.join(", ")})`;
  const untagged = (message: string): void => {
    diags.push({
      severity: "error",
      code: "loom.sensitive-copy-untagged",
      message,
      source,
      origin: field.origin,
    });
  };
  if (counts) untagged(diagMessage("loom.sensitive-copy-untagged#counted", { unit, via, target }));
  else if (column === undefined)
    untagged(diagMessage("loom.sensitive-copy-untagged", { unit, via, target, tag }));
  else if (column)
    untagged(diagMessage("loom.sensitive-copy-untagged#column", { unit, via, target, tag }));
  else untagged(diagMessage("loom.sensitive-copy-untagged#served", { unit, via, target, tag }));
}

/** The refusal of the tagged value at `p`, which `row` serves in clear.  What to
 *  do about it differs by row: a workflow's reads and a push apply no mask, and
 *  a record is answered as declared. */
function servedInClear(row: ServedRow, p: SensitivePath, source: string): LoomDiagnostic {
  const field = sensitivePathName(p);
  const tags = p.field.sensitivity!.join(", ");
  const vo = p.owner?.kind === "valueobject" ? p.owner : undefined;
  const holder = vo?.holder ?? p.field.name;
  const at = {
    severity: "error" as const,
    source: `${source}.${field}`,
    origin: p.field.origin,
  };
  switch (row.kind) {
    case "event":
      return {
        ...at,
        code: "loom.sensitive-served-unmasked",
        message: diagMessage("loom.sensitive-served-unmasked#event", {
          row: row.name,
          field,
          tags,
          holder,
        }),
      };
    case "workflow":
      return {
        ...at,
        code: "loom.sensitive-served-unmasked",
        message: diagMessage("loom.sensitive-served-unmasked#workflow-state", {
          row: row.name,
          field,
          tags,
          holder,
        }),
      };
    case "record":
      return {
        ...at,
        code: "loom.sensitive-served-unmasked",
        message: diagMessage("loom.sensitive-served-unmasked#record", {
          row: row.name,
          field,
          tags,
        }),
      };
    case "queryProjection":
      return {
        ...at,
        code: "loom.sensitive-served-unmasked",
        message: diagMessage("loom.sensitive-served-unmasked#query-projection", {
          row: row.name,
          field,
          tags,
        }),
      };
    case "aggregate":
    case "projection":
      return {
        ...at,
        code: "loom.sensitive-served-unmasked",
        message: vo
          ? diagMessage("loom.sensitive-served-unmasked#value-object", {
              row: row.name,
              field,
              tags,
              holder,
              valueObject: vo.name,
            })
          : diagMessage("loom.sensitive-served-unmasked", { row: row.name, field, tags }),
      };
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
    ...ctx.projections.map((p) => ({ name: p.name, fields: p.stateFields })),
    ...ctx.workflows.map((w) => ({ name: w.name, fields: w.stateFields })),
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
        if (isNeverRead(declared)) return undefined;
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
