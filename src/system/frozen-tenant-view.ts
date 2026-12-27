// The tenant as a frozen backend emits it.
//
// A frozen backend takes no new rendering: it stores a row's tenant as the text
// of the tenancy claim, in a field called `tenantId`.  So the model it emits from
// says that: the field `tenantOwned` declares is `tenantId: string`, and the claim
// the tenancy reads and the operating tenant are `string` too.  Every place that
// names or types one of them is rewritten, here and nowhere else.
//
// The rewrite is a walk over the lowered model, not a list of slots, so a new slot
// holding an expression is reached without a change here.  It returns the object it
// was given where nothing below it changes, and the same result for the same
// object, so a view and the schema derived beside it hold the same contexts.

import { synthesizeInspect } from "../ir/enrich/enrichments.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  ManualIndexIR,
  SystemIR,
  TypeIR,
} from "../ir/types/loom-ir.js";
import { loweredAggregate } from "../ir/types/lowered.js";
import { tenancyOfContext } from "../ir/util/tenancy-view.js";
import { hasTenantOwned } from "../ir/util/tenant-capability.js";
import { walkExprDeep } from "../ir/util/walk.js";
import { PRINCIPAL_OPERATING_TENANT } from "../util/principal.js";
import { FROZEN_TENANT_FIELD, TENANT_FIELD } from "../util/tenant-names.js";

const TEXT: TypeIR = { kind: "primitive", name: "string" };

/** What the walk needs to know of the tenancy the walked model belongs to. */
interface Tenancy {
  readonly registry: string;
  /** The claims typed by the registry's id that become text. */
  readonly claims: ReadonlySet<string>;
}

type Node = Record<string, unknown>;

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null;

/** `t` with the registry's id read as text, through `?`. */
function asText(t: unknown, registry: string): unknown {
  if (!isNode(t)) return t;
  if (t.kind === "id" && t.targetName === registry) return TEXT;
  if (t.kind === "optional") {
    const inner = asText(t.inner, registry);
    return inner === t.inner ? t : { ...t, inner };
  }
  return t;
}

class Rewrite {
  /** Results by object, for a walk inside a tenant-owned aggregate and outside one. */
  private readonly done = [new Map<object, unknown>(), new Map<object, unknown>()] as const;
  constructor(
    private readonly tenancy: Tenancy,
    /** The aggregates whose rows a tenant owns, by name. */
    private readonly owned: ReadonlySet<string>,
  ) {}

  /** `value` rewritten; `self` is the tenant-owned aggregate its bare field names
   *  belong to, if any. */
  walk<T>(value: T, self: boolean): T {
    return this.any(value, self) as T;
  }

  private any(value: unknown, self: boolean): unknown {
    if (!isNode(value)) return value;
    if (Array.isArray(value)) {
      let changed = false;
      const next = value.map((v) => {
        const w = this.any(v, self);
        changed ||= w !== v;
        return w;
      });
      return changed ? next : value;
    }
    if (value instanceof Map || value instanceof Set) return value;
    const done = this.done[self ? 1 : 0];
    const known = done.get(value);
    if (known !== undefined) return known;
    const next = this.node(value, self);
    done.set(value, next);
    return next;
  }

  private node(n: Node, outer: boolean): Node {
    const self = this.selfOf(n, outer);
    let out = n;
    const put = (key: string, v: unknown): void => {
      if (v === out[key]) return;
      if (out === n) out = { ...n };
      out[key] = v;
    };
    for (const [key, v] of Object.entries(n)) put(key, this.any(v, self));
    this.rename(n, self, put);
    return out;
  }

  /** Whether bare field names below `n` are a tenant-owned aggregate's. */
  private selfOf(n: Node, outer: boolean): boolean {
    if (Array.isArray(n.capabilities) && Array.isArray(n.fields)) {
      return this.owned.has(String(n.name));
    }
    const target = isNode(n.targetType) ? n.targetType : undefined;
    if (target?.kind === "entity") return this.owned.has(String(target.name));
    if (typeof n.aggregateName === "string") return this.owned.has(n.aggregateName);
    return outer;
  }

  private rename(n: Node, self: boolean, put: (key: string, v: unknown) => void): void {
    const { registry, claims } = this.tenancy;
    if (n.kind === "member") {
      const on = isNode(n.receiverType) ? n.receiverType : undefined;
      if (on?.kind !== "entity") return;
      if (on.declKind === "principal") {
        if (n.member === PRINCIPAL_OPERATING_TENANT || claims.has(String(n.member))) {
          put("memberType", asText(n.memberType, registry));
        }
      } else if (n.member === TENANT_FIELD && this.owned.has(String(on.name))) {
        put("member", FROZEN_TENANT_FIELD);
        put("memberType", asText(n.memberType, registry));
      }
      return;
    }
    if (!self) return;
    if (n.kind === "ref" && n.refKind === "this-prop" && n.name === TENANT_FIELD) {
      put("name", FROZEN_TENANT_FIELD);
      put("type", asText(n.type, registry));
      return;
    }
    if (Array.isArray(n.capabilities) && Array.isArray(n.fields)) {
      put(
        "fields",
        (n.fields as AggregateIR["fields"]).map((f) =>
          f.name === TENANT_FIELD ? { ...f, name: FROZEN_TENANT_FIELD, type: TEXT } : f,
        ),
      );
    }
    if (n.field === TENANT_FIELD) put("field", FROZEN_TENANT_FIELD);
    // A key's or an index's field list.
    for (const key of ["fields", "columns"]) {
      const names = n[key];
      if (!Array.isArray(names) || !names.includes(TENANT_FIELD)) continue;
      put(
        key,
        names.map((f) => (f === TENANT_FIELD ? FROZEN_TENANT_FIELD : f)),
      );
    }
  }
}

const ownedOf = (contexts: readonly BoundedContextIR[]): Set<string> =>
  new Set(contexts.flatMap((c) => c.aggregates.filter(hasTenantOwned).map((a) => a.name)));

const rewritten = new WeakMap<object, unknown>();

function once<T extends object>(value: T, build: () => T): T {
  const known = rewritten.get(value);
  if (known !== undefined) return known as T;
  const built = build();
  rewritten.set(value, built);
  // The rewrite of a rewritten model is itself.
  rewritten.set(built, built);
  return built;
}

type Scope = Parameters<typeof tenancyOfContext>[0];

/** `ctx` with each synthesized `inspect` spelled over the rewritten fields: its text
 *  names every field, and quotes a text where it converts an id. */
function withInspect<C extends BoundedContextIR>(ctx: C, was: C): C {
  const vos = new Map(ctx.valueObjects.map((v) => [v.name, v] as const));
  return {
    ...ctx,
    aggregates: ctx.aggregates.map((agg, i) => {
      const before = was.aggregates[i] as EnrichedAggregateIR;
      if (agg === before || !before.inspectDerived) return agg;
      // An author's own `inspect` is theirs.
      const own = JSON.stringify(before.inspectDerived.expr);
      if (own !== JSON.stringify(synthesizeInspect(before, vos).expr)) return agg;
      const inspect = synthesizeInspect(agg, vos);
      return {
        ...agg,
        derived: agg.derived.map((d) => (d.name === inspect.name ? inspect : d)),
        inspectDerived: inspect,
      };
    }),
  };
}

/** The read index a frozen backend's schema carries for an aggregate that spells the
 *  tenant field and its filter by hand, without the capability: `(tenant_id, id)`. */
export function frozenTenantIndexes(agg: AggregateIR): readonly ManualIndexIR[] {
  if (hasTenantOwned(agg) || !agg.fields.some((f) => f.name === FROZEN_TENANT_FIELD)) return [];
  let compared = false;
  for (const filter of loweredAggregate(agg).contextFilters) {
    walkExprDeep(filter, (e) => {
      if (e.kind !== "binary" || e.op !== "==") return;
      compared ||= [e.left, e.right].some(
        (side) =>
          (side.kind === "ref" && side.name === FROZEN_TENANT_FIELD) ||
          (side.kind === "member" &&
            side.receiver.kind === "this" &&
            side.member === FROZEN_TENANT_FIELD),
      );
    });
  }
  return compared ? [{ entity: agg.name, columns: [FROZEN_TENANT_FIELD, "id"] }] : [];
}

/** `ctx` of `sys` as a frozen backend that hosts it emits it. */
export function frozenTenantContext<C extends BoundedContextIR>(ctx: C, sys: Scope): C {
  const tenancy = tenancyOfContext(sys, ctx.name);
  if (!tenancy) return ctx;
  return once(ctx, () => {
    const next = new Rewrite(
      { registry: tenancy.registryName, claims: new Set([tenancy.claimField]) },
      ownedOf([ctx]),
    ).walk(ctx, false);
    return next === ctx ? ctx : withInspect(next, ctx);
  });
}

/** One tenancy's view as a frozen backend emits it. */
export function frozenTenantView<S extends SystemIR>(sys: S): S {
  const { tenancy } = sys;
  if (!tenancy) return sys;
  return once(sys, () => {
    const contexts = sys.subdomains.flatMap((s) => s.contexts);
    const claims = new Set([tenancy.claimField]);
    const { subdomains, user, ...rest } = sys;
    const rewrite = new Rewrite({ registry: tenancy.registryName, claims }, ownedOf(contexts));
    return {
      ...sys,
      ...rewrite.walk(rest, false),
      subdomains: subdomains.map((s) => {
        const next = s.contexts.map((c) => frozenTenantContext(c, sys));
        return next.every((c, i) => c === s.contexts[i]) ? s : { ...s, contexts: next };
      }),
      ...(user
        ? {
            user: {
              ...user,
              fields: user.fields.map((f) =>
                claims.has(f.name)
                  ? { ...f, type: asText(f.type, tenancy.registryName) as TypeIR }
                  : f,
              ),
            },
          }
        : {}),
    };
  });
}
