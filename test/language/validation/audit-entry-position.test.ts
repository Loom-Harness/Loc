// `AuditEntry` — the record a history read answers — stands only as a
// queryHandler's `AuditEntry paged` or `AuditEntry[]` return, and only in a context that keeps a
// trail (a change-audited aggregate), where every backend emits the entry record.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { validate } from "../../_helpers/versioned.js";

const SRC = (
  audited: boolean,
  ret = "AuditEntry[]",
  body = "let h = Order.history(q.orderId)\n return h",
) =>
  bindUiApis(`
system S {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order ${audited ? "is changeAudited, " : ""}has crud {
        code: string
        operation rename(c: string) { code := c }
      }
      query OrderTrail { orderId: Order id }
      queryHandler OrderTrail(q: OrderTrail): ${ret} {
        ${audited ? body : "return []"}
      }
    }
  }
  api A has routes(of: Sales) { route GET "/orders/{orderId}/trail" send Ordering.OrderTrail }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable d { platform: node contexts: [Ordering] dataSources: [st] serves: A port: 4000 }
}`);

async function messages(src: string): Promise<{ code: string; message: string }[]> {
  return (await validate(src)).diagnostics
    .filter((d) => d.code === "loom.audit-entry-position")
    .map((d) => ({ code: d.code, message: d.message }));
}

describe("loom.audit-entry-position", () => {
  it("admits an AuditEntry[] return of the history read in an audited context", async () => {
    expect(await messages(SRC(true))).toEqual([]);
  });

  it("refuses the list where live backends alone serve it, naming the page as the fix", async () => {
    const unpaged = async (src: string) =>
      (await validate(src)).diagnostics.filter((d) => d.code === "loom.history-read-unpaged");
    const found = await unpaged(SRC(true));
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain("Declare it `: AuditEntry paged`");
    // A frozen backend serves the list; a ui of any framework over a live one changes nothing.
    expect(await unpaged(SRC(true).replace("platform: node", "platform: python"))).toEqual([]);
    const frozenUi = `ui Web { page Home { route: "/" body: Text { "x" } } }
  deployable web { platform: web design: mantine targets: d ui: Web port: 4001 }
}`;
    expect(await unpaged(SRC(true).replace(/\}$/, frozenUi))).toHaveLength(1);
  });

  it("admits an AuditEntry paged return, whose body is the read and its gates", async () => {
    const codes = async (src: string) =>
      (await validate(src)).diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
    expect(await codes(SRC(true, "AuditEntry paged"))).toEqual([]);
    expect(
      await codes(
        SRC(
          true,
          "AuditEntry paged",
          "let o = Order.get(q.orderId)\n let h = Order.history(q.orderId)\n return h",
        ),
      ),
    ).toContain("loom.paged-query-handler-shape");
  });

  it("refuses an optional, a list or a second carrier of the page", async () => {
    for (const ret of ["AuditEntry paged?", "AuditEntry paged[]"]) {
      const { diagnostics } = await validate(SRC(true, ret));
      expect(
        diagnostics.some((d) => d.severity === "error"),
        ret,
      ).toBe(true);
    }
  });

  it("refuses a paged history on a frozen backend", async () => {
    const src = SRC(true, "AuditEntry paged").replace("platform: node", "platform: python");
    const codes = (await validate(src)).diagnostics.map((d) => d.code);
    expect(codes).toContain("loom.target-frozen-unsupported");
  });

  it("refuses AuditEntry paged where nothing keeps a trail", async () => {
    expect(await messages(SRC(false, "AuditEntry paged"))).toHaveLength(1);
  });

  it("refuses an AuditEntry[] return in a context with no audited aggregate", async () => {
    const found = await messages(SRC(false));
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain("no aggregate in context 'Ordering' keeps a trail");
  });

  it("refuses a single AuditEntry return", async () => {
    const found = await messages(
      SRC(true, "AuditEntry", "let h = Order.history(q.orderId)\n return h"),
    );
    expect(found.some((d) => d.message.includes("answers a list"))).toBe(true);
  });
});
