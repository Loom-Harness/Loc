// The principal a generated test runs as.
//
// A domain unit test calls an operation that reads `currentUser` with no
// request around it, and a context-integration test binds an ambient principal
// for the repositories it drives.  Both run as ONE principal: the default
// identity, built from the system's `user { … }` block field by field, with a
// test's `as { … }` claims replacing the fields they name.  Every claim the
// block declares is present at its declared type, so an operation reading
// `currentUser.email` sees a string on every backend and a positional `User`
// record is constructed with all of its components.
//
// The default principal has FULL ACCESS, with typed deterministic values
// (D-GENERATED-TESTS): a fixed id (the `id` claim, a guid or an `X id`), the
// claim's own name for any other string claim, every permission the system's
// catalogue declares for the `permissions` claim (the catalogue's closure, so
// any `requires currentUser.permissions.contains(…)` passes), the claim's own
// name as the one element of any other string list, zero, `false`, the epoch,
// an enum's first member, and nothing for an optional claim.  A test about
// authorization states its principal with `as { … }`.  How each value is
// spelled is the test framework's leaf table
// (`src/generator/_test/principal-target.ts`).

import { PRINCIPAL_ROLE } from "../../util/principal.js";
import type {
  DeclaredSystemIR,
  EnumIR,
  FieldIR,
  SystemIR,
  TestPrincipalClaimIR,
  TestPrincipalIR,
  TestStmtIR,
  TypeIR,
} from "../types/loom-ir.js";
import { deployableView } from "../util/tenancy-view.js";
import { membershipRole } from "./membership-role.js";

/** The fixed identity the default principal carries. */
const TEST_PRINCIPAL_ID = "00000000-0000-0000-0000-000000000001";

/** The claim carrying the principal's permissions. */
const PERMISSIONS_CLAIM = "permissions";

/** What a test principal is built from: the system's `user { … }` fields and
 *  every permission its catalogue declares. */
export interface TestPrincipalShape {
  fields: readonly FieldIR[];
  permissions: readonly string[];
}

/** The shape of a system's test principal.  "All permissions" is the whole
 *  catalogue, every subdomain's `permissions { … }` block: holding every
 *  permission is holding the closure of every `implies`. */
export function testPrincipalShape(
  sys: Pick<SystemIR, "user" | "subdomains"> | undefined,
): TestPrincipalShape {
  return {
    fields: sys?.user?.fields ?? [],
    permissions: [
      ...new Set((sys?.subdomains ?? []).flatMap((m) => m.permissions.map((p) => p.runtimeString))),
    ].sort(),
  };
}
/** One claim value at its declared type. */
export type PrincipalValue =
  | { kind: "text"; value: string }
  | { kind: "guid"; value: string }
  | { kind: "id"; targetName: string; value: string }
  | { kind: "int" }
  /** `money` or `decimal`, which some languages spell as different types. */
  | { kind: "decimal"; money: boolean }
  /** `false` unless an `as { … }` claim sets it. */
  | { kind: "bool"; value?: true }
  /** The epoch, `1970-01-01T00:00:00Z`. */
  | { kind: "datetime" }
  /** The epoch day, `1970-01-01`. */
  | { kind: "date" }
  | { kind: "enum"; name: string; member: string }
  /** A list claim; `element` is the declared element type. */
  | { kind: "list"; element: TypeIR; values: PrincipalValue[] }
  /** An optional claim nothing sets, or a type with no default. */
  | { kind: "absent" };

export interface PrincipalClaim {
  /** The `user { … }` field. */
  field: FieldIR;
  value: PrincipalValue;
}

/** The principal a test runs as: every `user { … }` field, in declared order,
 *  at its default value or the value `overrides` gives it. */
export function testPrincipal(
  shape: TestPrincipalShape,
  overrides?: TestPrincipalIR,
  enums: readonly EnumIR[] = [],
): PrincipalClaim[] {
  return shape.fields.map((field) => {
    const claim = overrides?.claims.find((c) => c.name === field.name);
    const value =
      claim !== undefined
        ? claimValue(field.type, claim.value)
        : defaultValue(field, shape.permissions, enums);
    return { field, value };
  });
}

/** An `as { … }` claim at the field's type.  `loom.test-principal-claim-type`
 *  admits only a string, a guid or `X id` (a uuid string) and a string list. */
function claimValue(type: TypeIR, value: string | readonly string[] | boolean): PrincipalValue {
  const t = type.kind === "optional" ? type.inner : type;
  if (typeof value === "boolean") return value ? { kind: "bool", value: true } : { kind: "bool" };
  if (typeof value !== "string") {
    const element =
      t.kind === "array" ? t.element : ({ kind: "primitive", name: "string" } as const);
    return { kind: "list", element, values: value.map((v) => ({ kind: "text", value: v })) };
  }
  if (t.kind === "id") return { kind: "id", targetName: t.targetName, value };
  if (t.kind === "primitive" && t.name === "guid") return { kind: "guid", value };
  return { kind: "text", value };
}

function defaultValue(
  field: FieldIR,
  permissions: readonly string[],
  enums: readonly EnumIR[],
): PrincipalValue {
  if (field.optional || field.type.kind === "optional") return { kind: "absent" };
  const t = field.type;
  if (field.name === "id" && t.kind === "primitive" && t.name === "string") {
    return { kind: "text", value: TEST_PRINCIPAL_ID };
  }
  if (t.kind === "array" && t.element.kind === "primitive" && t.element.name === "string") {
    const values = field.name === PERMISSIONS_CLAIM ? permissions : [field.name];
    return {
      kind: "list",
      element: t.element,
      values: values.map((value) => ({ kind: "text", value })),
    };
  }
  return typeDefault(field.name, t, enums);
}

function typeDefault(name: string, t: TypeIR, enums: readonly EnumIR[]): PrincipalValue {
  switch (t.kind) {
    case "primitive":
      switch (t.name) {
        case "guid":
          return { kind: "guid", value: TEST_PRINCIPAL_ID };
        case "int":
        case "long":
          return { kind: "int" };
        case "decimal":
        case "money":
          return { kind: "decimal", money: t.name === "money" };
        case "bool":
          return { kind: "bool" };
        case "datetime":
          return { kind: "datetime" };
        case "date":
          return { kind: "date" };
        case "string":
          return { kind: "text", value: name };
        default:
          return { kind: "absent" };
      }
    case "id":
      return { kind: "id", targetName: t.targetName, value: TEST_PRINCIPAL_ID };
    case "array":
      return { kind: "list", element: t.element, values: [] };
    case "enum": {
      const member = enums.find((e) => e.name === t.name)?.values[0];
      return member === undefined ? { kind: "absent" } : { kind: "enum", name: t.name, member };
    }
    default:
      return { kind: "absent" };
  }
}

/** A principal as the claim object a token carries, keyed by `user` field: the
 *  default identity with the `as { … }` claims over it.  An absent claim is
 *  left out. */
export function principalClaimObject(claims: readonly PrincipalClaim[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of claims) {
    const v = principalJson(c.value);
    if (v !== undefined) out[c.field.name] = v;
  }
  return out;
}

function principalJson(v: PrincipalValue): unknown {
  switch (v.kind) {
    case "text":
    case "guid":
    case "id":
      return v.value;
    case "int":
    case "decimal":
      return 0;
    case "bool":
      return v.value === true;
    case "datetime":
      return "1970-01-01T00:00:00Z";
    case "date":
      return "1970-01-01";
    case "enum":
      return v.member;
    case "list":
      return v.values.map(principalJson).filter((x) => x !== undefined);
    case "absent":
      return undefined;
  }
}

/** Key order of an `as { … }` principal's claims: code-unit order, the order
 *  the generated suite sorts them in at run time. */
function byClaimName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The identity of an `as { … }` principal: its claims as JSON, keys in
 *  code-unit order.  The generated e2e suite computes the same string from its
 *  block's claims to look up the token minted for them. */
export function e2ePrincipalKey(p: TestPrincipalIR): string {
  const sorted = [...p.claims].sort((a, b) => byClaimName(a.name, b.name));
  return JSON.stringify(Object.fromEntries(sorted.map((c) => [c.name, c.value])));
}

/** A test's head clause, then every `as { … }` body line, in source order. */
function e2ePrincipalsOfTest(t: {
  principal?: TestPrincipalIR;
  statements: readonly TestStmtIR[];
}): TestPrincipalIR[] {
  const out: TestPrincipalIR[] = t.principal ? [t.principal] : [];
  for (const s of t.statements) if (s.kind === "principal") out.push(s.principal);
  return out;
}

/** The `role` a principal is seated with, where roles are memberships. */
export function memberRoleOf(sys: SystemIR, p: TestPrincipalIR): TestPrincipalClaimIR | undefined {
  if (!membershipRole(sys)) return undefined;
  return p.claims.find((c) => c.name === PRINCIPAL_ROLE);
}

/** The principal as its token carries it: without the role a membership gives. */
export function tokenPrincipal(sys: SystemIR, p: TestPrincipalIR): TestPrincipalIR {
  return memberRoleOf(sys, p)
    ? { ...p, claims: p.claims.filter((c) => c.name !== PRINCIPAL_ROLE) }
    : p;
}

/** Every distinct principal the system's backend `test e2e` blocks declare,
 *  by `e2ePrincipalKey`, in first-use order.  `ddd conform --suite` mints one
 *  token for each. */
export function e2ePrincipals(sys: SystemIR): Map<string, TestPrincipalIR> {
  const out = new Map<string, TestPrincipalIR>();
  for (const t of sys.e2eTests) {
    if (t.kind !== "api") continue;
    for (const declared of e2ePrincipalsOfTest(t)) {
      const p = tokenPrincipal(sys, declared);
      const key = e2ePrincipalKey(p);
      if (!out.has(key)) out.set(key, p);
    }
  }
  return out;
}

/** `e2ePrincipals` of every tenancy the declared system has: each test's callers
 *  as the deployable it runs against sees them. */
export function declaredE2ePrincipals(sys: DeclaredSystemIR): Map<string, TestPrincipalIR> {
  return new Map(sys.deployables.flatMap((d) => [...e2ePrincipals(deployableView(sys, d))]));
}

export { e2ePrincipalsOfTest };
