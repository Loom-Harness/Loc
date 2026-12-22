// Row rules leaving the aggregate (`src/ir/plan/row-ruled-events.ts`): the
// generated node stream pushes a row-ruled source's event as a notice — name
// and source id — and the model cannot read a payload field of it or fold it.
// The push is checked by RUNNING the generated `publishRealtime`.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModelUnchecked } from "../../_helpers/ir.js";

const model = (
  opts: { rule?: boolean; toast?: string; projection?: string; platform?: string } = {},
) => `
system Shop {
  roles { customer }
  user { id: string  tenantId: string  role: string  customerId: string }
  subdomain Core {
    tenancy using Org
    context Orgs has handlers {
      aggregate Org has crud { name: string }
      policy { write Org requires true }
    }
    context Sales has multitenancy, handlers {
      aggregate Quote is tenantOwned {
        customerId: string
        amount: int
        create() { }
        operation accept() { emit QuoteAccepted { quote: id, amount: amount } }
      }
      published event QuoteAccepted { quote: Quote id, amount: int }
      channel Live { carries: QuoteAccepted  delivery: broadcast  retention: ephemeral }
      policy {
        ${opts.rule === false ? "" : "allow local on Quote as q when currentUser.role == customer where q.customerId == currentUser.customerId"}
      }
      ${opts.projection ?? ""}
    }
  }
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  resource orgs { for: Orgs, kind: state, use: pg }
  api SalesApi has routes(of: Core)
  ui Web { on Sales.QuoteAccepted(e) { toast(${opts.toast ?? '"accepted"'}) } }
  deployable api {
    platform: ${opts.platform ?? "node"}
    contexts: [Sales, Orgs]
    dataSources: [st, orgs]
    serves: SalesApi
    port: 3000
    tenant: user.tenantId
    auth: required
  }
  deployable web { platform: web design: shadcn  targets: api  ui: Web  port: 3001 }
}`;

/** The frame the generated stream writes for `event`, run from the emitted
 *  `http/realtime.ts` (its SSE route cut off: the frame is the subject). */
async function pushed(source: string, event: Record<string, unknown>): Promise<unknown> {
  const files = await generateSystemFiles(source);
  const [, emitted] = [...files].find(([p]) => p.endsWith("/realtime.ts") && p.startsWith("api/"))!;
  const body = emitted
    .slice(0, emitted.indexOf("export function realtimeRoutes("))
    .replace(/^import .*$/gm, "")
    .replace("function publishRealtime", "function publishRealtimeInner");
  const js = ts.transpileModule(
    `const requestContext = () => ({ currentUser: { operatingOrg: "o1" } });
${body}
export function run(event: any): unknown {
  let out: unknown;
  const sub = (frame: any) => { out = JSON.parse(typeof realtimeWire === "function" ? realtimeWire(frame) : JSON.stringify(frame)); };
  subscribers.add(sub);
  roomFor("o1").add(sub);
  publishRealtimeInner(event);
  return out;
}`,
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const mod = await import(`data:text/javascript,${encodeURIComponent(js)}`);
  return mod.run(event);
}

const EVENT = { type: "QuoteAccepted", quote: "q1", amount: 500 };

describe("a row-ruled source's event in the browser", () => {
  it("arrives as its name and the source id", async () => {
    expect(await pushed(model(), EVENT)).toEqual({ type: "QuoteAccepted", quote: "q1" });
  });

  it("arrives whole when the source has no row rule", async () => {
    expect(await pushed(model({ rule: false }), EVENT)).toEqual(EVENT);
  });
});

describe("what the model may do with it", () => {
  const codes = async (src: string) =>
    validateLoomModel(
      await buildLoomModelUnchecked(src, "the refused shapes raise the codes under test"),
    )
      .filter((d) => d.severity === "error")
      .map((d) => d.code);

  it("refuses a listener reading a payload field", async () => {
    expect(await codes(model({ toast: '"q " + e.amount' }))).toContain(
      "loom.ui-listener-row-ruled-field",
    );
    expect(await codes(model())).not.toContain("loom.ui-listener-row-ruled-field");
    expect(await codes(model({ rule: false, toast: '"q " + e.amount' }))).not.toContain(
      "loom.ui-listener-row-ruled-field",
    );
  });

  it("refuses a folded projection over it", async () => {
    const projection = `projection Board keyed by quote {
        quote: Quote id
        total: int = 0
        on(e: QuoteAccepted) { total := e.amount }
      }`;
    expect(await codes(model({ projection }))).toContain("loom.projection-row-ruled-source");
    expect(await codes(model({ projection, rule: false }))).not.toContain(
      "loom.projection-row-ruled-source",
    );
  });

  it("is refused on a frozen backend", async () => {
    expect(await codes(model({ platform: "dotnet" }))).toContain("loom.target-frozen-unsupported");
  });
});
