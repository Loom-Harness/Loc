// `loom.cross-tenant-event-raised` admits one more raiser: the tenancy
// registry's `create`, which founds a tenant.  Every other tenant request or
// reaction that raises a `crossTenant` event stays refused.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const RAISED = "loom.cross-tenant-event-raised";

const system = (org: string, rest = ""): string => `
system S {
  user { id: string  tenantId: string  role: string }
  tenancy by user.tenantId of Org
  subdomain M {
    context C {
      ${org}
      event Founded crossTenant { org: Org id }
      ${rest}
      policy { write Org requires currentUser.role == "admin" }
    }
  }
}`;

async function raised(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === RAISED)
    .map((d) => d.source ?? "");
}

describe("who may raise a `crossTenant` event", () => {
  it("admits the tenancy registry's create", async () => {
    const org =
      "aggregate Org { name: string  create(name: string) { name := name  emit Founded { org: id } } }";
    expect(await raised(system(org))).toEqual([]);
  });

  it("refuses an operation of the tenancy registry", async () => {
    const org = `aggregate Org {
        name: string
        create(name: string) { name := name }
        operation rename(to: string) { name := to  emit Founded { org: id } }
      }`;
    expect(await raised(system(org))).toEqual(["C/Org.rename"]);
  });

  it("still refuses the create of a plain tenant-owned aggregate", async () => {
    const rest = `aggregate Note with tenantOwned {
        text: string
        create(text: string) { text := text  emit Founded { org: id } }
      }`;
    // `id` here is a Note id, so the emit is also ill-typed; the check under
    // test reads the raise, not the field types.
    const org = "aggregate Org { name: string  create(name: string) { name := name } }";
    expect(await raised(system(org, rest))).toEqual(["C/Note.create"]);
  });
});
