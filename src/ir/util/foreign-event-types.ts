// ---------------------------------------------------------------------------
// Foreign consumed events — the event DECLARATIONS a deployable consumes over
// a wired broker channel without hosting their context, and the value objects
// + enums those events drag along with them.
//
// A consumer deployable joins every broker-carried foreign event to its event
// vocabulary (the record class, the DomainEvent union, the channel decoder).
// Those events' fields name types too: `event OrderPlaced { price: Price,
// level: Level }` declared in `Orders` and consumed by a `Shipping`-only
// deployable references `Price` and `Level`, neither of which the consumer
// hosts.  The four typed backends (node, python, dotnet, java) each merged the
// EVENT and its id brands (`foreign-ids.ts`) but not these — so the consumer's
// value-objects module came out empty while its events module imported from
// it, and none of the four compiled (eval-closure item 11).
//
// One derivation, shared, for the same reason `foreign-ids.ts` exists: the
// four hand-written copies each drew from the same sources, and a missing
// source is a bug that has to be fixed four times.
//
// The HOSTED contexts are the second source (claims D15).  A cross-context
// type reference is legal (`aggregate Clm { kind: Kind }` in context B against
// `enum Kind` in sibling context A) and resolves at lowering, so a deployable
// hosting B alone references `Kind` from its aggregate, DTOs and repository —
// and, seeded from foreign events only, declared it nowhere.  All four typed
// backends emitted a reference to an undeclared type (node TS2306, python
// mypy name-defined, javac / csc "cannot find symbol").  The same closure,
// seeded from the hosted surface too, declares it through the same emission.
// ---------------------------------------------------------------------------

import type {
  BoundedContextIR,
  EnumIR,
  EventIR,
  ForeignTypesIR,
  SystemIR,
  TypeIR,
  ValueObjectIR,
} from "../types/loom-ir.js";
import { loweredProjection } from "../types/lowered.js";
import type { HeardEvent } from "./event-key.js";
import { collectReachableTypes, orderValueObjectsByDependency } from "./reachable-types.js";

/** The declarations of the foreign events in `heard`, one per name.  Each is
 *  found in the context it names.  A bare string is what a frozen target passes:
 *  it takes the first declaration of the name, and
 *  `event:namesake@deployable` refuses the model where there are two.
 *  Names in `known` (the deployable's own events) and names with no
 *  declaration anywhere are dropped. */
export function resolveForeignEvents(
  heard: Iterable<string | HeardEvent>,
  known: ReadonlySet<string>,
  sys: SystemIR,
): EventIR[] {
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  const out = new Map<string, EventIR>();
  for (const h of heard) {
    const { event: name, eventContext } = typeof h === "string" ? { event: h } : h;
    if (known.has(name) || out.has(name)) continue;
    const found = contexts
      .filter((c) => eventContext === undefined || c.name === eventContext)
      .flatMap((c) => c.events)
      .find((e) => e.name === name);
    if (found) out.set(name, found);
  }
  return [...out.values()];
}

export interface ForeignValueTypes {
  /** Value objects the seeds reach (directly, or through another
   *  value object's fields) that the hosted contexts do not declare — in
   *  dependency order, so a VO follows every VO its fields name. */
  valueObjects: ValueObjectIR[];
  /** Enums reached the same way that the hosted contexts do not declare. */
  enums: EnumIR[];
}

/** The empty closure — a deployable with no system context (legacy
 *  single-project mode), or one whose seeds reach no foreign type. */
export const NO_FOREIGN_VALUE_TYPES: ForeignValueTypes = Object.freeze({
  valueObjects: [],
  enums: [],
});

/** Every `TypeIR` position the deployable's emitted code can name a value
 *  object or enum through: the foreign consumed events' fields, plus the
 *  HOSTED contexts' own declaration surface — aggregate / part fields, derived
 *  and function types, operation params and returns, hosted value-object and
 *  event fields, payload fields, repository finds, workflows, projections,
 *  command / query handlers and domain-service operations.  The hosted half is
 *  what reaches a sibling-context type the deployable does not host (D15). */
export function foreignValueTypeSeeds(
  events: readonly EventIR[],
  contexts: readonly BoundedContextIR[],
): TypeIR[] {
  const out: TypeIR[] = events.flatMap((e) => e.fields.map((f) => f.type));
  const params = (ps: readonly { type: TypeIR }[]): void => {
    for (const p of ps) out.push(p.type);
  };
  const ret = (t: TypeIR | undefined): void => {
    if (t) out.push(t);
  };
  for (const c of contexts) {
    for (const owner of [...c.aggregates, ...c.aggregates.flatMap((a) => a.parts)]) {
      params(owner.fields);
      params(owner.derived);
      for (const fn of owner.functions) {
        params(fn.params);
        ret(fn.returnType);
      }
    }
    for (const a of c.aggregates) {
      const ofParts = a.parts.flatMap((p) => p.operations);
      for (const op of [...a.operations, ...ofParts, ...(a.creates ?? []), ...(a.destroys ?? [])]) {
        params(op.params);
        ret(op.returnType);
      }
    }
    for (const v of c.valueObjects) {
      params(v.fields);
      params(v.derived);
    }
    for (const e of c.events) params(e.fields);
    for (const p of c.payloads) {
      params(p.fields);
      for (const t of p.variants ?? []) out.push(t);
    }
    for (const r of c.repositories) {
      for (const f of r.finds) {
        params(f.params);
        ret(f.returnType);
      }
    }
    for (const w of c.workflows) {
      params(w.params);
      params(w.stateFields ?? []);
      for (const cr of w.creates) params(cr.params);
      ret(w.returnType);
    }
    for (const p of c.projections) {
      params(loweredProjection(p).params);
      params(p.stateFields);
    }
    for (const h of [...(c.commandHandlers ?? []), ...(c.queryHandlers ?? [])]) {
      params(h.params);
      ret(h.returnType);
    }
    for (const s of c.domainServices) {
      for (const op of s.operations) {
        params(op.params);
        ret(op.returnType);
      }
    }
  }
  return out;
}

/** The transitive value-object + enum closure of `seeds` (see
 *  `foreignValueTypeSeeds`), minus the names the deployable already hosts
 *  (`hosted` shadows — its own declaration is the one it emits).  Resolved
 *  in what the hosted contexts reach, then in the contexts of the events taken
 *  off a broker, then in every context of `sys`, first declaration by name. */
export function foreignValueTypes(
  seeds: readonly TypeIR[],
  sys: SystemIR,
  hosted: {
    readonly valueObjects: readonly ValueObjectIR[];
    readonly enums: readonly EnumIR[];
    /** What the hosted contexts' references reach, which a namesake declared
     *  in a further context never answers for. */
    readonly foreignTypes?: readonly ForeignTypesIR[];
    /** The contexts whose events the deployable takes off a broker: a type such
     *  an event names is written in the event's own context. */
    readonly eventContexts?: readonly string[];
  },
): ForeignValueTypes {
  if (seeds.length === 0) return { valueObjects: [], enums: [] };
  const voByName = new Map<string, ValueObjectIR>();
  const enumByName = new Map<string, EnumIR>();
  for (const f of hosted.foreignTypes ?? []) {
    for (const v of f.valueObjects) if (!voByName.has(v.name)) voByName.set(v.name, v);
    for (const e of f.enums) if (!enumByName.has(e.name)) enumByName.set(e.name, e);
  }
  const all = sys.subdomains.flatMap((s) => s.contexts);
  const near = all.filter((c) => hosted.eventContexts?.includes(c.name));
  for (const c of [...near, ...all]) {
    for (const v of c.valueObjects) if (!voByName.has(v.name)) voByName.set(v.name, v);
    for (const e of c.enums) if (!enumByName.has(e.name)) enumByName.set(e.name, e);
  }
  const reach = collectReachableTypes(seeds, [...voByName.values()]);
  const hostedVos = new Set(hosted.valueObjects.map((v) => v.name));
  const hostedEnums = new Set(hosted.enums.map((e) => e.name));
  const valueObjects = [...reach.valueObjects]
    .filter((n) => !hostedVos.has(n))
    .flatMap((n) => {
      const vo = voByName.get(n);
      return vo ? [vo] : [];
    });
  const enums = [...reach.enums]
    .filter((n) => !hostedEnums.has(n))
    .flatMap((n) => {
      const en = enumByName.get(n);
      return en ? [en] : [];
    });
  return { valueObjects: orderValueObjectsByDependency(valueObjects), enums };
}

/** The field types of the foreign value objects — extra id-brand SOURCES
 *  for `foreignIdBrandNames`: a carried `Price { order: Order id }` names an
 *  id brand the consumer must declare just like a top-level event field. */
export function valueObjectFieldTypes(vos: readonly ValueObjectIR[]): TypeIR[] {
  return vos.flatMap((v) => v.fields.map((f) => f.type));
}

/** `ctx` with the foreign closure folded into its own `valueObjects` /
 *  `enums` (so the context's value-objects module DECLARES them), and dropped
 *  from its foreign types (so `valueObjectPool` / `enumPool` do not list them
 *  twice).  Returns `ctx` itself when the closure is empty — a model with no
 *  foreign value types stays byte-identical. */
export function withForeignValueTypes<
  C extends {
    readonly valueObjects: ValueObjectIR[];
    readonly enums: EnumIR[];
    readonly foreignTypes?: ForeignTypesIR[];
  },
>(ctx: C, extra: ForeignValueTypes): C {
  if (extra.valueObjects.length === 0 && extra.enums.length === 0) return ctx;
  const voNames = new Set(extra.valueObjects.map((v) => v.name));
  const enumNames = new Set(extra.enums.map((e) => e.name));
  // The foreign declarations come off the system the orchestrator hands every
  // generator — the ENRICHED system at runtime, typed as the plain
  // `SystemIR` at the generator boundary — so they carry whatever enriched
  // shape `C`'s own list does.
  const valueObjects = [...ctx.valueObjects, ...extra.valueObjects] as C["valueObjects"];
  return {
    ...ctx,
    valueObjects,
    enums: [...ctx.enums, ...extra.enums],
    ...(ctx.foreignTypes
      ? {
          foreignTypes: ctx.foreignTypes.map((f) => ({
            ...f,
            valueObjects: f.valueObjects.filter((v) => !voNames.has(v.name)),
            enums: f.enums.filter((e) => !enumNames.has(e.name)),
          })),
        }
      : {}),
  };
}
