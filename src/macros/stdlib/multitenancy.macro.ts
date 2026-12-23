import { applyCapability, defineMacro } from "../api/index.js";

/** Give every aggregate and event of a context a tenant (docs/tenancy.md).
 *
 *   context Billing has multitenancy {
 *     aggregate Invoice { number: string }
 *     event InvoiceIssued { invoice: Invoice id }
 *   }
 *
 *   ↓ `is tenantOwned` applies to the context: every aggregate gains the
 *     `tenantId` field, its stamp and the tenant floor, and every event
 *     carries the tenant of the row it is raised on (`eventOrg`).
 *
 * A context without the word is shared data: its aggregates and events carry
 * no tenant, and every tenant reads them.  A hand-written `is tenantOwned` on one
 * aggregate or event of another context stays legal, so a mixed context can be
 * written by hand.  The registry cannot live here: it is not tenant data
 * (`loom.tenancy-registry-marked`). */
export default defineMacro({
  name: "multitenancy",
  target: "context",
  apiVersion: 1,
  params: {},
  description:
    "Gives every aggregate and event of the context a tenant: applies tenantOwned to the context.",
  expand() {
    return [applyCapability("tenantOwned")] as never[];
  },
});
