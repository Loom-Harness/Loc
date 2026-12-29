// `platform/partners.store.ts`: does the tenant of the frame hold a partner row
// naming another tenant?  The check of a cross-tenant emit (`src/ir/plan/cross-org-emit.ts`).

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { tsTableConst } from "../../../generator/_symbols/plan.js";
import { rowClassOf } from "../../../generator/typescript/emit/mikroorm-entities.js";
import { barrel } from "../../../generator/typescript/layout.js";
import { drizzleScopeFnName } from "../../../generator/typescript/repository-find-predicate.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { PartnerLinkPlan } from "../../../ir/plan/cross-org-emit.js";
import { lines } from "../../../util/code-builder.js";

/** Under drizzle the read goes through the aggregate's own read scope, whose
 *  tenant floor is the tenant of the frame. */
export function renderPartnersStore(plan: PartnerLinkPlan, usingMikro: boolean): string {
  const { aggregate: agg } = plan;
  const table = `${T.schema}.${tsTableConst(agg.name)}`;
  const found = usingMikro
    ? `(await ${T.sqlOf}<${TT.EntityManager}>(db).fork({ keepTransactionContext: true }).findOne(${ref(tsNamed(barrel("entities"), rowClassOf(agg.name)))}, { ${plan.tenantField}: ${T.currentEventOrigin}()?.tenant ?? null, ${plan.field}: from })) !== null`
    : `(await ${T.sqlOf}<${TT.NodePgDatabase}<typeof ${TT.schema}>>(db).select({ id: ${table}.id }).from(${table}).where(${T.and}(${T.eq}(${table}.${plan.field}, from), ${ref(tsNamed(barrel("read-scopes"), drizzleScopeFnName(agg)))}())).limit(1)).length > 0`;
  return lines(
    "// Auto-generated — the partner links.",
    "",
    "/** The tenant of the frame has linked `from` as a partner. */",
    `export async function isPartner(db: ${TT.Db}, from: string): Promise<boolean> {`,
    `  return ${found};`,
    "}",
    "",
  );
}
