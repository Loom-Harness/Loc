// Which declaration a tenancy's registry, membership or partnership is.
//
// Another context may declare an aggregate of the same name, so a declaration or an
// id is the bound one by its context and its name.  These are the only questions a
// reader asks: a compare with `registryName` elsewhere is refused by
// `test/system/tenancy-name-census.test.ts`.  Which one it is gets decided once, in
// `src/language/tenancy-scope.ts`.

import type {
  AggregateIR,
  BoundDeclIR,
  BoundedContextIR,
  SystemIR,
  TenancyIR,
  TypeIR,
} from "../types/loom-ir.js";

type Subdomains<C extends BoundedContextIR> = {
  readonly subdomains: readonly { readonly contexts: readonly C[] }[];
};

/** The registry of `tenancy` by context and name, where its name means one. */
export function registryDecl(tenancy: TenancyIR | undefined): BoundDeclIR | undefined {
  return tenancy?.registryContext === undefined
    ? undefined
    : { context: tenancy.registryContext, name: tenancy.registryName };
}

/** Is the aggregate `name` of `context` the registry of `tenancy`? */
export function isRegistry(
  tenancy: TenancyIR | undefined,
  context: string | undefined,
  name: string | undefined,
): boolean {
  const registry = registryDecl(tenancy);
  return registry !== undefined && registry.context === context && registry.name === name;
}

/** The declaration `bound` names, with its context. */
export function boundAggregateOf<C extends BoundedContextIR>(
  sys: Subdomains<C>,
  bound: BoundDeclIR | undefined,
): { aggregate: C["aggregates"][number]; context: C } | undefined {
  if (!bound) return undefined;
  const context = sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === bound.context);
  const aggregate = context?.aggregates.find((a) => a.name === bound.name);
  return context && aggregate ? { aggregate, context } : undefined;
}

type Named = { readonly name: string };

/** Is `aggregate` of `context` the declaration `found` holds? */
export function isBoundAggregate(
  found: { readonly aggregate: Named; readonly context: Named } | undefined,
  context: Named,
  aggregate: Named,
): boolean {
  return found?.context.name === context.name && found.aggregate.name === aggregate.name;
}

/** The registry of the system's tenancy, with its context. */
export function registryOf(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
): { aggregate: AggregateIR; context: BoundedContextIR } | undefined {
  return boundAggregateOf(sys, registryDecl(sys.tenancy));
}

/** Is `t`, or what it holds, a reference to `registry`?  `here` is the context the
 *  type is written in, which it names no context to reach; none for a type of the
 *  system (a claim, a test). */
export function isIdOf(
  t: TypeIR | undefined,
  registry: BoundDeclIR | undefined,
  here: string | undefined,
): boolean {
  if (t?.kind === "optional") return isIdOf(t.inner, registry, here);
  return (
    t?.kind === "id" &&
    registry !== undefined &&
    t.targetName === registry.name &&
    (t.context ?? here) === registry.context
  );
}

/** The type of a tenant as `here` names it; as a type of the system without `here`. */
export function tenantIdType(
  tenancy: TenancyIR,
  here: string | undefined,
): Extract<TypeIR, { kind: "id" }> {
  const { registryName, registryContext, registryTypeName } = tenancy;
  return {
    kind: "id",
    targetName: registryName,
    ...(registryTypeName === undefined ? {} : { typeName: registryTypeName }),
    ...(registryContext === undefined || registryContext === here
      ? {}
      : { context: registryContext }),
  };
}
