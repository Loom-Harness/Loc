import {
  createWireInvariants,
  operationWireInvariants,
  wordChoices,
} from "../../src/ir/plan/wire-invariants.js";

// The enriched-IR derivations of the facts a frontend reads off the Frontend
// Contract: the aggregate model, the page names and the workflow page-object
// inputs, each built from the enriched contexts instead.
//
// No frontend emits from these: every one reads the contract.  They stay as the
// oracle the equivalence tests hold the contract builders to
// (`test/generator/_frontend/aggregate-model-equivalence.test.ts`,
// `frontend-scope-equivalence.test.ts`) — two independent derivations of one
// fact that must agree on every tracked model.

import type {
  FrontendAggregate,
  FrontendField,
  FrontendRecord,
} from "../../src/generator/_frontend/aggregate-model.js";
import type { ClientFind } from "../../src/generator/_frontend/contract.js";
import { workflowLanding } from "../../src/generator/_frontend/workflow-landing.js";
import type { WorkflowPageObjectResolver } from "../../src/generator/_frontend/workflow-page-object.js";
import { createRequestFields } from "../../src/ir/plan/create-request.js";
import { unionReturn } from "../../src/ir/stdlib/unions.js";
import {
  type AggregateIR,
  aggregateUsesMoneyDeep,
  type BoundedContextIR,
  type EnumIR,
  type ExprIR,
  isPayloadDeclKind,
  type TypeIR,
  type ValueObjectIR,
} from "../../src/ir/types/loom-ir.js";
import { emitsRestCreate } from "../../src/ir/util/canonical-lifecycle.js";
import { partsChildrenFirst } from "../../src/ir/util/containment-parent.js";
import { isPermissionQueryOp, operationFormParams } from "../../src/ir/util/op-gates.js";
import type { PageNameCtx } from "../../src/ir/util/page-kind.js";
import {
  collectReachableTypes,
  enumPool,
  orderValueObjectsByDependency,
  valueObjectPool,
} from "../../src/ir/util/reachable-types.js";
import { requestNamesForContexts } from "../../src/ir/util/request-names.js";
import { workflowResultSegment } from "../../src/ir/util/workflow-command-route.js";
import { snake, upperFirst } from "../../src/util/naming.js";

const field = (f: {
  name: string;
  type: TypeIR;
  optional?: boolean;
  default?: ExprIR;
}): FrontendField => ({
  name: f.name,
  type: f.type,
  optional: !!f.optional,
  ...(f.default !== undefined ? { default: f.default } : {}),
});

/** True iff the aggregate (root or a part) declares a `provenanced` field. */
function aggregateHasProvenanced(agg: AggregateIR): boolean {
  return (
    agg.fields.some((f) => f.provenanced) ||
    agg.parts.some((p) => p.fields.some((f) => f.provenanced))
  );
}

/** The payload records `agg`'s union returns serve, and every type their
 *  fields reach. */
function unionSurface(
  agg: AggregateIR,
  ctx: BoundedContextIR,
): { records: FrontendRecord[]; types: TypeIR[] } {
  const records = new Map<string, FrontendRecord>();
  const types: TypeIR[] = [];
  const visit = (t: TypeIR): void => {
    types.push(t);
    if (t.kind === "array") {
      visit(t.element);
      return;
    }
    if (t.kind === "optional") {
      visit(t.inner);
      return;
    }
    if (t.kind !== "entity" || !isPayloadDeclKind(t.declKind)) return;
    const p = ctx.payloads.find((x) => x.name === t.name);
    if (!p) return;
    const fields = p.fields.map(field);
    types.push(...fields.map((f) => f.type));
    if (t.declKind !== "error") records.set(p.name, { name: p.name, fields });
  };
  for (const o of agg.operations) {
    if (o.visibility !== "public" || !o.returnType) continue;
    for (const v of unionReturn(o.returnType)?.variants ?? []) visit(v);
  }
  return { records: [...records.values()], types };
}

/** Every value object and enum `agg`'s own surface reaches, a value object after
 *  those its fields name. */
function collectUsedTypes(
  agg: AggregateIR,
  repo: { readonly finds: readonly { readonly params: readonly { type: TypeIR }[] }[] } | undefined,
  ctx: BoundedContextIR,
): { valueObjects: ValueObjectIR[]; enums: EnumIR[] } {
  const seeds = function* (): Generator<TypeIR> {
    for (const f of agg.fields) yield f.type;
    for (const d of agg.derived) yield d.type;
    for (const op of agg.operations) for (const p of op.params) yield p.type;
    for (const f of repo?.finds ?? []) for (const p of f.params) yield p.type;
    for (const part of agg.parts) {
      for (const f of part.fields) yield f.type;
      for (const d of part.derived) yield d.type;
    }
  };
  const pool = valueObjectPool(ctx);
  const { valueObjects, enums } = collectReachableTypes(seeds(), pool);
  return {
    valueObjects: orderValueObjectsByDependency(pool.filter((v) => valueObjects.has(v.name))),
    enums: enumPool(ctx).filter((e) => enums.has(e.name)),
  };
}

/** The model of `agg` built from its enriched node and declaring context. */
export function frontendAggregateOf(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  finds: readonly ClientFind[] = [],
): FrontendAggregate {
  const union = unionSurface(agg, ctx);
  const createFields = createRequestFields(ctx.payloads, agg).map(field);
  // A create parameter that sets no field is on the request too.
  const named = [...union.types, ...createFields.map((f) => f.type)];
  const used = collectUsedTypes(
    agg,
    { finds: [...finds, { params: named.map((type) => ({ type })) }] },
    ctx,
  );
  const pool = valueObjectPool(ctx);
  const unionMoney = union.types.some(
    (t) =>
      (t.kind === "primitive" && t.name === "money") ||
      [...collectReachableTypes([t], pool).valueObjects].some((n) =>
        pool
          .find((v) => v.name === n)
          ?.fields.some((f) => f.type.kind === "primitive" && f.type.name === "money"),
      ),
  );
  return {
    name: agg.name,
    scope: ctx,
    restCreate: emitsRestCreate(agg),
    createFields,
    createChoices: wordChoices(createWireInvariants(ctx.payloads, agg)),
    operations: agg.operations
      .filter((o) => o.visibility === "public")
      .map((o) => {
        const u = o.returnType ? unionReturn(o.returnType) : null;
        return {
          name: o.name,
          baseName: `${upperFirst(o.name)}${agg.name}`,
          segment: snake(o.name),
          gated: isPermissionQueryOp(o),
          ...(u ? { union: u.variants } : {}),
          paramCount: o.params.length,
          formParams: operationFormParams(o).map((p) => ({ name: p.name, type: p.type })),
          choices: wordChoices(operationWireInvariants(agg, o)),
        };
      }),
    collections: agg.contains
      .filter((c) => c.collection && agg.parts.some((p) => p.name === c.partName))
      .map((c) => c.name),
    parts: partsChildrenFirst(agg.parts).map((p) => p.name),
    enums: used.enums,
    // A `secret` member is sent, and in no answer.
    valueObjects: used.valueObjects.map((v) => ({
      ...v,
      fields: v.fields.map((f) => (f.access === "secret" ? { ...f, writeOnly: true as const } : f)),
    })),
    unionRecords: union.records,
    usesMoney: aggregateUsesMoneyDeep(agg, pool) || unionMoney,
    carriesProvenance: aggregateHasProvenanced(agg),
    errorRecord: (name) => {
      const p = ctx.payloads.find((x) => x.name === name && x.kind === "error");
      return p && { fields: p.fields.map(field) };
    },
  };
}

/** The page names over a frontend's bounded contexts. */
export function pageNamesOf(
  contexts: Iterable<{
    readonly aggregates: readonly { readonly name: string }[];
    readonly workflows: readonly { readonly name: string }[];
  }>,
): PageNameCtx {
  const list = [...contexts];
  return {
    aggregateNames: [...new Set(list.flatMap((c) => c.aggregates.map((a) => a.name)))],
    workflowNames: list.flatMap((c) => c.workflows.map((w) => w.name)),
  };
}

/** The workflow page-object resolver over a frontend's bounded contexts. */
export function workflowPageObjectsOf(
  contextsByName: ReadonlyMap<string, BoundedContextIR>,
): WorkflowPageObjectResolver {
  const names = requestNamesForContexts(contextsByName.values());
  return (name, context) => {
    let bc = contextsByName.get(context);
    let wf = bc?.workflows.find((w) => w.name === name);
    if (!wf) {
      for (const c of contextsByName.values()) {
        const found = c.workflows.find((w) => w.name === name);
        if (found) {
          bc = c;
          wf = found;
          break;
        }
      }
    }
    if (!bc || !wf) return undefined;
    const resultSegment = workflowResultSegment(wf);
    return {
      landing: workflowLanding(
        { name: wf.name, ...(resultSegment ? { resultSegment } : {}) },
        undefined,
      ),
      name: wf.name,
      params: wf.params,
      scope: bc,
      requestBase: names.workflow(wf.name),
    };
  };
}
