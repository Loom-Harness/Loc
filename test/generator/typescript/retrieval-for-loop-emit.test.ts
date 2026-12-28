// Hono emission for the workflow `for` loop + `Repo.run` (PR3-B): the
// loop renders a `for…of` over the run-method result.

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";
import { workflowText } from "../../_helpers/node-layout.js";

const SRC = `
  context Sales {
    aggregate Customer {
      active: bool
      region: string
      name: string
      operation deactivate() { active := false }
    }
    criterion InRegion(rgn: string) of Customer = region == rgn
    retrieval ByRegion(rgn: string) of Customer { where InRegion(rgn) sort: [name asc] }

    workflow deactivateRegion {
      create(rgn: string) {
      let matched = Customer.all(ByRegion(rgn), page: { offset: 0, limit: 100 })
      for c in matched {
        send DeactivateCustomer { id: c.id }
      }
    }
    }
  }
`;

describe("typescript generator — workflow for-loop + Repo.run", () => {
  it("renders Repo.run as the run method call with a page argument", async () => {
    const wf = workflowText(await generateBackendFiles(SRC, "node"));
    expect(wf).toMatch(
      /const matched = await \w+\.findByRegion\(rgn, \{ offset: 0, limit: 100 \}\);/,
    );
  });

  it("renders the loop as for…of, sending once per row", async () => {
    const wf = workflowText(await generateBackendFiles(SRC, "node"));
    expect(wf).toMatch(
      /for \(const c of matched\) \{[^}]*dispatchDeactivateCustomer\(work, \{ id: c\.id/,
    );
  });
});
