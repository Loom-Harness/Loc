// The share-record proof: when a row rule may open rows beyond the caller's
// org, and what it must prove to do so (`docs/auth.md` → "Sharing").
//
// A bare row rule `allow [write] on X as x where P` is a SHARE: it shows rows
// of X whatever the caller's reach.  It is legal only when P proves, from the
// rule itself, that every row it opens was granted by the row's own org to
// this caller.  P proves it when each of its alternatives holds an
//
//     exists S as s where … s.tenantId == x.tenantId … <s addressed to the caller> …
//
// conjunct whose S is a share record:
//
//   - ANCHORED — `s.tenantId == x.tenantId` is a conjunct: the grant sits in
//     the shared row's own org, so another org's grant (or a grantee's own
//     re-share) opens nothing;
//   - ADDRESSED — a conjunct compares a column of `s` with the caller
//     (`currentUser.*`, `organizationContext.org`, `.ancestors.contains`);
//     without it the grant opens the row to everyone;
//   - WRITTEN ONLY BY ITS ORG — S's rows carry their org under the tenant
//     floor (`tenantOwned`) and no row rule widens who may write it, so the
//     anchor cannot be forged.
//
// A rule on S itself (the grantee reading the grants addressed to it) is a
// share when S is such a record of another share rule and every alternative
// addresses the caller.
//
// A `crossTenant` rule reaches beyond the floor through the caller's level; it
// must be ANCHORED IN TENANCY DATA: each alternative compares a column of the
// row with the caller's tenancy claim or operating org (or tests it against
// the operating org's ancestors), or holds a share record as above.  The
// identity provider alone (a role, a user id) never decides cross-tenant reach.
//
// When a share rule grants WRITE through S, S's every `create` must prove the
// creator may write the shared row: a `requires` holding an
// `exists X for write …`.

import {
  PRINCIPAL_CAUSED_BY,
  PRINCIPAL_IS_SYSTEM,
  PRINCIPAL_OPERATING_ORG,
} from "../../util/principal.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  PolicyRowRuleIR,
  StmtIR,
} from "../types/loom-ir.js";
import { isOrgAncestorsRead, orgAncestorsMembershipArg } from "../util/org-context.js";
import { tenancySlot } from "../util/row-scope.js";
import { TENANT_OWNED_TENANT_ID_FIELD } from "../util/tenant-stance.js";
import { walkExprDeep, walkStmtsDeep } from "../util/walk.js";

/** Why a row rule is not a proven share or anchored cross-tenant rule. */
export type ShareProofFailure =
  /** An alternative holds no `exists` over a share record. */
  | { kind: "no-record" }
  /** The `exists` row is not tied to the shared row's org. */
  | { kind: "unanchored"; record: string }
  /** The `exists` row names no caller. */
  | { kind: "unaddressed"; record: string }
  /** Someone outside its org may write the `exists` row. */
  | { kind: "record-writable"; record: string }
  /** A `crossTenant` alternative compares no tenancy data of the caller. */
  | { kind: "no-tenancy-anchor" };

/** The share records a rule's alternatives go through, or why it fails. */
export type ShareProof =
  | { ok: true; records: readonly string[] }
  | { ok: false; failure: ShareProofFailure };

/** The proof for one row rule of `ctx`.  `tenancyClaim` is the system's
 *  tenancy claim field (`tenancy by user.<claim>`). */
export function shareProof(
  rule: PolicyRowRuleIR,
  ctx: BoundedContextIR,
  tenancyClaim: string | undefined,
): ShareProof {
  return proveRule(rule, ctx, tenancyClaim, true);
}

function proveRule(
  rule: PolicyRowRuleIR,
  ctx: BoundedContextIR,
  tenancyClaim: string | undefined,
  allowSelf: boolean,
): ShareProof {
  const records: string[] = [];
  for (const alt of alternatives(rule.where)) {
    const conjuncts = conjunctsOf(alt);
    if (rule.crossTenant && conjuncts.some((c) => tenancyAnchor(c, tenancyClaim))) continue;
    const results = conjuncts.map((c) => recordOf(c, ctx));
    const found = results.find((r) => r.ok);
    if (found?.ok) {
      records.push(...found.records);
      continue;
    }
    if (!rule.crossTenant && allowSelf && selfRecordRule(rule, ctx, tenancyClaim, alt)) continue;
    const specific = results
      .map((r) => (r.ok ? undefined : r.failure))
      .find((f) => f !== undefined && f.kind !== "no-record");
    return {
      ok: false,
      failure:
        specific ?? (rule.crossTenant ? { kind: "no-tenancy-anchor" } : { kind: "no-record" }),
    };
  }
  return { ok: true, records: [...new Set(records)] };
}

/** The share records the rule goes through, or undefined when it is not a
 *  proven share. */
function recordOf(c: ExprIR, ctx: BoundedContextIR): ShareProof {
  const e = c.kind === "paren" ? c.inner : c;
  if (e.kind !== "exists") return { ok: false, failure: { kind: "no-record" } };
  const record = e.aggregate;
  const parts = conjunctsOf(e.where);
  const isS = (x: ExprIR) => x.kind === "ref" && x.refKind === "row" && x.name === e.binding;
  if (!parts.some((p) => anchors(p, isS)))
    return { ok: false, failure: { kind: "unanchored", record } };
  if (!parts.some((p) => addresses(p, isS)))
    return { ok: false, failure: { kind: "unaddressed", record } };
  const agg = ctx.aggregates.find((a) => a.name === record);
  if (!agg || !writtenOnlyByItsOrg(agg, ctx))
    return { ok: false, failure: { kind: "record-writable", record } };
  return { ok: true, records: [record] };
}

/** A rule on a share record itself: S is the record of another proven share
 *  rule of `ctx`, and the alternative addresses the caller through a column
 *  of the row. */
function selfRecordRule(
  rule: PolicyRowRuleIR,
  ctx: BoundedContextIR,
  tenancyClaim: string | undefined,
  alt: ExprIR,
): boolean {
  const isRow = (x: ExprIR) => x.kind === "this";
  if (!conjunctsOf(alt).some((c) => addresses(c, isRow))) return false;
  return ctx.policyRowRules.some((other) => {
    if (other === rule || other.aggregate === rule.aggregate || other.crossTenant) return false;
    const proof = proveRule(other, ctx, tenancyClaim, false);
    return proof.ok && proof.records.includes(rule.aggregate);
  });
}

/** True when nobody outside its own org may write `agg`'s rows: its rows
 *  carry their org (`tenantId`) under the tenant floor, and no row rule widens
 *  its write scope. */
function writtenOnlyByItsOrg(agg: AggregateIR, ctx: BoundedContextIR): boolean {
  return (
    tenancySlot(agg) !== undefined &&
    agg.fields.some((f) => f.name === TENANT_OWNED_TENANT_ID_FIELD) &&
    !ctx.policyRowRules.some((r) => r.aggregate === agg.name && r.access === "write")
  );
}

/** `s.tenantId == this.tenantId` (either order), or a conjunction holding it. */
function anchors(e: ExprIR, isRecord: (x: ExprIR) => boolean): boolean {
  if (e.kind === "paren") return anchors(e.inner, isRecord);
  if (e.kind !== "binary") return false;
  if (e.op === "&&") return anchors(e.left, isRecord) || anchors(e.right, isRecord);
  if (e.op === "||") return anchors(e.left, isRecord) && anchors(e.right, isRecord);
  if (e.op !== "==") return false;
  const tenantOf = (x: ExprIR, owner: (r: ExprIR) => boolean) =>
    x.kind === "member" && x.member === TENANT_OWNED_TENANT_ID_FIELD && owner(x.receiver);
  const isRow = (x: ExprIR) => x.kind === "this";
  return (
    (tenantOf(e.left, isRecord) && tenantOf(e.right, isRow)) ||
    (tenantOf(e.left, isRow) && tenantOf(e.right, isRecord))
  );
}

/** Does `e` hold only where the row (a column of it) names the caller?  A
 *  conjunction addresses when one side does, a disjunction when both do. */
function addresses(e: ExprIR, isRow: (x: ExprIR) => boolean): boolean {
  if (e.kind === "paren") return addresses(e.inner, isRow);
  if (e.kind === "binary" && e.op === "&&")
    return addresses(e.left, isRow) || addresses(e.right, isRow);
  if (e.kind === "binary" && e.op === "||")
    return addresses(e.left, isRow) && addresses(e.right, isRow);
  const column = (x: ExprIR) => x.kind === "member" && isRow(x.receiver);
  const arg = orgAncestorsMembershipArg(e);
  if (arg) return column(arg);
  if (e.kind !== "binary" || e.op !== "==") return false;
  return (column(e.left) && callerValue(e.right)) || (column(e.right) && callerValue(e.left));
}

/** `currentUser.<claim>` or `organizationContext.org` — a value naming the
 *  caller.  `isSystem` / `causedBy` name no caller. */
function callerValue(x: ExprIR): boolean {
  return (
    x.kind === "member" &&
    x.receiver.kind === "ref" &&
    x.receiver.refKind === "current-user" &&
    x.member !== PRINCIPAL_IS_SYSTEM &&
    x.member !== PRINCIPAL_CAUSED_BY &&
    !isOrgAncestorsRead(x)
  );
}

/** A conjunct tying the row to the caller's tenancy data: a column of the row
 *  compared with the tenancy claim or the operating org, or tested against
 *  the operating org's ancestors. */
function tenancyAnchor(e: ExprIR, tenancyClaim: string | undefined): boolean {
  const inner = e.kind === "paren" ? e.inner : e;
  const column = (x: ExprIR) => x.kind === "member" && x.receiver.kind === "this";
  const arg = orgAncestorsMembershipArg(inner);
  if (arg) return column(arg);
  if (inner.kind === "binary" && inner.op === "&&")
    return tenancyAnchor(inner.left, tenancyClaim) || tenancyAnchor(inner.right, tenancyClaim);
  if (inner.kind === "binary" && inner.op === "||")
    return tenancyAnchor(inner.left, tenancyClaim) && tenancyAnchor(inner.right, tenancyClaim);
  if (inner.kind !== "binary" || inner.op !== "==") return false;
  const tenancy = (x: ExprIR) =>
    callerValue(x) &&
    x.kind === "member" &&
    (x.member === tenancyClaim || x.member === PRINCIPAL_OPERATING_ORG);
  return (
    (column(inner.left) && tenancy(inner.right)) || (column(inner.right) && tenancy(inner.left))
  );
}

/** The top-level `||` alternatives of `e`. */
function alternatives(e: ExprIR): ExprIR[] {
  const inner = e.kind === "paren" ? e.inner : e;
  if (inner.kind === "binary" && inner.op === "||")
    return [...alternatives(inner.left), ...alternatives(inner.right)];
  return [e];
}

/** The top-level `&&` conjuncts of `e`. */
function conjunctsOf(e: ExprIR): ExprIR[] {
  const inner = e.kind === "paren" ? e.inner : e;
  if (inner.kind === "binary" && inner.op === "&&")
    return [...conjunctsOf(inner.left), ...conjunctsOf(inner.right)];
  return [e];
}

/** True when `stmts` hold a `requires` proving the caller may write a row of
 *  `shared`: an `exists <shared> for write …` inside the gate. */
export function provesWriteOf(stmts: readonly StmtIR[], shared: string): boolean {
  let proved = false;
  for (const stmt of stmts) {
    walkStmtsDeep(stmt, (s) => {
      if (s.kind !== "requires") return;
      walkExprDeep(s.expr, (x) => {
        if (x.kind === "exists" && x.aggregate === shared && x.forWrite) proved = true;
      });
    });
  }
  return proved;
}
