// A client-side gate reads `currentUser.isSystem` as `false` on every target: a
// browser user is never the system principal (D-REACTOR-SYSTEM-PRINCIPAL), so
// the session user has no such claim.  The rule is `gateReadsSystemPrincipal`
// (`src/generator/_frontend/gate-expr.ts`); the JS gate renderer, the Feliz and
// Flutter gate spellings and the LiveView expression renderer each ask it.  A
// target that reads the claim as a field breaks: Feliz's `CurrentUser` record
// and Flutter's `CurrentUser` class have no `IsSystem` / `isSystem` (a compile
// error), and LiveView's session map has no `:is_system` (a `KeyError`).
//
// An absence claim (no generated page reads the claim), so it is a string
// check; a compile of every frontend is the slow-tier witness.  Non-vacuity:
// the gated page reaches each UI project, and on React the gated operation of
// a scaffolded detail page does too.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

interface Target {
  name: string;
  ui: string;
  deployables: string;
  /** The ui project's path prefix in the generated tree. */
  prefix: string;
  /** Text of the gated thing, when it is not the gated page's. */
  witness?: RegExp;
}

/** A page only the system principal opens. */
const GATED =
  'page Jobs { route: "/jobs" requires currentUser.isSystem body: Text { "Nightly jobs" } }';

const API =
  "deployable api { platform: node  contexts: [Sales]  dataSources: [st]  serves: SalesApi  port: 3000  auth: required }";

const web = (framework: string): Target => ({
  name: framework,
  ui: `ui Web { framework: ${framework} ${GATED} }`,
  deployables: `${API}\n  deployable web { platform: web${designClauseFor(framework)}  targets: api  ui: Web  port: 3001  auth: ui }`,
  prefix: "web/",
});

const own = (platform: string): Target => ({
  name: platform,
  ui: `ui Web { ${GATED} }`,
  deployables: `${API}\n  deployable web { platform: ${platform}${designClauseFor(platform)}  targets: api  ui: Web  port: 3001  auth: ui }`,
  prefix: "web/",
});

const TARGETS: Target[] = [
  web("react"),
  {
    ...web("react"),
    name: "react, a gated operation",
    ui: "ui Web has pages(of: [SalesApi]), home { framework: react }",
    witness: /expire/i,
  },
  web("vue"),
  web("svelte"),
  web("angular"),
  own("feliz"),
  own("flutter"),
  {
    name: "phoenixLiveView",
    ui: `ui Web { ${GATED} }`,
    deployables:
      "deployable api { platform: elixir design: coreComponents  contexts: [Sales]  dataSources: [st]  serves: SalesApi  ui: Web  port: 3000  auth: required }",
    prefix: "api/lib/api_web/live/",
  },
];

const model = (t: Target) =>
  bindUiApis(`
system Freight {
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    context Sales has handlers {
      aggregate Quote has crud {
        status: string
        operation expire() requires currentUser.isSystem { status := "Expired" }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  ${t.ui}
  storage primary { type: postgres }
  resource st { for: Sales, kind: state, use: primary }
  ${t.deployables}
}
`);

/** A read of the system-principal claim in any of the targets' spellings. */
const READS_CLAIM = /\b(?:isSystem|IsSystem|is_system)\b/;

describe("a client gate reads `currentUser.isSystem` as false on every target", () => {
  it.each(TARGETS.map((t) => [t.name, t] as const))(
    "%s: no generated ui file reads the system-principal claim",
    async (_name, t) => {
      const files = await generateSystemFiles(model(t));
      const ui = [...files].filter(([p]) => p.startsWith(t.prefix));
      const reads = ui.filter(([, src]) => READS_CLAIM.test(src)).map(([p]) => p);
      expect(reads, `${t.name}: ui files reading the claim`).toEqual([]);
      const witness = t.witness ?? /Nightly jobs/;
      const reached = ui.filter(([p, src]) => !p.endsWith(".json") && witness.test(src));
      expect(reached.length, `${t.name}: what is gated reaches the ui`).toBeGreaterThan(0);
    },
    120_000,
  );
});
