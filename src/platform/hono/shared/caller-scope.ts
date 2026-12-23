// Who a body runs for, as the entry that starts it spells it: the one place
// that writes a `Caller` of the kit (`kit/node/platform/store.ts`).
//
//   principalScope(currentUser, String(currentUser.tenantId))
//   reactionScope(currentUser, String(currentUser.operatingOrg), "Paid starts Ship")
//   anonymousScope()
//
// Which entry makes which kind is the plan's (`entryScopeKind`); this file only
// spells it, together with the tenant in use.

import { T } from "../../../generator/typescript/ts-symbols.js";
import { entryScopeKind, type ScopeKind } from "../../../ir/plan/entry-scope.js";
import type { Entry } from "../../../ir/plan/entry-surface.js";
import { PRINCIPAL_OPERATING_ORG } from "../../../util/principal.js";

/** Where a principal carries its tenant. */
export interface TenantInUse {
  /** The tenancy claim; undefined on a system without tenancy. */
  readonly claim: string | undefined;
  /** The operating-scope switch gate is on: a request may work in another
   *  tenant than the one its token names. */
  readonly operatingScope: boolean;
}

/** The kinds of scope that are somebody's or nobody's, never a tenant's rows or
 *  the platform's. */
export type CallerKind = Extract<ScopeKind, "principal" | "reaction" | "anonymous">;

/** The tenant `user` works in.  With the switch gate on it is the one the request
 *  works in, as every `tenantOwned` table's filter reads it; a header or path
 *  tenant has no claim at all.  Without the gate the claim's is the only one.
 *  The system user of a reaction carries the event's tenant in the same member. */
function tenantOf(user: string, { claim, operatingScope }: TenantInUse): string {
  const member = operatingScope ? PRINCIPAL_OPERATING_ORG : claim;
  return member === undefined ? "null" : `String(${user}.${member})`;
}

/** The caller `user` (an expression) is, as `kind`.  `why` says what started a
 *  reaction. */
export function callerScope(
  caller:
    | { readonly kind: "principal"; readonly user: string; readonly tenant: TenantInUse }
    | {
        readonly kind: "reaction";
        readonly user: string;
        readonly tenant: TenantInUse;
        readonly why: string;
      }
    | { readonly kind: "anonymous" },
): string {
  switch (caller.kind) {
    case "principal":
      return `${T.principalScope}(${caller.user}, ${tenantOf(caller.user, caller.tenant)})`;
    case "reaction":
      return `${T.reactionScope}(${caller.user}, ${tenantOf(caller.user, caller.tenant)}, ${JSON.stringify(caller.why)})`;
    case "anonymous":
      return `${T.anonymousScope}()`;
    default: {
      const unknown: never = caller;
      return unknown;
    }
  }
}

/** The caller the entry point of `entry` makes and hands to its body. */
export function entryCaller(
  entry: Pick<Entry, "kind" | "principal">,
  user: string,
  tenant: TenantInUse,
  why: string,
): string {
  const kind = entryScopeKind(entry);
  switch (kind) {
    case "principal":
    case "anonymous":
    case "reaction":
      return callerScope({ kind, user, tenant, why });
    case "tenant":
    case "system":
    case undefined:
      throw new Error(`internal: a '${entry.kind}' entry runs for no caller`);
    default: {
      const unknown: never = kind;
      return unknown;
    }
  }
}
