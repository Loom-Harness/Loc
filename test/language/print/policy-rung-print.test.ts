// Printer arm for the `crossTenant` rung (`allow crossTenant on X when …`):
// it round-trips through parse → print → re-parse with its fields intact, next
// to the anchored `allow crossTenant … as x where …` row rule it shares a
// head with.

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
  tenancy by user.tenantId of Org
  subdomain D { context C {
    aggregate Org with crudish { name: string }
    aggregate Doc with tenantOwned, crudish { title: string }
    policy {
      allow crossTenant on Doc when currentUser.role == admin
      allow crossTenant read on Doc as d where d.title == currentUser.tenantId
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

describe("crossTenant rung printer", () => {
  it("round-trips the rung beside the anchored row rule", async () => {
    const { model } = await parseString(SRC, { validate: false });
    const printed = printStructural(model.members.find(isSystem)!);
    expect(printed).toContain("allow crossTenant on Doc when currentUser.role == admin");
    expect(parseErrorsOf(printed)).toEqual([]);
    const { model: reparsed } = await parseString(printed, { validate: false });
    const [rung, row] = rules(reparsed);
    expect([rung?.crossTenant, rung?.binding, rung?.when !== undefined]).toEqual([
      true,
      undefined,
      true,
    ]);
    expect([row?.crossTenant, row?.binding, row?.verb]).toEqual([true, "d", "read"]);
  });
});
