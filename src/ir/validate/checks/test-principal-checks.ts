// -------------------------------------------------------------------------
// The `as { … }` test principal — the claim map a context integration `test`
// or a `test e2e` block runs as.  The AST validator has already narrowed every
// value to a string literal or a list of string literals and refused a clause
// on any other test; this leaf checks the claims against the system's
// `user { … }` block, which may be declared in another file:
//
//   - a clause on a system with no `user` block has nothing to bind;
//   - every claim names a declared user field;
//   - where roles are memberships, `role` is not a claim: it names a role of
//     the catalogue, and the suite seats the person as a member with it;
//   - the value's shape matches the field's type: a string for a `string`,
//     `guid` or `<Agg> id` claim (a UUID for the latter two), a list of
//     strings for a `string[]` claim.  Other claim types are not settable.
//
// A `test e2e` principal is a token minted for exactly its claims.  A `ui`
// (Playwright) block is refused: the browser session is signed in once, not per
// block.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { PRINCIPAL_ROLE } from "../../../util/principal.js";
import { isIdText } from "../../../util/uuid-wire.js";
import { type MembershipRolePlan, membershipRole } from "../../plan/membership-role.js";
import { seatFills } from "../../plan/test-members.js";
import { e2ePrincipalsOfTest } from "../../plan/test-principal.js";
import type {
  DeclaredSystemIR,
  DeployableIR,
  FieldIR,
  LoomModel,
  SystemIR,
  TestPrincipalClaimIR,
  TestPrincipalIR,
  UserIR,
} from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { catalogueRoleNames } from "../../util/role-names.js";
import { deployableView } from "../../util/tenancy-view.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The value shape a claim of this field type takes, or undefined when a test
 *  principal cannot set it. */
function principalClaimShape(f: FieldIR): "string" | "uuid" | "stringList" | "bool" | undefined {
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  if (t.kind === "primitive" && t.name === "string") return "string";
  if (t.kind === "primitive" && t.name === "bool") return "bool";
  if (t.kind === "primitive" && t.name === "guid") return "uuid";
  if (t.kind === "id") return "uuid";
  if (t.kind === "array" && t.element.kind === "primitive" && t.element.name === "string") {
    return "stringList";
  }
  return undefined;
}

/** `e2e`: the claims are a `test e2e`'s, sent as JSON; a context integration
 *  test spells them in the target's language. */
function checkClaims(
  principal: TestPrincipalIR,
  user: UserIR | undefined,
  source: string,
  diags: LoomDiagnostic[],
  e2e: boolean,
  members?: DeployableTenancy,
): void {
  if (!user) {
    diags.push({
      severity: "error",
      code: "loom.test-principal-no-user",
      source,
      origin: principal.origin,
      message: diagMessage("loom.test-principal-no-user", { test: source }),
    });
    return;
  }
  for (const claim of principal.claims) {
    const field = user.fields.find((f) => f.name === claim.name);
    const at = { source, origin: claim.origin ?? principal.origin };
    if (members && claim.name === PRINCIPAL_ROLE) {
      checkMemberRole(principal, claim, members, at, diags);
      continue;
    }
    if (!field) {
      diags.push({
        severity: "error",
        code: "loom.test-principal-unknown-claim",
        ...at,
        message: diagMessage("loom.test-principal-unknown-claim", {
          name: claim.name,
          fields: user.fields.map((f) => f.name).join(", "),
        }),
      });
      continue;
    }
    const shape = principalClaimShape(field);
    const isList = Array.isArray(claim.value);
    const isText = typeof claim.value === "string";
    const ok =
      shape === "stringList"
        ? isList
        : shape === "string"
          ? isText
          : shape === "uuid"
            ? isText && isIdText(claim.value as string)
            : shape === "bool"
              ? // A `test e2e` sends a bool claim as JSON; a context
                // integration test spells its principal per target.
                e2e && typeof claim.value === "boolean"
              : false;
    if (!ok) {
      diags.push({
        severity: "error",
        code: "loom.test-principal-claim-type",
        ...at,
        message: diagMessage("loom.test-principal-claim-type", {
          name: claim.name,
          shape: shape === "bool" ? "bool, in a `test e2e` only" : (shape ?? "unsettable"),
        }),
      });
    }
  }
}

/** A tenancy whose roles are memberships, as the block's target sees it. */
interface DeployableTenancy {
  readonly sys: SystemIR;
  readonly plan: MembershipRolePlan;
  /** The deployable a context `test` runs in. */
  readonly host?: DeployableIR;
}

/** `as { role: clerk }` where roles are memberships: the suite seats the person
 *  in the tenant, so the clause names a role of the catalogue, the person and
 *  the tenant, and the member aggregate has no column a test row cannot fill. */
function checkMemberRole(
  principal: TestPrincipalIR,
  claim: TestPrincipalClaimIR,
  { sys, plan }: DeployableTenancy,
  at: Pick<LoomDiagnostic, "source" | "origin">,
  diags: LoomDiagnostic[],
): void {
  const roles = catalogueRoleNames(sys);
  if (typeof claim.value !== "string" || !roles.includes(claim.value)) {
    diags.push({
      severity: "error",
      code: "loom.role-unknown",
      ...at,
      message: diagMessage("loom.role-unknown", {
        name: String(claim.value),
        known: `The roles are: ${roles.join(", ")}.`,
      }),
    });
  }
  const missing = ["id", sys.tenancy!.claimField].filter(
    (name) => !principal.claims.some((c) => c.name === name),
  );
  const seat = seatFills(plan);
  if (missing.length > 0) {
    diags.push({
      severity: "error",
      code: "loom.e2e-principal-member",
      ...at,
      message: diagMessage("loom.e2e-principal-member", {
        missing: missing.join(", "),
        aggregate: plan.aggregate.name,
      }),
    });
  } else if ("unfillable" in seat) {
    diags.push({
      severity: "error",
      code: "loom.e2e-principal-member",
      ...at,
      message: diagMessage("loom.e2e-principal-member#field", {
        field: seat.unfillable,
        aggregate: plan.aggregate.name,
      }),
    });
  }
}

function membersOf(sys: DeclaredSystemIR, deployable: string): DeployableTenancy | undefined {
  const target = sys.deployables.find((d) => d.name === deployable);
  if (!target) return undefined;
  const view = deployableView(sys, target);
  const plan = membershipRole(view);
  return plan && { sys: view, plan };
}

/** Every context integration test's principal, against the user block of the
 *  system hosting its context (none for a context outside every system). */
export function validateTestPrincipals(loom: LoomModel, diags: LoomDiagnostic[]): void {
  const userOf = new Map<string, UserIR | undefined>();
  const hostsOf = new Map<string, DeployableTenancy[]>();
  for (const sys of loom.systems) {
    for (const sd of sys.subdomains) for (const c of sd.contexts) userOf.set(c.name, sys.user);
    for (const d of sys.deployables) {
      const tenancy = membersOf(sys, d.name);
      if (!tenancy) continue;
      for (const c of d.contextNames)
        hostsOf.set(c, [...(hostsOf.get(c) ?? []), { ...tenancy, host: d }]);
    }
  }
  for (const c of allContexts(loom)) {
    for (const t of c.tests) {
      for (const p of e2ePrincipalsOfTest(t)) {
        const source = `${c.name}/${t.name}`;
        const hosts = hostsOf.get(c.name) ?? [];
        checkClaims(p, userOf.get(c.name), source, diags, false, hosts[0]);
        const role = p.claims.find((claim) => claim.name === PRINCIPAL_ROLE);
        // The test writes the membership itself, so its project holds the table.
        const apart = hosts.find((h) => !h.host?.contextNames.includes(h.plan.context.name));
        if (role && apart)
          diags.push({
            severity: "error",
            code: "loom.e2e-principal-member",
            source,
            origin: role.origin ?? p.origin,
            message: diagMessage("loom.e2e-principal-member#hosted", {
              deployable: apart.host!.name,
              aggregate: apart.plan.aggregate.name,
            }),
          });
      }
    }
  }
  for (const sys of loom.systems) validateE2EPrincipals(sys, diags);
}

function validateE2EPrincipals(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  // A fullstack block lowers once per kind; report each block once.
  const seen = new Set<string>();
  for (const t of sys.e2eTests) {
    const principals = e2ePrincipalsOfTest(t);
    const first = principals[0];
    if (!first) continue;
    const source = `${sys.name}/${t.name}`;
    if (t.kind === "ui") {
      diags.push({
        severity: "error",
        code: "loom.e2e-principal-ui",
        source,
        origin: first.origin,
        message: diagMessage("loom.e2e-principal-ui", { test: t.name }),
      });
      continue;
    }
    if (seen.has(source)) continue;
    seen.add(source);
    if (sys.user && !sys.auth) {
      diags.push({
        severity: "error",
        code: "loom.e2e-principal-without-auth",
        source,
        origin: first.origin,
        message: diagMessage("loom.e2e-principal-without-auth", { test: t.name, system: sys.name }),
      });
      continue;
    }
    const members = membersOf(sys, t.deployableName);
    for (const p of principals) checkClaims(p, sys.user, source, diags, true, members);
  }
}
