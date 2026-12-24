// String tier by necessity: the History section only shows once an audited row
// has been written and read back through the backend; the corpus legs do not
// drive that page, and the failure is a rendered `[object Object]`, which no
// compile tier sees.
//
// The history endpoint serves `actor` as an object (`{ id, kind, name, … }`)
// and a `provenanced` field's change as `{ value, lineage }`.  The Timeline must
// print the actor's name / email / id and the change's value — never
// `String(<object>)`.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system Clinic {
  subdomain Care {
    context Patients has handlers {
      aggregate Patient is changeAudited, optimisticallyConcurrent {
        fullName: string
        riskScore: int provenanced
        create() { }
        operation rescore(score: int) { riskScore := score }
      }
    }
  }
  api CareApi has routes(of: Care)
  storage db { type: postgres }
  resource st { for: Patients, kind: state, use: db }
  ui Web has scaffold(subdomains: [Care], api: [CareApi]) { api Care: CareApi }
  deployable api { platform: node contexts: [Patients] dataSources: [st] serves: CareApi port: 3000 }
  deployable web { platform: web design: "shadcn@v4" targets: api ui: Web { Care: api } port: 3001 }
}
`;

describe("React Timeline entries", () => {
  it("labels the actor and unwraps changed values instead of stringifying objects", async () => {
    const files = await generateSystemFiles(withPlurals(SRC));
    const detail = [...files].find(([p]) => p.endsWith("pages/patients/detail.tsx"))?.[1];
    expect(detail).toBeDefined();
    expect(detail).not.toMatch(/\{String\(\w+\.actor\)\}/);
    expect(detail).not.toMatch(/<dd>\{String\(\w+\.before \?\? "—"\)\}/);
    expect(detail).toContain("(item.actor as Record<string, unknown>).name");
    expect(detail).toContain("(c.before as { value: unknown }).value");
  });
});
