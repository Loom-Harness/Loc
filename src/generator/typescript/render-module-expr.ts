import type { BoundedContextIR, TypeIR } from "../../ir/types/loom-ir.js";
import { eventIdent } from "../../ir/util/view-names.js";
import { ref } from "../_imports/symbol.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { readOnlyRow } from "./gates-builder.js";
import { aggregateModule, barrel } from "./layout.js";
import { renderTsType, type TsRenderContext } from "./render-expr.js";

export { renderModuleExpr } from "./render-expr.js";

/** The module that declares a value object or an enum. */
export type DomainTypeHome = (type: string) => string;

/** The barrel of the importing file's context, which re-exports every value
 *  object and enum in its scope. */
const inBarrel: DomainTypeHome = () => barrel("value-objects");

/** A reference to the runtime class of a value object or the object of an
 *  enum, from the module that declares it. */
export const domainTypeRef = (type: string, home: DomainTypeHome = inBarrel): string =>
  ref(tsNamed(home(type), type));

/** A reference to the class of `agg`, or of its part `part`. */
export const domainClass = (agg: { name: string }, part: { name: string } = agg): string =>
  ref(tsNamed(aggregateModule(agg.name), part.name));

/** The same in a type position. */
export const domainClassType = (agg: { name: string }, part: { name: string } = agg): string =>
  refType(tsNamed(aggregateModule(agg.name), part.name));

/** What `renderModuleExpr` spells its domain types with, for a module that takes
 *  them from `home`. */
export const domainTypesFrom = (home: DomainTypeHome): Pick<TsRenderContext, "typeName"> => ({
  typeName: (type) => domainTypeRef(type, home),
});

/** `t` as TypeScript: a value object or an enum is a reference, and so is an aggregate, a part, an event or a record where
 *  `entityHome` says which module declares it. */
export function renderModuleType(
  t: TypeIR,
  home: DomainTypeHome = inBarrel,
  entityHome?: DomainTypeHome,
): string {
  return renderTsType(t, (kind, name) => {
    const module = kind === "entity" ? entityHome?.(name) : home(name);
    return module === undefined ? eventIdent(name) : refType(tsNamed(module, eventIdent(name)));
  });
}

/** `renderModuleType` for a body, which holds an aggregate read-only and imports no
 *  class of one. */
export function renderBodyType(t: TypeIR, ctx: BoundedContextIR): string {
  return renderTsType(t, (kind, name) => {
    if (kind !== "entity") return refType(tsNamed(inBarrel(name), name));
    const agg = ctx.aggregates.find((a) => a.name === name);
    return agg ? readOnlyRow(agg, ctx) : name;
  });
}
