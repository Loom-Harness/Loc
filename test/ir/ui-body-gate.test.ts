// Bucket V / F1, F2 — page/component body shapes the walker renders as a
// silent-wrong placeholder.
//
//   F1 — `Action(<inst>.<op>)` against a parameterized operation renders
//        `mutateAsync({})`, silently dropping the params; use OperationForm.
//   F2 — a method-call whose receiver doesn't resolve to a binding renders
//        a `/* TODO: method-call … */ undefined` sentinel.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";

async function errorsWithCode(source: string, code: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error" && d.code === code)
    .map((d) => d.message);
}

// ---------------------------------------------------------------------------
// F1 — Action against a parameterized operation.
// ---------------------------------------------------------------------------

const actionSys = (op: string) => `
  system S {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order {
          customerId: string
          ${op}
        }
      }
    }
    api SalesApi has routes(of: Sales)
    ui WebApp {
      component OrderPanel(order: Order) {
        body: Toolbar { Action { order.confirm } }
      }
    }
    deployable api { platform: node, contexts: [Sales], serves: SalesApi, port: 3000 }
    deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
  }
`;

describe("Action operation parameters (F1)", () => {
  it("rejects an Action targeting an operation that takes parameters", async () => {
    const errs = await errorsWithCode(
      actionSys("operation confirm(reason: string) { }"),
      "loom.action-op-has-params",
    );
    expect(errs.some((m) => /OperationForm/.test(m) && /confirm/.test(m))).toBe(true);
  });

  it("admits an Action targeting a parameterless operation", async () => {
    const errs = await errorsWithCode(
      actionSys("operation confirm() { }"),
      "loom.action-op-has-params",
    );
    expect(errs).toEqual([]);
  });

  it("rejects a write on a record parameter that may hold none, also inside a null check", async () => {
    const code = "loom.page-record-optional";
    const system = actionSys("operation confirm() { }  operation rename(n: string) { }");
    const withBody = (type: string, body: string): string =>
      system
        .replace("order: Order)", `order: ${type})`)
        .replace("Toolbar { Action { order.confirm } }", body);
    const guarded = 'Stack { order != null ? Stack { Action { order.confirm } } : Text { "-" } }';
    for (const body of [guarded, "Toolbar { OperationForm { order.rename } }"]) {
      const errs = await errorsWithCode(withBody("Order?", body), code);
      expect(errs, body).toHaveLength(1);
      expect(errs[0]).toContain("component C(order: Order)");
      expect(await errorsWithCode(withBody("Order", body), code), body).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// F2 — method-call against an unresolved receiver.
// ---------------------------------------------------------------------------

const methodCallSys = (body: string) =>
  bindUiApis(`
  system S {
    subdomain M { context C { } }
    ui WebApp {
      page X {
        route: "/x"
        state { draft: int = 0 }
        body: Button { "Sync", onClick: e => { ${body} } }
      }
    }
    deployable api { platform: node, contexts: [C], port: 3000, serves: none
}
    deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
  }
`);

describe("method-call receiver resolution (F2)", () => {
  it("rejects a method call whose receiver does not resolve to any binding", async () => {
    const errs = await errorsWithCode(
      methodCallSys("Orders.create(draft)"),
      "loom.method-call-unresolved-receiver",
    );
    expect(errs.some((m) => /unresolved receiver 'Orders'/.test(m))).toBe(true);
  });

  it("admits a method call rooted at a declared api handle", async () => {
    const src = `
      system S {
        subdomain Sales {
          context Sales has handlers {
            aggregate Order is optimisticallyConcurrent { customerId: string }
          }
        }
        api SalesApi has routes(of: Sales)
        ui WebApp {
          page X {
            route: "/x"
            body: Button { "Go", onClick: e => { SalesApi.Order.findAll() } }
          }
        }
        deployable api { platform: node, contexts: [Sales], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: mantine, targets: api, port: 3001, ui: WebApp { SalesApi: api } }
      }
    `;
    // Guard against vacuous pass: the `ui:` compose-binding must be the LAST
    // deployable clause (its grammar rule has no trailing `,?`), otherwise the
    // source parse-errors, the body is dropped, and F2 trivially sees nothing.
    const { doc } = await parseString(src, { validate: false });
    const parseErrs = (doc.parseResult.parserErrors ?? []).map((e) => e.message);
    expect(parseErrs, `source must parse: ${parseErrs.join("; ")}`).toEqual([]);
    const errs = await errorsWithCode(src, "loom.method-call-unresolved-receiver");
    expect(errs).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// F2 behind an api handle — the handle is a valid root, so the member read off
// it has to name something.  `SalesApi.ArchiveMatching.mutate(…)` would otherwise be
// read as an aggregate call and import a client module no generator writes.
// ---------------------------------------------------------------------------

const handleCallSys = (handler: string, action: string) =>
  bindUiApis(`
  system S {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order has crud { title: string }
        workflow ArchiveMatching { create(prefix: string) { send CreateOrder { title: prefix } } }
      }
    }
    api SalesApi has routes(of: Sales)
    ui WebApp {
      page X {
        route: "/x"
        ${action}
        body: Button { "Archive", onClick: ${handler} }
      }
    }
    deployable api { platform: node, contexts: [Sales], serves: SalesApi, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
  }
`);

describe("member read off an api handle (F2)", () => {
  const code = "loom.method-call-unresolved-receiver";
  const inline = (call: string) => handleCallSys(`e => { ${call}.mutate({ prefix: "a" }) }`, "");
  const named = (call: string) =>
    handleCallSys("go", `action go() { ${call}.mutate({ prefix: "a" }) }`);

  it("rejects a workflow read straight off the handle, naming the spelling", async () => {
    for (const src of [inline("SalesApi.ArchiveMatching"), named("SalesApi.ArchiveMatching")]) {
      const errs = await errorsWithCode(src, code);
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain("SalesApi.workflows.ArchiveMatching.mutate(…)");
    }
  });

  it("rejects a member that names nothing", async () => {
    for (const call of ["SalesApi.Ordr", "SalesApi.workflows.Nope"]) {
      expect(await errorsWithCode(inline(call), code)).toHaveLength(1);
    }
  });

  it("admits the workflows namespace and an aggregate", async () => {
    for (const call of ["SalesApi.workflows.ArchiveMatching", "SalesApi.Order.create"]) {
      expect(await errorsWithCode(inline(call), code)).toEqual([]);
    }
  });
});
