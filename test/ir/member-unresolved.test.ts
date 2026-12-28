import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { validate } from "../_helpers/versioned.js";

// `loom.member-unresolved` — the IR backstop for an invented member the
// language layer never typed (`src/ir/validate/checks/member-resolution-checks.ts`).
//
// Before it, every model below was `0 error(s), 0 warning(s)` and node emitted
// `(…)[0].nope` into domain/task.ts. The receivers are typed `unknown` by the
// language layer (a `let` bound from a list literal / a collection-op result),
// so the AST member check stood down.  Since the single typing pass (M-T5.47)
// the language layer types those receivers too, so the AST check refuses them
// and the backstop, which speaks only for a model nothing else refuses, stays
// silent: one mistake is one error.

const wrap = (ops: string): string =>
  bindUiApis(`
system Tasks {
  subdomain P {
    context T has handlers {
      valueObject Addr { street: string }
      aggregate Task has crud {
        title: string
        addr: Addr
        addrs: Addr[]
${ops}
      }
    }
  }
  api TA has routes(of: P)
  storage primary { type: postgres }
  resource st { for: T, kind: state, use: primary }
  deployable api { platform: node contexts: [T] dataSources: [st] serves: TA port: 4000 }
}
`);

async function codes(src: string): Promise<{ code?: string; message: string }[]> {
  const r = await validate(src);
  return r.diagnostics.filter((d) => d.severity === "error");
}

describe("loom.member-unresolved", () => {
  it("refuses an invented member on a let-bound list element", async () => {
    const errs = await codes(
      wrap(`
        operation probe() {
          let xs = [this.addr]
          title := xs.first().nope
        }`),
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.unknown-member"]);
    expect(errs[0]?.message).toContain("'nope' is not a member of 'Addr'");
  });

  it("refuses an invented member read through a second let", async () => {
    const errs = await codes(
      wrap(`
        operation probe() {
          let xs = [this.addr, this.addr]
          let a = xs.first()
          title := a.nope
        }`),
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.unknown-member"]);
  });

  it("accepts the declared member through the same receivers", async () => {
    const errs = await codes(
      wrap(`
        operation probe() {
          let xs = [this.addr]
          title := xs.first().street
        }
        operation probe2() {
          let m = this.addrs.map(x => x)
          title := m.first().street
        }`),
    );
    expect(errs).toEqual([]);
  });

  it("does not double-report what the AST validator already refuses", async () => {
    const errs = await codes(
      wrap(`
        derived d: string = this.addr.nope`),
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.unknown-member"]);
  });

  it("refuses a typo'd page-body field read off a QueryView row", async () => {
    const src = `
system X {
  subdomain S { context C has handlers {
    aggregate Order is optimisticallyConcurrent, has crud { total: int  derived display: string = "x" }
  } }
  api OrderApi has routes(of: S)
  ui Web has pages(of: [OrderApi]), home {
    framework: react
    page Bad(id: Order id) {
      route: "/bad/:id"
      body: QueryView { of: OrderApi.Order.byId(id), single: true,
        loading: Loader { }, empty: Empty { "none" },
        data: o => Stack { KeyValueRow { "Total", o.totl } } }
    }
  }
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], dataSources: [r], serves: OrderApi, port: 3000 }
  deployable web { platform: web design: shadcn, targets: api, ui: Web { OrderApi: api }, port: 3001 }
}
`;
    const errs = await codes(src);
    const typo = errs.filter((e) => e.message.includes("'totl'"));
    expect(typo.map((e) => e.code)).toEqual(["loom.unknown-member"]);
  });
});
