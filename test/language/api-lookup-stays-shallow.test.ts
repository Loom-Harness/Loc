// "Which apis does this ui see" and "which subdomain does this api cover" are
// asked once per dotted call by scoping and the link checks.  An api and a
// subdomain are members of the system or of the file, so answering must not
// enter a declaration's body: walking every page for every call made the
// validation of a large project quadratic.

import { expect, it } from "vitest";
import { apiCoveredSubdomain } from "../../src/language/api-subdomain.js";
import type { Api, System, Ui } from "../../src/language/generated/ast.js";
import { apisInScope } from "../../src/language/ui-apis.js";
import { parseString } from "../_helpers/parse.js";

const SOURCE = `system Shop {
  subdomain Catalog {
    context Products {
      aggregate Product is optimisticallyConcurrent { sku: string }
    }
  }
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
    }
  }
  api SalesApi has routes(of: Sales)
  ui Web { page Home { route: "/" body: Heading { "Home", level: 1 } } }
}
`;

/** Make any read of `node`'s members fail. */
function seal(node: { members: unknown }): void {
  Object.defineProperty(node, "members", {
    enumerable: true,
    get: () => {
      throw new Error("the lookup entered a declaration's body");
    },
  });
}

it("finds the apis and the covered subdomain without entering any body", async () => {
  const { model } = await parseString(SOURCE);
  const system = model.members.find((m): m is System => m.$type === "System")!;
  const ui = system.members.find((m): m is Ui => m.$type === "Ui")!;
  const api = system.members.find((m): m is Api => m.$type === "Api")!;
  const subdomains = system.members.filter((m) => m.$type === "Subdomain");
  seal(ui);
  for (const subdomain of subdomains) {
    for (const member of subdomain.contexts[0]!.members) {
      if (member.$type === "Aggregate") seal(member);
    }
  }

  expect(apisInScope(ui).map((a) => a.name)).toEqual(["SalesApi"]);
  expect(apiCoveredSubdomain(api)).toBe(subdomains[1]);
});
