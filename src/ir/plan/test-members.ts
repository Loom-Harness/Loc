// Whether a test's principal is a member (docs/target-language.md section 8:
// "In tests, `as { role: … }` seeds a membership with that role through the
// harness").
//
// Where the tenancy binds a membership, `currentUser.role` is the caller's
// membership row and not a claim.  A `test e2e` principal that names a `role`
// therefore holds two things: the claims its token carries, and an active
// membership with that role in the tenant its claims name.  The suite seats the
// member through a test hook before the block's next request; a backend serves
// the hook only under the test reset's opt-in, and only when a test needs it.
//
// A context `test` that names a `role` holds the same two things.  It runs in the
// project's own process, so it writes the membership itself, in its transaction.

import { PRINCIPAL_ROLE } from "../../util/principal.js";
import type { BoundedContextIR, FieldIR, SystemIR } from "../types/loom-ir.js";
import { type MembershipRolePlan, membershipRole } from "./membership-role.js";
import { e2ePrincipalsOfTest } from "./test-principal.js";

/** Some `test e2e` of the system seats a member. */
const seatsMembers = (sys: SystemIR): boolean =>
  sys.e2eTests.some(
    (t) =>
      t.kind === "api" &&
      e2ePrincipalsOfTest(t).some((p) => p.claims.some((c) => c.name === PRINCIPAL_ROLE)),
  ) && membershipRole(sys) !== undefined;

/** The hook is served where the memberships are. */
export function servesSeatMember(sys: SystemIR, hostedContextNames: readonly string[]): boolean {
  const plan = membershipRole(sys);
  return plan !== undefined && hostedContextNames.includes(plan.context.name) && seatsMembers(sys);
}

/** Some context `test` of `ctx` seats a member. */
export const contextTestsSeatMember = (
  sys: SystemIR,
  ctx: Pick<BoundedContextIR, "tests">,
): boolean =>
  membershipRole(sys) !== undefined &&
  ctx.tests.some((t) =>
    e2ePrincipalsOfTest(t).some((p) => p.claims.some((c) => c.name === PRINCIPAL_ROLE)),
  );

/** What a seated row holds in a column no membership fact fills. */
export type SeatFill = "now" | "user";

/** The host's own required columns with no default, each with what a seated row
 *  holds there, or the first one a test row cannot fill. */
export function seatFills(
  plan: MembershipRolePlan,
): { fills: readonly { field: string; fill: SeatFill }[] } | { unfillable: string } {
  const known = new Set<string>([
    "id",
    plan.userField,
    plan.roleField,
    plan.statusField,
    plan.tenantField,
    plan.bind.nameField,
    plan.bind.emailField,
  ]);
  const fills: { field: string; fill: SeatFill }[] = [];
  for (const f of plan.aggregate.fields) {
    if (known.has(f.name) || !isRequired(f)) continue;
    const fill = fillOf(f);
    if (!fill) return { unfillable: f.name };
    fills.push({ field: f.name, fill });
  }
  return { fills };
}

const isRequired = (f: FieldIR): boolean =>
  !f.optional && f.type.kind !== "optional" && f.type.kind !== "array" && f.default === undefined;

function fillOf(f: FieldIR): SeatFill | undefined {
  if (f.type.kind === "id") return f.type.targetName === "User" ? "user" : undefined;
  if (f.type.kind !== "primitive") return undefined;
  if (f.type.name === "datetime") return "now";
  if (f.type.name === "string") return "user";
  return undefined;
}
