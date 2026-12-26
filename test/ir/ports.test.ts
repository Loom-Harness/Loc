// Ports (target-language.md §10): a `port` lowers to `ctx.ports`, a call with
// the port as receiver lowers to `callKind: "port-op"` with its resolved
// `portRef`, and the plan answers which ports a body uses and whether each
// call is a read or an effect.  The rules around them: a port effect in a
// query handler is an error, a dropped `T or E` is `loom.unhandled-result`, a
// port is refused on a frozen target, and a hosted port with no adapter is
// `loom.port-unbound`.  Absence-style claims about the compiler's own output
// (IR shape, diagnostics) — no generated code runs here.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { bodyPorts, outsideCallClass } from "../../src/ir/plan/index.js";
import type { ExprIR } from "../../src/ir/types/loom-ir.js";
import { walkWorkflowStmtExprsDeep } from "../../src/ir/util/walk.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { isAdapter, isPortDecl } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

const sys = (members: string, platform = "node") => `
system S {
  subdomain D { context Billing has handlers {
    error CardDeclined { reason: string }
    payload ChargeRef { ref: string }
    aggregate Invoice has crud { email: string }
    port PaymentGateway {
      effect charge(token: string, amount: int): ChargeRef or CardDeclined
      read quote(amount: int): int
    }
    ${members}
  } }
  api A has routes(of: D) { route POST "/pay/{token}" send Billing.Pay }
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [Billing], dataSources: [st], serves: A, port: 4000 }
}`;

const PAY = `command Pay { token: string }  commandHandler Pay(cmd: Pay): string {
      let r = PaymentGateway.charge(token: cmd.token, amount: PaymentGateway.quote(amount: 5))
      return match r {
        ChargeRef c => c.ref,
        CardDeclined d => d.reason
      }
    }`;

async function lowered(src: string) {
  const { model } = await parseString(src, { validate: false });
  return enrichLoomModel(lowerModel(model));
}
const codes = async (src: string) => validateLoomModel(await lowered(src)).map((d) => d.code);

describe("ports", () => {
  it("lowers the port and a call on it", async () => {
    const m = await lowered(sys(PAY));
    const ctx = m.systems[0]!.subdomains[0]!.contexts[0]!;
    expect(ctx.ports).toEqual([
      expect.objectContaining({
        name: "PaymentGateway",
        operations: [
          expect.objectContaining({ name: "charge", kind: "effect" }),
          expect.objectContaining({ name: "quote", kind: "read" }),
        ],
      }),
    ]);
    const h = ctx.commandHandlers.find((x) => x.name === "Pay")!;
    expect(bodyPorts(h.statements)).toEqual([
      { context: "Billing", port: "PaymentGateway", op: "charge", kind: "effect" },
      { context: "Billing", port: "PaymentGateway", op: "quote", kind: "read" },
    ]);
    const calls: ExprIR[] = [];
    for (const st of h.statements)
      walkWorkflowStmtExprsDeep(st, (e) => {
        if (outsideCallClass(e)) calls.push(e);
      });
    expect(calls.map((e) => outsideCallClass(e))).toEqual([
      { kind: "effect", via: "port", label: "PaymentGateway.charge(…)" },
      { kind: "read", via: "port", label: "PaymentGateway.quote(…)" },
    ]);
  });

  it("refuses a hosted port with no adapter, and nothing else in a well-formed body", async () => {
    const errs = (await codes(sys(PAY))).filter((c) => c?.startsWith("loom.port"));
    expect(errs).toEqual(["loom.port-unbound"]);
  });

  it("binds one adapter per hosted port, and refuses every other binding", async () => {
    const bound = (adapters: string, extra = "") =>
      sys(PAY)
        .replace("deployable d {", `${extra}\n  deployable d {`)
        .replace("dataSources: [st],", `dataSources: [st], adapters: [${adapters}],`);
    const one = "adapter Stripe(apiKey: string secret, region: string?) for Billing.PaymentGateway";
    const adapterCodes = async (src: string) =>
      (await codes(src)).filter((c) => /^loom\.(port|adapter)-/.test(c ?? ""));
    expect(await adapterCodes(bound("Stripe", one))).toEqual([]);
    expect(
      await adapterCodes(
        bound("Stripe, Other", `${one}\n  adapter Other for Billing.PaymentGateway`),
      ),
    ).toEqual(["loom.port-ambiguous"]);
    expect(
      await adapterCodes(
        bound("Stripe", "adapter Stripe(limits: int[]) for Billing.PaymentGateway"),
      ),
    ).toEqual(["loom.adapter-setting-type"]);
    expect(
      await adapterCodes(bound("Stripe", "adapter Stripe for Billing.PaymentGateway { use: pg }")),
    ).toEqual(["loom.adapter-use-not-rest"]);
  });

  it("refuses a port effect in a query handler, not a port read", async () => {
    const effect = await codes(
      sys(`query Peek { token: string }  queryHandler Peek(q: Peek): string {
        let r = PaymentGateway.charge(token: q.token, amount: 1)
        return match r { ChargeRef c => c.ref, CardDeclined d => d.reason }
      }`),
    );
    expect(effect).toContain("loom.effect-in-query");
    const read = await codes(
      sys(
        `query Peek { token: string }  queryHandler Peek(q: Peek): int { return PaymentGateway.quote(amount: 1) }`,
      ),
    );
    expect(read).not.toContain("loom.effect-in-query");
  });

  it("refuses a port on a frozen target", async () => {
    expect(await codes(sys(PAY, "java"))).toContain("loom.target-frozen-unsupported");
  });

  it("refuses a dropped `T or E` port result", async () => {
    const { errors } = await parseString(
      sys(`command Pay { token: string }  commandHandler Pay(cmd: Pay): string {
        PaymentGateway.charge(token: cmd.token, amount: 1)
        return "x"
      }`),
    );
    expect(errors.join("\n")).toContain(
      "'PaymentGateway.charge(…)' returns 'ChargeRef or CardDeclined'",
    );
  });

  it("refuses a kind other than read or effect", async () => {
    const { errors } = await parseString(sys("").replace("read quote(", "fetch quote("));
    expect(errors.join("\n")).toContain("port operation 'quote' is marked 'fetch'");
  });

  it("prints the port as written", async () => {
    const { model } = await parseString(sys(PAY), { validate: false });
    const port = AstUtils.streamAllContents(model).find(isPortDecl)!;
    expect(printStructural(port)).toBe(
      [
        "port PaymentGateway {",
        "  effect charge(token: string, amount: int): ChargeRef or CardDeclined",
        "  read quote(amount: int): int",
        "}",
      ].join("\n"),
    );
  });

  // Deploy wiring no booted tier reads: the compose file and the chart carry
  // each adapter setting under its derived name, a `secret` one as a Secret.
  it("lists each adapter setting in compose and the chart", async () => {
    const src = sys(PAY)
      .replace(
        "deployable d {",
        "adapter StripeGateway(apiKey: string secret, region: string?) for Billing.PaymentGateway\n  deployable d {",
      )
      .replace("dataSources: [st],", "dataSources: [st], adapters: [StripeGateway],");
    const files = await generateSystemFiles(src, { emitKubernetes: true });
    const compose = files.get("docker-compose.yml")!;
    expect(compose).toContain("STRIPE_GATEWAY_API_KEY: ${STRIPE_GATEWAY_API_KEY}");
    expect(compose).toContain("STRIPE_GATEWAY_REGION: ${STRIPE_GATEWAY_REGION:-}");
    expect(files.get("helm/templates/secret.yaml")).toContain("d-stripe-gateway-api-key");
  });

  it("prints an adapter as written", async () => {
    const src = sys(PAY).replace(
      "deployable d {",
      "adapter StripeGateway(apiKey: string secret, region: string?) for Billing.PaymentGateway { use: pg }\n  deployable d {",
    );
    const { model } = await parseString(src, { validate: false });
    const adapter = AstUtils.streamAllContents(model).find(isAdapter)!;
    expect(printStructural(adapter)).toBe(
      "adapter StripeGateway(apiKey: string secret, region: string?) for Billing.PaymentGateway { use: pg }",
    );
  });
});
