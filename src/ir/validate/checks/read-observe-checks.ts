import { diagMessage } from "../../../diagnostics/messages.js";
import { instanceRecordName } from "../../../util/instance-record.js";
import { SERVED_SUBJECT_MEMBERS } from "../../../util/observe-ambient.js";
import {
  copiedDisclosures,
  type DisclosedField,
  dataSubject,
  deadLetterDisclosures,
  entryDisclosures,
  partAnswers,
  recordedPart,
  recordedState,
  writtenGatheredAnswers,
} from "../../plan/disclosures.js";
import { entrySurface } from "../../plan/entry-surface.js";
import { homesOf } from "../../plan/mask-scope.js";
import {
  declaredReadObservers,
  hasReadObservers,
  readObserverAppendTargets,
  readObserversAt,
  type ServedShape,
} from "../../plan/read-observers.js";
import type {
  BoundedContextIR,
  ExprIR,
  FieldIR,
  LoomModel,
  ReadObserverIR,
  SystemIR,
} from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import {
  aggregatesByName,
  forEachObserverExpr,
  validateAppendTarget,
  validateObserverBody,
} from "./observe-checks.js";

// ---------------------------------------------------------------------------
// `observe onRead | onDisclose [when <guard>] { … }`.
//
//   - the body rules of every observer (`observe-checks.ts`), and
//     `loom.observe-read-body`: it has no host row, so it reads no `this`,
//     field or `persisted`, and `served.subjectType` / `subjectId` only where
//     something was disclosed;
//   - `loom.sensitive-tag-unknown` for a tag of `onDisclose(…)` the catalogue
//     does not declare (`sensitivity-checks.ts`);
//   - `loom.disclosure-subject-field`: `sensitive(…) of f` names an `X id`
//     field of its row, observed or not;
//   - over what each entry can disclose (`src/ir/plan/disclosures.ts`), where
//     an observer would record it: `loom.disclosure-unnamed` when a tagged
//     field leaves with no row to name: in a grouped projection, as a copy, or
//     in a part answered without its aggregate, or in a workflow's instance
//     whose record leaves out its key;
//   - `loom.observe-persistence-unsupported`: `persistence: mikroorm` renders
//     none.  The frozen backends refuse one with `loom.target-frozen-unsupported`.
// ---------------------------------------------------------------------------

/** What a body may not read, by the expression that reads it. */
function foreignRead(e: ExprIR): string | undefined {
  if (e.kind === "this") return "`this`";
  if (e.kind === "id") return "`id`";
  if (e.kind !== "ref") return undefined;
  switch (e.refKind) {
    case "persisted":
      return "`persisted`";
    case "this-prop":
    case "this-derived":
    case "this-vo-prop":
      return `the field '${e.name}'`;
    // A bare field name resolves to nothing: there is no row to read it off.
    case "unknown":
      return `'${e.name}'`;
    default:
      return undefined;
  }
}

export function validateReadObservers(
  ctx: BoundedContextIR,
  loom: LoomModel,
  sys: SystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  const declared = declaredReadObservers(ctx);
  if (declared.length === 0) return;
  const aggregates = aggregatesByName(loom);
  const names = new Set(aggregates.keys());
  for (const { observer, aggregate } of declared) {
    const owner = aggregate?.name ?? ctx.name;
    const at = (o: ReadObserverIR) => ({
      severity: "error" as const,
      source: aggregate ? `${ctx.name}/${aggregate.name}` : ctx.name,
      origin: o.origin ?? aggregate?.origin ?? ctx.origin,
    });
    validateObserverBody({ name: owner }, observer, names, at, diags);
    const seen = new Set<string>();
    const report = (message: string): void => {
      if (seen.has(message)) return;
      seen.add(message);
      diags.push({ ...at(observer), code: "loom.observe-read-body", message });
    };
    const visit = (e: ExprIR): void => {
      const what = foreignRead(e);
      if (what) report(diagMessage("loom.observe-read-body", { owner, what }));
      if (
        e.kind === "member" &&
        e.receiver.kind === "ref" &&
        e.receiver.refKind === "served" &&
        SERVED_SUBJECT_MEMBERS.has(e.member) &&
        observer.events.includes("read")
      )
        report(diagMessage("loom.observe-read-body#subject", { owner, member: e.member }));
    };
    forEachObserverExpr(observer, visit);
    for (const t of readObserverAppendTargets(observer))
      validateAppendTarget({ name: owner }, t, aggregates, at(observer), diags);
  }
  for (const d of sys?.deployables ?? []) {
    if (d.persistence !== "mikroorm" || !d.contextNames.includes(ctx.name)) continue;
    const { observer, aggregate } = declared[0]!;
    diags.push({
      severity: "error",
      code: "loom.observe-persistence-unsupported",
      message: diagMessage("loom.observe-persistence-unsupported#read", {
        context: aggregate ? `${ctx.name}.${aggregate.name}` : ctx.name,
        deployable: d.name,
      }),
      source: ctx.name,
      origin: observer.origin ?? aggregate?.origin ?? ctx.origin,
    });
  }
}

/** Every `sensitive(…) of <field>` names a reference of its own row. */
export function validateSubjectFields(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const check = (
    owner: string,
    holder: { fields: readonly FieldIR[]; root?: { fields: readonly FieldIR[] } },
  ): void => {
    for (const f of holder.fields) {
      if (f.subjectField === undefined || dataSubject(f, holder)) continue;
      diags.push({
        severity: "error",
        code: "loom.disclosure-subject-field",
        message: diagMessage("loom.disclosure-subject-field", {
          field: `${owner}.${f.name}`,
          subject: f.subjectField,
        }),
        source: `${ctx.name}/${owner}.${f.name}`,
        origin: f.origin,
      });
    }
  };
  for (const a of ctx.aggregates) {
    check(a.name, a);
    for (const part of a.parts) check(part.name, { fields: part.fields, root: a });
  }
  for (const e of ctx.events) check(e.name, e);
  for (const v of ctx.valueObjects) check(v.name, v);
  for (const p of ctx.projections) check(p.name, { fields: p.stateFields });
  for (const w of ctx.workflows) check(w.name, { fields: w.stateFields ?? [] });
}

/** Whether an observer of `ctx` records `field` when a row of `shape` serves it. */
function records(
  ctx: BoundedContextIR | undefined,
  shape: ServedShape,
  field: { readonly tags: readonly string[] },
): boolean {
  return (
    !!ctx &&
    readObserversAt(ctx, shape, "disclose").some(
      (o) => !o.tags || o.tags.some((t) => field.tags.includes(t)),
    )
  );
}

/** What the entries of each deployable disclose to an observer that no record
 *  could name.  Reported once per field, however many entries serve it. */
export function validateDisclosures(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const seen = new Set<string>();
  const first = (message: string): boolean => {
    if (seen.has(message)) return false;
    seen.add(message);
    return true;
  };
  const reportUnnamed = (message: string, source: string): void => {
    if (first(message))
      diags.push({ severity: "error", code: "loom.disclosure-unnamed", message, source });
  };
  const all = sys.subdomains.flatMap((s) => s.contexts);
  for (const deployable of sys.deployables) {
    const contexts = all.filter((c) => deployable.contextNames.includes(c.name));
    if (!contexts.some(hasReadObservers)) continue;
    for (const entry of entrySurface({ deployable, contexts, sys }).entries) {
      for (const served of entryDisclosures(entry, contexts)) {
        const ctx = contexts.find((c) => c.name === served.context);
        for (const f of served.fields) {
          if (!records(ctx, served.shape, f)) continue;
          const field = `${f.owner}.${f.field}`;
          const source = `${served.context}/${served.shape.name}`;
          if (f.manyRows && served.summary) reportSummary(f, field, served.summary, source);
        }
      }
      for (const { context, event, field } of deadLetterDisclosures(entry, contexts)) {
        // No aggregate's own observer sees an event, so the context's answer.
        if (
          !records(context, { kind: "aggregate", name: event }, { tags: field.sensitivity ?? [] })
        )
          continue;
        const source = `${context.name}/${event}.${field.name}`;
        if (first(`dead letter ${source}`))
          diags.push({
            severity: "error",
            code: "loom.disclosure-dead-letter-unsupported",
            message: diagMessage("loom.disclosure-dead-letter-unsupported", {
              context: context.name,
              field: `${event}.${field.name}`,
            }),
            source,
          });
      }
    }
    for (const ctx of contexts) {
      for (const { handler, part, root, acrossTenants } of partAnswers(ctx)) {
        const row = recordedPart(part, root, ctx);
        if (row && !row.unnamed && acrossTenants)
          reportUnnamed(
            diagMessage("loom.disclosure-unnamed#part-tenant", {
              handler,
              part: part.name,
              root: root.name,
            }),
            `${ctx.name}/${handler}`,
          );
        const lacks = row?.unnamed;
        if (!lacks) continue;
        reportUnnamed(
          diagMessage("loom.disclosure-unnamed#part", {
            handler,
            part: part.name,
            root: root.name,
            lacks:
              lacks === "row"
                ? `the ${root.name} it is inside`
                : `whose data '${lacks.owner}.${lacks.field}' is`,
            fix: lacks === "row" ? "" : `, or put the reference its \`of\` names on ${part.name}`,
          }),
          `${ctx.name}/${handler}`,
        );
      }
      for (const w of writtenGatheredAnswers(ctx, contexts)) {
        reportUnnamed(
          diagMessage("loom.disclosure-unnamed#written", {
            handler: w.handler,
            projection: w.projection,
          }),
          `${ctx.name}/${w.handler}`,
        );
      }
      for (const wf of ctx.workflows) {
        const record = ctx.payloads.find(
          (p) => p.kind === "response" && p.name === instanceRecordName(wf.name),
        );
        const key = wf.correlationField;
        if (!record || !key || record.fields.some((f) => f.name === key)) continue;
        if (!recordedState({ kind: "workflow", name: wf.name }, ctx)) continue;
        reportUnnamed(
          diagMessage("loom.disclosure-unnamed#instance", {
            record: record.name,
            workflow: wf.name,
            key,
          }),
          `${ctx.name}/${record.name}`,
        );
      }
      for (const c of copiedDisclosures(ctx, all)) {
        const recorded = homesOf(c.owner, ctx, all).some((home) => {
          const root = home.aggregates.find((a) => a.parts.some((p) => p.name === c.owner));
          return records(home, { kind: "aggregate", name: root?.name ?? c.owner }, c);
        });
        if (!recorded) continue;
        reportUnnamed(
          diagMessage("loom.disclosure-unnamed#copy", {
            unit: c.unit,
            field: `${c.owner}.${c.field}`,
          }),
          `${ctx.name}/${c.unit}`,
        );
      }
    }
  }

  function reportSummary(f: DisclosedField, field: string, projection: string, source: string) {
    reportUnnamed(
      diagMessage("loom.disclosure-unnamed", {
        projection,
        field,
        members: f.members.join("', '"),
      }),
      source,
    );
  }
}
