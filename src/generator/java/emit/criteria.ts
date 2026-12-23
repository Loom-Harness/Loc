import type {
  CriterionIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FieldIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { firstNonQueryableNode } from "../../../ir/validate/validate.js";
import { lines } from "../../../util/code-builder.js";
import { JAVA_IMPORTS, javaRef } from "../../_imports/java.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { javaLocals, localOf, movedLocalOrUndefined } from "../java-ident.js";
import { projectTypesImport } from "../layout.js";
import { renderCriteriaPredicate } from "../render-criteria.js";
import { renderJavaType } from "../render-expr.js";

/** The parameters of the `(root, query, cb) ->` Specification lambda every
 *  factory returns — names a criterion param must not redeclare. */
const CRITERIA_LAMBDA_NAMES: ReadonlySet<string> = new Set(["root", "query", "cb"]);

// ---------------------------------------------------------------------------
// Reified criteria → Spring Data `Specification<T>` factories — java is
// the first backend to consume `CriterionIR` directly (java-backend.md's
// headline differentiator).  One `<Agg>Criteria` class per aggregate
// with eligible criteria; each criterion becomes a static factory
// returning a composable Specification (`.and()` / `.or()` /
// `Specification.not()`).  Retrieval `where` clauses that are exactly a
// criterion reference consume these via `JpaSpecificationExecutor`.
//
// Eligibility = the shipped selectability model: an entity candidate
// whose body passes the queryable oracle (`firstNonQueryableNode`) and
// doesn't reference `currentUser` (principal binding inside a
// Specification is the multi-tenancy follow-up).
// ---------------------------------------------------------------------------

export function criterionEligible(
  crit: CriterionIR,
  ctx: EnrichedBoundedContextIR,
): EnrichedAggregateIR | null {
  if (crit.targetType.kind !== "entity") return null;
  const agg = ctx.aggregates.find(
    (a) => crit.targetType.kind === "entity" && a.name === crit.targetType.name,
  );
  if (!agg) return null;
  if (firstNonQueryableNode(crit.body) !== null) return null;
  if (exprUsesCurrentUser(crit.body)) return null;
  // An `exists` quantifier rides the JPQL `@Query` path, which renders it as a
  // correlated subquery; the Criteria API factory has no spelling for it.
  if (containsExists(crit.body)) return null;
  return agg;
}

function containsExists(e: CriterionIR["body"]): boolean {
  let found = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "exists") found = true;
  });
  return found;
}

export interface CriteriaFile {
  name: string;
  content: string;
}

/** `Object`'s methods, which a static factory of the same shape cannot hide. */
const OBJECT_METHODS: ReadonlySet<string> = new Set([
  "clone",
  "finalize",
  "getClass",
  "hashCode",
  "notify",
  "notifyAll",
  "toString",
  "wait",
]);

/** The factory of a criterion: its name in Java's method casing (`OwnedBy` →
 *  `ownedBy`).  A name that would then meet an `Object` method, or another
 *  criterion that differs only in its first letter, says it is a criterion. */
export function criterionFactoryName(
  name: string,
  ctx: Pick<EnrichedBoundedContextIR, "criteria">,
): string {
  const word = DOMAIN_NAMES.java.stem(name);
  const taken =
    OBJECT_METHODS.has(word) || (word !== name && ctx.criteria.some((c) => c.name === word));
  return DOMAIN_NAMES.java.method(taken ? `${word}Criterion` : word);
}

/** All `<Agg>Criteria` classes for one context. */
export function renderJavaCriteriaClasses(
  ctx: EnrichedBoundedContextIR,
  voLookup: ReadonlyMap<string, readonly FieldIR[]>,
  pkg: string,
  basePkg: string,
  entityPkgOf: (aggName: string) => string,
): CriteriaFile[] {
  const byAgg = new Map<string, { agg: EnrichedAggregateIR; crits: CriterionIR[] }>();
  for (const crit of ctx.criteria) {
    const agg = criterionEligible(crit, ctx);
    if (!agg) continue;
    const entry = byAgg.get(agg.name) ?? { agg, crits: [] };
    entry.crits.push(crit);
    byAgg.set(agg.name, entry);
  }
  const out: CriteriaFile[] = [];
  for (const { agg, crits } of byAgg.values()) {
    const entityPkg = entityPkgOf(agg.name);
    const self = javaRef(entityPkg, agg.name);
    const factories = crits.flatMap((crit) => {
      // The params are closed over by the `(root, query, cb) ->` lambda below:
      // keyword-escaped (`jid`) like every use the predicate renders, and moved
      // off the three lambda parameters on a collision (`criterion C(root:
      // string)` → "variable root is already defined").
      const locals = javaLocals(
        crit.params.map((p) => p.name),
        CRITERIA_LAMBDA_NAMES,
      );
      const predicate = renderCriteriaPredicate(crit.body, {
        agg,
        voLookup,
        paramExpr: (n) => movedLocalOrUndefined(locals, n),
      });
      const params = crit.params
        .map((p) => `${renderJavaType(p.type)} ${localOf(locals, p.name)}`)
        .join(", ");
      return [
        `    /** criterion ${crit.name} of ${agg.name} */`,
        `    public static Specification<${self}> ${criterionFactoryName(crit.name, ctx)}(${params}) {`,
        `        return (root, query, cb) -> ${predicate};`,
        `    }`,
        ``,
      ];
    });
    // No tenancy factory: the tenant restriction is a Hibernate filter on the
    // entity, which applies to `JpaSpecificationExecutor.findAll(spec)` like
    // every other query (capability-filter.ts `restrictionHostFor`).
    const allFactories = [...factories];
    while (allFactories[allFactories.length - 1] === "") allFactories.pop();
    out.push({
      name: `${agg.name}Criteria.java`,
      content: lines(
        `package ${pkg};`,
        ``,
        JAVA_IMPORTS,
        `import org.springframework.data.jpa.domain.Specification;`,
        projectTypesImport(basePkg),
        projectTypesImport(basePkg),
        projectTypesImport(basePkg),
        ``,
        `/** Reified criterion specifications for ${agg.name} — composable via`,
        ` *  and()/or()/Specification.not(); consumed by retrieval bundles. */`,
        `public final class ${agg.name}Criteria {`,
        `    private ${agg.name}Criteria() {`,
        `    }`,
        ``,
        ...allFactories,
        `}`,
        ``,
      ),
    });
  }
  return out;
}
