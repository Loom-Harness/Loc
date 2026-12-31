// Import hygiene of two domain modules: a value object or an enum that only an
// EXPRESSION names is imported from the module that declares it.  String-tier
// because the failure is a missing import, which `tsc` reports and no booted
// run gets as far as observing; the corpus models all name such a type in a
// field or signature too.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
valueObject Shared { n: int }
system S {
  user { id: guid }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context C has handlers {
      enum Tier { Gold, Silver }
      valueObject Quote { n: int  derived twice: int = Shared { n: 2 }.n }
      aggregate Beta has crud {
        q: Quote
        stamped tier: Tier?
        stamp onCreate { tier := Gold }
      }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node auth: required contexts: [C] resources: [st] serves: none port: 3000 }
}
`;

describe("a domain type only an expression names", () => {
  it("is imported where it is used", async () => {
    const files = await generateSystemFiles(SRC);
    const at = (end: string): string => [...files].find(([p]) => p.endsWith(end))![1];
    expect(at("/c/value-objects.ts")).toContain(
      'import { Shared } from "../kernel/value-objects";',
    );
    expect(at("/platform/audit-stamp.ts")).toContain(
      'import { Tier } from "../host/value-objects";',
    );
  });
});
