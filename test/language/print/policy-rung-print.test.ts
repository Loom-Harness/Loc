// Printer arm for the registry rung (`allow [write] on X when …`): it
// round-trips through parse → print → re-parse with its fields intact, next to
// the share rule (`allow read on X as x where …`) it shares a head with, and
// the removed `crossTenant` word prints back so its refusal survives an unfold.

import { describe, expect, it } from "vitest";
import {
  isPolicyDecl,
  isSubdomain,
  isSystem,
  type Model,
} from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { parseErrorsOf, parseString } from "../../_helpers/parse.js";

const SRC = `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain D { tenancy using Org context C {
    aggregate Org is optimisticallyConcurrent, has crud { name: string }
    aggregate Doc is tenantOwned, optimisticallyConcurrent has crud { title: string }
    policy {
      allow write on Org when currentUser.role == admin
      allow read on Doc as d where d.title == currentUser.tenantId
      allow crossTenant on Doc when currentUser.role == admin
    }
    policy { write Org requires currentUser.role == admin }
  }}
}
`;

function rules(model: Model) {
  const sys = model.members.find(isSystem)!;
  const ctx = sys.members.filter(isSubdomain)[0]!.contexts[0]!;
  return ctx.members.filter(isPolicyDecl).flatMap((p) => p.rules);
}

describe("registry rung printer", () => {
  it("round-trips the rung beside the share rule and the removed word", async () => {
    const { model } = await parseString(SRC, { validate: false });
    const printed = printStructural(model.members.find(isSystem)!);
    expect(printed).toContain("allow write on Org when currentUser.role == admin");
    expect(printed).toContain("allow crossTenant on Doc when currentUser.role == admin");
    expect(parseErrorsOf(printed)).toEqual([]);
    const { model: reparsed } = await parseString(printed, { validate: false });
    const [rung, row, removed] = rules(reparsed);
    expect([rung?.crossTenant, rung?.verb, rung?.binding, rung?.when !== undefined]).toEqual([
      false,
      "write",
      undefined,
      true,
    ]);
    expect([row?.crossTenant, row?.binding, row?.verb]).toEqual([false, "d", "read"]);
    expect([removed?.crossTenant, removed?.binding]).toEqual([true, undefined]);
  });
});
