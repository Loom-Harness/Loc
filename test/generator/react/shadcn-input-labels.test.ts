// String-tier by necessity: the accessible-name association is a DOM fact no
// compile tier sees, and the corpus e2e legs run no axe pass.  The standalone
// input primitives render `<Label>` as a sibling of the control, which leaves
// the control without a programmatic name (axe `label`, `button-name`); the
// control must sit INSIDE its Label so the name is implicit.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Orders with scaffoldHandlers {
      aggregate Order { code: string  create() { } }
      repository Orders for Order {}
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  storage primarySql { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primarySql }
  ui WebApp {
    api Sales: SalesApi
    page P {
      route: "/"
      state { name: string = ""  age: int = 1  secret: string = ""  bio: string = ""  enabled: bool = true  kind: string = "a" }
      body: Stack {
        Field { "Name", bind: name },
        NumberField { "Age", bind: age },
        PasswordField { "Secret", bind: secret },
        MultilineField { "Bio", bind: bio },
        Toggle { "Enabled", bind: enabled },
        SelectField { "Kind", bind: kind, options: ["a", "b"] }
      }
    }
  }
  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
  deployable web { platform: web design: "shadcn@v4" targets: api ui: WebApp { Sales: api } port: 3000 }
}
`;

describe("shadcn v4 standalone input primitives name their control", () => {
  it("wraps each control in its Label", async () => {
    const page = (await generateSystemFiles(SRC)).get("web/src/pages/p.tsx")!;
    const wrapped = (label: string, control: string) =>
      new RegExp(`<Label[^>]*>\\{t\\([^)]*"${label}"\\)\\}${control}`);
    expect(page).toMatch(wrapped("Name", "<Input value"));
    expect(page).toMatch(wrapped("Age", '<Input type="number"'));
    expect(page).toMatch(wrapped("Secret", '<Input type="password"'));
    expect(page).toMatch(wrapped("Bio", "<Textarea "));
    expect(page).toMatch(wrapped("Kind", "<Select "));
    expect(page).toMatch(/<Label[^>]*><Switch .*?\/>\{t\([^)]*"Enabled"\)\}<\/Label>/);
  });
});
