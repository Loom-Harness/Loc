import { wordChoices } from "../../ir/plan/wire-invariants.js";

// What the per-aggregate api module and Playwright page objects know about an
// aggregate.
//
// Both emitters render the same client surface — the request and response
// schemas, the query and mutation hooks, the list / new / detail page objects —
// and every fact they need about the aggregate behind it is here, in one
// narrow shape, built from the Frontend Contract by
// `frontendAggregateOfContract`.  Every frontend emits from it.
// `test/generator/_frontend/aggregate-model-equivalence.test.ts` holds it equal
// to an independent derivation from the enriched IR on every tracked model.

import type { ContractInvariant, FrontendContract } from "../../ir/contract/frontend-contract.js";
import { unionReturn } from "../../ir/stdlib/unions.js";
import { type ExprIR, isPayloadDeclKind, type TypeIR } from "../../ir/types/loom-ir.js";
import {
  collectReachableTypes,
  enumPool,
  orderValueObjectsByDependency,
  type ScopeEnum,
  type ScopeValueObject,
  type TypeScope,
  valueObjectPool,
} from "../../ir/util/reachable-types.js";
import {
  type ContractHome,
  contractHomes,
  type OperationNaming,
  operationClientBase,
} from "../_walker/walker-model.js";
import type { ClientFind } from "./contract.js";

/** A request or record field, as a client schema and form render it. */
export interface FrontendField {
  readonly name: string;
  readonly type: TypeIR;
  readonly optional: boolean;
  readonly default?: ExprIR;
}

/** A declared record a union return serves, by name. */
export interface FrontendRecord {
  readonly name: string;
  readonly fields: readonly FrontendField[];
}

/** A value object whose `<Vo>Schema` the api module declares: its fields and
 *  the rules a client validates it against. */
export interface SchemaValueObject extends ScopeValueObject {
  readonly invariants: readonly ContractInvariant[];
}

/** One public operation of the aggregate. */
export interface FrontendOperation {
  /** What its hook and request type are named after (`operationClientBase`). */
  readonly baseName: string;
  readonly name: string;
  /** The route segment the operation is posted to (`/<tag>/{id}/<segment>`). */
  readonly segment: string;
  /** The operation has a `when` gate, probed at `GET /{id}/can_<segment>`. */
  readonly gated: boolean;
  /** The variants of a union return, served tagged at 200. */
  readonly union?: readonly TypeIR[];
  /** How many parameters the operation takes. */
  readonly paramCount: number;
  /** The parameters its generated form renders: a masked merge-patch key is
   *  left out. */
  readonly formParams: readonly { readonly name: string; readonly type: TypeIR }[];
  /** The params its form offers as a choice of words (`wordChoices`). */
  readonly choices?: ReadonlyMap<string, readonly string[]>;
}

export interface FrontendAggregate {
  readonly name: string;
  /** The type scope of the context that declares it. */
  readonly scope: TypeScope<ScopeEnum, SchemaValueObject>;
  /** The aggregate serves a REST create. */
  readonly restCreate: boolean;
  /** What the request schema the New page's form sends in place of the create's own
   *  is named after: the author's command at the create's route, off the routes module. */
  readonly authoredCreate?: string;
  /** The fields of its create request. */
  readonly createFields: readonly FrontendField[];
  /** The create fields its form offers as a choice of words (`wordChoices`). */
  readonly createChoices?: ReadonlyMap<string, readonly string[]>;
  /** Its public operations, in declaration order. */
  readonly operations: readonly FrontendOperation[];
  /** The contained collections a detail page renders as tables. */
  readonly collections: readonly string[];
  /** Its parts, each after every part it references. */
  readonly parts: readonly string[];
  /** The enums and value objects the module declares schemas for: those its
   *  wire surface reaches, value objects in dependency order. */
  readonly enums: readonly ScopeEnum[];
  readonly valueObjects: readonly SchemaValueObject[];
  /** The payload records its union returns serve; the module declares a
   *  `<Name>Response` schema for each. */
  readonly unionRecords: readonly FrontendRecord[];
  /** A response the module emits carries money. */
  readonly usesMoney: boolean;
  /** A response the module emits carries a `provenanced` field. */
  readonly carriesProvenance: boolean;
  /** The fields of the `error` record `name` its context declares. */
  errorRecord(name: string): { readonly fields: readonly FrontendField[] } | undefined;
}

export const field = (f: {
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

/** The model of aggregate `name` built from the Frontend Contract, or
 *  undefined when the contract carries no such aggregate. */
export function frontendAggregateOfContract(
  contract: FrontendContract,
  name: string,
  finds: readonly ClientFind[] = [],
  naming: OperationNaming = "qualified",
): FrontendAggregate | undefined {
  const w = contract.wire;
  const a = w.aggregates.find((x) => x.name === name);
  if (!a) return undefined;
  const home = contractHomes(contract, [a.context]).get(a.context) as ContractHome;
  const responseOf = (entity: string) => w.responses.find((r) => r.entity === entity);
  const ops = w.operations.filter((o) => o.aggregate === name);
  const create = ops.find((o) => o.kind === "create");
  const createRecord = create?.request
    ? w.records.find((r) => r.name === create.request)
    : undefined;
  const gated = new Set(ops.filter((o) => o.kind === "gateProbe").map((o) => o.opName));
  const operations: FrontendOperation[] = ops
    .filter((o) => o.kind === "operation" && o.opName !== undefined)
    .map((o) => {
      const body = o.params.filter((p) => p.location === "body");
      const optional = new Set(o.optionalParams ?? []);
      const u = o.responseType ? unionReturn(o.responseType) : null;
      return {
        name: o.opName as string,
        baseName: operationClientBase(o, name, naming),
        segment: o.path.slice(o.path.lastIndexOf("/") + 1),
        gated: gated.has(o.opName),
        ...(u ? { union: u.variants } : {}),
        paramCount: body.length,
        formParams: body
          .filter((p) => !optional.has(p.name))
          .map((p) => ({ name: p.name, type: p.type })),
        choices: wordChoices(o.invariants ?? []),
      };
    });
  const partNames = new Set(a.parts ?? []);
  // A part's response names the parts it contains as `<Part>Response`.
  const partRefs = (entity: string): string[] => {
    const out: string[] = [];
    const visit = (t: TypeIR): void => {
      if (t.kind === "array") visit(t.element);
      else if (t.kind === "optional") visit(t.inner);
      else if (t.kind === "entity" && t.name.endsWith("Response")) {
        const p = t.name.slice(0, -"Response".length);
        if (partNames.has(p)) out.push(p);
      }
    };
    for (const f of responseOf(entity)?.fields ?? []) visit(f.type);
    return out;
  };
  const collections = (responseOf(name)?.fields ?? [])
    .filter(
      (f) =>
        f.type.kind === "array" &&
        f.type.element.kind === "entity" &&
        f.type.element.name.endsWith("Response") &&
        partNames.has(f.type.element.name.slice(0, -"Response".length)),
    )
    .map((f) => f.name);
  const parts: string[] = [];
  const placed = new Set<string>();
  const place = (p: string, onStack: Set<string>): void => {
    if (placed.has(p) || onStack.has(p)) return;
    onStack.add(p);
    for (const r of partRefs(p)) place(r, onStack);
    onStack.delete(p);
    placed.add(p);
    parts.push(p);
  };
  for (const p of a.parts ?? []) place(p, new Set());
  const entities = [name, ...(a.parts ?? [])];
  // What the union returns serve: the payload records to declare, and every
  // type their fields (and an error arm's inlined fields) reach.  A record's
  // fields name no other record, so one level is the whole closure.
  const unionRecords: FrontendRecord[] = [];
  const unionTypes: TypeIR[] = [];
  const recordNamed = (record: string) => {
    const named = w.records.filter((x) => x.name === record);
    return named.find((x) => x.context === a.context) ?? named[0];
  };
  const visitArm = (t: TypeIR): void => {
    unionTypes.push(t);
    if (t.kind === "array") {
      visitArm(t.element);
      return;
    }
    if (t.kind === "optional") {
      visitArm(t.inner);
      return;
    }
    if (t.kind !== "entity" || !isPayloadDeclKind(t.declKind)) return;
    const r = recordNamed(t.name);
    if (!r) return;
    const fields = r.fields.map(field);
    unionTypes.push(...fields.map((f) => f.type));
    // An error arm is inlined into the union, so it needs no declaration.
    if (t.declKind !== "error" && !unionRecords.some((x) => x.name === r.name)) {
      unionRecords.push({ name: r.name, fields });
    }
  };
  for (const v of operations.flatMap((o) => o.union ?? [])) visitArm(v);
  const responseTypes = entities.flatMap((e) => (responseOf(e)?.fields ?? []).map((f) => f.type));
  const seeds = [
    ...responseTypes,
    ...ops.flatMap((o) => o.params.map((p) => p.type)),
    ...(createRecord?.fields ?? []).map((f) => f.type),
    ...finds.flatMap((f) => f.params.map((p) => p.type)),
    ...unionTypes,
  ];
  const pool = valueObjectPool(home);
  const reached = collectReachableTypes(seeds, pool);
  const reachesMoney = (t: TypeIR, seen: Set<string>): boolean => {
    if (t.kind === "primitive") return t.name === "money";
    if (t.kind === "array") return reachesMoney(t.element, seen);
    if (t.kind === "optional") return reachesMoney(t.inner, seen);
    if (t.kind !== "valueobject" || seen.has(t.name)) return false;
    seen.add(t.name);
    const vo = pool.find((v) => v.name === t.name);
    return (vo?.fields ?? []).some((f) => reachesMoney(f.type, seen));
  };
  return {
    name,
    scope: home,
    restCreate: create !== undefined,
    createFields: (createRecord?.fields ?? []).map(field),
    createChoices: wordChoices(create?.invariants ?? []),
    operations,
    collections,
    parts,
    enums: enumPool(home).filter((e) => reached.enums.has(e.name)),
    valueObjects: orderValueObjectsByDependency(
      pool.filter((v) => reached.valueObjects.has(v.name)),
    ),
    unionRecords,
    usesMoney: [...responseTypes, ...unionTypes].some((t) => reachesMoney(t, new Set())),
    carriesProvenance: entities.some((e) =>
      (responseOf(e)?.fields ?? []).some((f) => f.provenanced),
    ),
    errorRecord: (record) => {
      // A root-level `error` is one record, carried under the first context
      // that lowers it, whichever context's operation returns it.
      const named = w.records.filter((x) => x.name === record && x.kind === "error");
      const r =
        named.find((x) => x.context === a.context) ??
        (record === a.name || parts.includes(record) ? undefined : named[0]);
      return r && { fields: r.fields.map(field) };
    },
  };
}

/** {@link frontendAggregateOfContract} for an aggregate the frontend emits an
 *  api module for, which the contract always carries. */
export function contractAggregate(
  contract: FrontendContract,
  name: string,
  finds: readonly ClientFind[],
  naming: OperationNaming = "qualified",
): FrontendAggregate {
  const m = frontendAggregateOfContract(contract, name, finds, naming);
  if (!m) throw new Error(`internal: the Frontend Contract carries no aggregate '${name}'`);
  return m;
}

/** Resolves an aggregate a scaffold page names to its model: by name, in
 *  the context the page names when the frontend has it. */
export type FrontendAggregateResolver = (
  aggregate: string,
  context: string,
) => FrontendAggregate | undefined;

/** The resolver over the Frontend Contract. */
export function frontendAggregatesOfContract(
  contract: FrontendContract,
  naming: OperationNaming = "qualified",
): FrontendAggregateResolver {
  return (aggregate) => frontendAggregateOfContract(contract, aggregate, [], naming);
}
