// The copy of the caller every generated record keeps — `principalCopy`
// (rulings 238 and 523; `docs/auth.md` → "The copy of the caller").
//
// An audit row's actor, the `audit_recorded` log line and the event origin on
// an outbox row each keep one value naming who acted.  It is one fixed shape
// on every path, whatever the `user { … }` block declares:
//
//   { id, role, permissions, homeTenant, operatingTenant, isSystem, causedBy }
//
//   - id           the principal id (`principalIdField`); the system principal
//                  has no user, so it carries the all-zero system id.
//   - role         the `role` claim, when declared.
//   - permissions  the `permissions` claim, when declared.
//   - homeTenant      the tenancy claim (`tenant: user.<claim>`): the tenant the
//                  token belongs to.  On the system principal of a delivery
//                  between two tenants it is the sending tenant, else null: such a
//                  delivery carries only the system and the sending tenant.
//   - operatingTenant the tenant the request operates in (`currentTenant`).
//   - isSystem     true only on the system principal an event reactor or a
//                  timer runs as.
//   - causedBy     the user whose request raised the event a system principal
//                  runs for; null on a request principal, and null once the work
//                  crosses into another tenant (the user stays in their own): after
//                  a delivery between two tenants, and in a tenant a reaction
//                  enters (`CAUSE_WORKED_IN`).
//
// No other claim is copied: a custom claim never reaches a record (it fails
// closed), and a claim declared `sensitive(…)` is copied as absent (P-3).
// An undeclared slot is null, so the shape never varies by model.
//
// Emitters read this fact; none spells a copy field itself
// (`test/system/principal-copy-census.test.ts`).

import { principalIdField } from "../../util/principal.js";
import type { ExprIR, SystemIR, TypeIR, UserIR } from "../types/loom-ir.js";
import { principalIdType } from "../util/row-scope.js";
import { walkExprDeep } from "../util/walk.js";

/** The fields of the copy, in wire order. */
export const PRINCIPAL_COPY_FIELDS = [
  "id",
  "role",
  "permissions",
  "homeTenant",
  "operatingTenant",
  "isSystem",
  "causedBy",
] as const;

export type PrincipalCopyField = (typeof PRINCIPAL_COPY_FIELDS)[number];

/** The members the node system principal carries under names the language does
 *  not reserve: each is the name the generated `User` type gives it.  A claim may
 *  take such a name; the member then carries a `$`, which no claim can spell. */
export interface SystemSlots {
  /** The copy of the user whose request started the chain. */
  readonly causeCopy: string;
  /** The tenant a delivery between two tenants was sent from. */
  readonly sentFrom: string;
}

export function systemSlots(user: UserIR | undefined): SystemSlots {
  const taken = new Set((user?.fields ?? []).flatMap((f) => [f.name, lowerCamel(f.name)]));
  const slot = (name: keyof SystemSlots): string => (taken.has(name) ? `$${name}` : name);
  return { causeCopy: slot("causeCopy"), sentFrom: slot("sentFrom") };
}

/** The id the system principal carries in the copy and in a `createdBy` /
 *  `updatedBy` stamp with no user behind it (ruling 252). */
const SYSTEM_PRINCIPAL_ID = "00000000-0000-0000-0000-000000000000";

/** The system id as a value of the principal id type `idType`: the all-zero
 *  uuid for a string or guid id, zero for a numeric one. */
export function systemPrincipalIdValue(idType: TypeIR): string | number {
  return idType.kind === "primitive" && (idType.name === "int" || idType.name === "long")
    ? 0
    : SYSTEM_PRINCIPAL_ID;
}

/** Where one copy field's value comes from on a principal. */
export type CopySource =
  /** The principal's member of this name (a declared claim, or a derived
   *  member such as `operatingTenant`). */
  | { kind: "member"; member: string }
  /** The tenant the caller's token names, in its claim `member`.  A frame that
   *  works in another tenant (`with currentTenant`, `with currentUser = cause`)
   *  rewrites that claim, so it keeps the caller's own for the copy: the history
   *  of the tenant worked in hides an actor by it
   *  (`src/ir/plan/history-actor.ts`). */
  | { kind: "home"; member: string }
  /** The constant system id, as a value of the principal id type. */
  | { kind: "systemId"; value: string | number }
  /** A constant boolean. */
  | { kind: "flag"; value: boolean }
  /** Null: the model declares no such claim, or the principal has none. */
  | { kind: "absent" };

export interface PrincipalCopyEntry {
  field: PrincipalCopyField;
  /** The value on a request principal (a signed-in user). */
  request: CopySource;
  /** The value on the system principal. */
  system: CopySource;
}

/** The copy of the caller under `sys`, or undefined when the system declares
 *  no `user { … }` block (there is never a caller to copy). */
export function principalCopy(
  sys: Pick<SystemIR, "user" | "tenancy">,
): readonly PrincipalCopyEntry[] | undefined {
  const user = sys.user;
  if (!user) return undefined;
  const claim = (name: string | undefined): CopySource => {
    const f = name === undefined ? undefined : user.fields.find((x) => x.name === name);
    if (!f || (f.sensitivity?.length ?? 0) > 0) return { kind: "absent" };
    return { kind: "member", member: f.name };
  };
  const id = principalIdField(user);
  const operating: CopySource = sys.tenancy
    ? { kind: "member", member: "operatingTenant" }
    : { kind: "absent" };
  const entries: Record<PrincipalCopyField, Omit<PrincipalCopyEntry, "field">> = {
    id: {
      request: claim(id ?? undefined),
      system: { kind: "systemId", value: systemPrincipalIdValue(principalIdType(sys)) },
    },
    role: { request: claim("role"), system: { kind: "absent" } },
    permissions: { request: claim("permissions"), system: { kind: "absent" } },
    homeTenant: {
      request: homeOf(claim(sys.tenancy?.claimField)),
      system: sys.tenancy
        ? { kind: "member", member: systemSlots(user).sentFrom }
        : { kind: "absent" },
    },
    operatingTenant: { request: operating, system: operating },
    isSystem: { request: { kind: "flag", value: false }, system: { kind: "flag", value: true } },
    causedBy: { request: { kind: "absent" }, system: { kind: "member", member: "causedBy" } },
  };
  return PRINCIPAL_COPY_FIELDS.map((field) => ({ field, ...entries[field] }));
}

/** A claim `e` reads off the caller that a delivery run as the cause does not know:
 *  one the copy leaves out. */
export function claimOutsideCopy(
  e: ExprIR,
  sys: Pick<SystemIR, "user" | "tenancy">,
): string | undefined {
  const kept = new Set<string>(["isSystem", "operatingTenant", "causedBy"]);
  for (const { request } of principalCopy(sys) ?? [])
    if ("member" in request) kept.add(request.member);
  let found: string | undefined;
  walkExprDeep(e, (n) => {
    if (n.kind === "member" && n.receiver.kind === "ref" && n.receiver.refKind === "current-user")
      if (!kept.has(n.member)) found ??= n.member;
  });
  return found;
}

const lowerCamel = (name: string): string =>
  name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

const homeOf = (s: CopySource): CopySource => (s.kind === "member" ? { ...s, kind: "home" } : s);

/** Whether the system has tenants a frame can enter. */
export function copiesOperatingTenant(copy: readonly PrincipalCopyEntry[] | undefined): boolean {
  return copy?.some((e) => e.field === "operatingTenant" && e.request.kind === "member") ?? false;
}

/** Whether the copy names the caller's home tenant: a frame that works in
 *  another one then has to keep it. */
export function copiesHomeTenant(copy: readonly PrincipalCopyEntry[] | undefined): boolean {
  return copy?.some((e) => e.request.kind === "home") ?? false;
}

/** The fields of a cause's copy naming the tenant they worked in, the first one
 *  set.  A system principal that enters a tenant (`with currentTenant`) keeps its
 *  cause only when that is the tenant entered: otherwise the person would be
 *  named in the records of a tenant they never worked in.  A cause whose copy is
 *  unknown (an origin read off a channel envelope) stays behind too. */
export const CAUSE_WORKED_IN = [
  "operatingTenant",
  "homeTenant",
] as const satisfies readonly PrincipalCopyField[];

/** Fields of the copy that had another name, oldest rename first: a recorded
 *  database renames the key in the copies it stores
 *  (`src/system/caller-copy-renames.ts`). */
export const PRINCIPAL_COPY_RENAMES = [
  { from: "homeOrg", to: "homeTenant" },
] as const satisfies readonly { from: string; to: PrincipalCopyField }[];
