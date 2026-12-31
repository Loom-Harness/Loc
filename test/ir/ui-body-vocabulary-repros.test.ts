// The frontend-body throw sites of the fail-closed register, one case each
// from its repros
// (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/missions/M-T9.77-fail-closed-register.md).  Each `.ddd`
// reported `0 error(s)` and then crashed `ddd generate system`; now each is
// refused by a `loom.*` code at `ddd parse`, or (toast) generates.  The
// frontend × shape matrix around them is `ui-body-vocabulary-census.test.ts`.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { validate } from "../_helpers/versioned.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

/** Feliz and Flutter are their own platform; every other frontend is the ui's
 *  `framework:` on a `platform: web` host. */
const selfHosted = (frontend: string) => frontend === "feliz" || frontend === "flutter";
const hostOf = (frontend: string) => (selfHosted(frontend) ? frontend : "web");
const frameworkClause = (frontend: string) =>
  selfHosted(frontend) ? "" : `framework: ${frontend}\n    `;

/** A one-page ui on `frontend`, the page carrying `page` members. */
function onePage(frontend: string, page: string, repo = "", extraUi = ""): string {
  return bindUiApis(`
system S {
  subdomain M { context Sales has handlers {
    aggregate Thing has crud { name: string  qty: int }
    ${repo}
  } }
  api SApi has routes(of: M)
  ui WebApp {
    ${frameworkClause(frontend)}
    ${extraUi}
    page Home {
      route: "/"
      state { n: int = 0  s: string = ""  xs: int[] = []  b: bool = false }
      ${page}
    }
  }
  storage primary { type: postgres }
  resource salesState { for: Sales, kind: state, use: primary }
  deployable api { platform: node contexts: [Sales] resources: [salesState] serves: SApi port: 3000 }
  deployable web { platform: ${hostOf(frontend)}${designClauseFor(frontend)} targets: api ui: WebApp port: 3005 }
}`);
}

/** A `:id` page awaiting a union-returning op, on `frontend`. */
function awaitPage(frontend: string, action: string, store = ""): string {
  return bindUiApis(`
system Demo {
  subdomain S { context C has handlers {
    error OrderMissing { missingRef: string }
    aggregate Order has crud {
      customerId: string
      operation reserve(): Order or OrderMissing { fail OrderMissing { missingRef: customerId } }
    }
  } }
  api A has routes(of: S) { httpStatus OrderMissing -> 404 }
  ui Web {
    ${frameworkClause(frontend)}
    ${store}
    page Detail(id: Order id) {
      route: "/orders/:id"
      state { draftName: string = "" }
      action reserveNow() { ${action} }
      body: Stack { Button { "Reserve", onClick: reserveNow } }
    }
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api { platform: node contexts: [C] resources: [st] serves: A port: 3000 }
  deployable web { platform: ${hostOf(frontend)}${designClauseFor(frontend)} targets: api ui: Web port: 3001 }
}`);
}

const NESTED =
  'match await A.Order.reserve() { Order o => { match await A.Order.reserve() { Order p => { draftName := p.customerId } else => { draftName := "b" } } } else => { draftName := "u" } }';

const CASES: readonly {
  site: string;
  src: string;
  code: string;
  /** Other refusals the same source earns. */
  also?: string[];
}[] = [
  {
    site: "_walker/walker-core.ts#emitExpr$4",
    src: onePage("react", "body: Stack { Text { this.s } }"),
    code: "loom.ui-this-unbound",
  },
  {
    site: "_walker/walker-core.ts#unsupportedPageStmt",
    src: onePage(
      "react",
      'action bump() { other := 1 } body: Stack { Button { "Bump", onClick: bump } }',
    ),
    code: "loom.ui-assign-not-state",
  },
  {
    site: "feliz/fs-expr.ts#renderFsMethodCall",
    src: onePage(
      "feliz",
      'action say() { xs := xs.reverse() } body: Button { "go", onClick: say }',
    ),
    code: "loom.unknown-member",
  },
  {
    site: "feliz/fs-expr.ts#renderFsExpr$3",
    src: onePage(
      "feliz",
      'action say() { let f = x => { let y = x } } body: Button { "go", onClick: say }',
    ),
    code: "loom.ui-body-feature-unsupported",
  },
  {
    site: "feliz/fs-expr.ts#renderFsExpr$4",
    src: onePage("feliz", 'action say() { b := this.b } body: Button { "go", onClick: say }'),
    code: "loom.ui-this-unbound",
  },
  {
    site: "feliz/update-emit.ts#renderUpdateStmt$2",
    src: awaitPage("feliz", NESTED),
    code: "loom.ui-body-feature-unsupported",
    also: ["loom.ui-call-api-shaped"],
  },
  {
    site: "flutter/riverpod-emit.ts#renderNotifierStmt",
    src: awaitPage(
      "flutter",
      "Cart.b()",
      "store Cart { state { n: int = 0 } action a() { n := 1 } action b() { foo() } }",
    ),
    code: "loom.unresolved-action-ref",
  },
  {
    site: "flutter/riverpod-emit.ts#renderNotifierStmt$2",
    src: awaitPage("flutter", NESTED),
    code: "loom.ui-body-feature-unsupported",
    also: ["loom.ui-call-api-shaped"],
  },
];

describe("frontend-body register repros — each is refused at `ddd parse`", () => {
  for (const c of CASES) {
    it(`${c.site} → ${c.code}`, async () => {
      const report = await validate(c.src);
      const errors = report.diagnostics.filter((d) => d.severity === "error");
      expect(errors.map((d) => d.code)).toEqual([c.code, ...(c.also ?? [])]);
    });
  }

  it("feliz/update-emit.ts#renderUpdateStmt — `toast(…)` in an action now generates", async () => {
    const files = await generateSystemFiles(
      onePage("feliz", 'action say() { toast("hi") } body: Button { "go", onClick: say }'),
    );
    const app = [...files].find(([p]) => p.endsWith("App.fs"))?.[1] ?? "";
    expect(app).toContain('actionToast (string ("hi"))');
  });
});

describe("a ui reads a record as the api answers it", () => {
  const HIDDEN =
    'aggregate Vault has crud { name: string  internal code: string = ""  secret pin: string }';
  const read = (field: string) =>
    onePage(
      "react",
      "body: Stack { }",
      HIDDEN,
      `component Door(v: Vault) { body: Text { v.${field} } }`,
    );

  it.each(["code", "pin"])("refuses '%s', which no response carries", async (field) => {
    const errors = (await validate(read(field))).diagnostics.filter((d) => d.severity === "error");
    expect(errors.map((d) => d.code)).toEqual(["loom.unknown-member"]);
    expect(errors[0]?.message).toContain("'VaultResponse'");
  });

  it("reads a field the response carries", async () => {
    const errors = (await validate(read("name"))).diagnostics.filter((d) => d.severity === "error");
    expect(errors).toEqual([]);
  });
});
