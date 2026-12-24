// The names of the OpenAPI components the generator derives from a domain name,
// and those a result type brings with it.  The emitters, the reference contract
// and the validator's list of taken names (`contractComponents`) read them here.

import { upperFirst } from "../../util/naming.js";
import { pagedReturn } from "../stdlib/generics.js";
import { unionInstanceName, variantTag } from "../stdlib/unions.js";
import type { TypeIR } from "../types/loom-ir.js";

/** The component names derived from a domain name. */
export const COMPONENT_NAMES = {
  /** What creating an aggregate answers: its id. */
  createResponse: (agg: string): string => `Create${agg}Response`,
  /** The response record of an aggregate, part or payload, by its declared
   *  name; of a projection, by its `upperFirst` one. */
  response: (name: string): string => `${name}Response`,
  /** The list wrapper of an aggregate, projection or abstract base. */
  listResponse: (name: string): string => `${upperFirst(name)}ListResponse`,
  /** The paged carrier of an aggregate or abstract base. */
  paged: (name: string): string => `${upperFirst(name)}Paged`,
  /** The paging parameters of an abstract base's read. */
  pageQuery: (base: string): string => `${base}PageQuery`,
  /** The parameters of a query-time projection's read. */
  projectionQuery: (projection: string): string => `${upperFirst(projection)}Query`,
  /** One row of a query-time projection. */
  row: (projection: string): string => `${upperFirst(projection)}Row`,
  /** One observable-workflow instance on the wire. */
  instanceResponse: (wf: string): string => `${upperFirst(wf)}InstanceResponse`,
  /** The list carrier of a workflow's instances. */
  instanceListResponse: (wf: string): string => `${upperFirst(wf)}InstanceListResponse`,
  /** The arms of a union that answer 200, when others answer a problem. */
  unionSuccess: (union: string): string => `${union}Success`,
  /** The problem body of a union's `error` arm. */
  problem: (error: string): string => `${error}Problem`,
} as const;

const isErrorArm = (v: TypeIR): boolean => v.kind === "entity" && v.declKind === "error";

/** The components answering a value of type `t` publishes: the page of a paged
 *  result, the body an id is sent in, the two sides of a union. */
export function resultComponents(
  t: TypeIR | undefined,
): { readonly name: string; readonly what: string }[] {
  if (t?.kind === "optional") return resultComponents(t.inner);
  if (t?.kind === "id") {
    return [
      { name: COMPONENT_NAMES.createResponse(t.targetName), what: `the id of a ${t.targetName}` },
    ];
  }
  const paged = t && pagedReturn(t);
  if (paged) return [{ name: paged.name, what: `a page of '${variantTag(paged.arg)}'` }];
  if (t?.kind !== "union") return [];
  const name = unionInstanceName(t.variants);
  const errors = t.variants.filter(isErrorArm).map(variantTag);
  if (errors.length === 0 || errors.length === t.variants.length)
    return [{ name, what: `the result '${name}'` }];
  return [
    { name, what: `the result '${name}'` },
    { name: COMPONENT_NAMES.unionSuccess(name), what: `the successes of '${name}'` },
    ...errors.map((e) => ({
      name: COMPONENT_NAMES.problem(e),
      what: `the problem body of error '${e}'`,
    })),
  ];
}
