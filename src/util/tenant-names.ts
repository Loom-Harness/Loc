// How a tenant is spelled, one constant per meaning.  The meanings are separate
// facts that share a spelling, so a reader names the one it means.
//
// A step that holds an aggregate asks `tenantField` (`src/ir/util/tenant-field.ts`)
// and never reads `TENANT_FIELD`: the constant is for the code that writes the
// field into a model (the prelude, the macros) and for phases with no lowered
// aggregate.  `test/system/tenant-field-census.test.ts` holds both.

/** The field `tenantOwned` declares (`src/macros/prelude.ts`): the tenant a row
 *  belongs to. */
export const TENANT_FIELD = "tenant";

/** The column that holds the tenant of a row, on every table that has one. */
export const TENANT_COLUMN = "tenant_id";

/** The same field as a frozen backend emits it: a text column's `tenantId`
 *  (`src/system/frozen-tenant-view.ts`). */
export const FROZEN_TENANT_FIELD = "tenantId";

/** The property that holds the tenant of a row no aggregate declares: a stored
 *  event, a workflow instance, a fold's row, a lineage row. */
export const RUNTIME_ROW_TENANT = "tenantId";

/** The `user { }` claim read as the caller's tenant where a project declares no
 *  tenancy, and the name the prelude writes for a tenancy's own claim. */
export const DEFAULT_TENANT_CLAIM = "tenantId";
