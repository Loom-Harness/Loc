// Feliz "no JS-isms" guard — a cheap, docker-free catch for the class of bug
// where a walker primitive / expression rides the shared (JSX-shaped) engine and
// emits JavaScript spliced into F# that won't Fable-compile, such as
// `/* unresolved */ undefined.email` for `currentUser.<field>`.
//
// This test generates a BROAD Feliz app (a rich explicit-page app spanning the
// static primitives) and asserts the emitted `App.fs` contains none of the
// JS-leak signatures below — tokens that are valid JS but NEVER appear in valid
// F#.  It's a structural smoke, not a compile (the feliz-build CI leg proves
// compilation on the real examples).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

/** Tokens that are valid JavaScript but never valid F# — a match is a JS leak
 *  from the shared walker into the Feliz output. */
const JS_ISMS: ReadonlyArray<{ re: RegExp; why: string }> = [
  {
    re: /\bundefined\b/,
    why: "JS `undefined` (F# uses None / ()) — the walker's unresolved-ref fallback",
  },
  { re: /mutateAsync|\.mutate\(/, why: "React-query mutation (the shared emitAction React path)" },
  // A BARE hook is the JS leak; `React.useState` / `React.useEffect` is Feliz's
  // own (valid F#) hook API, which a `[<ReactComponent>]` child legitimately
  // calls — the `LoomRefLabel` reference-label child and the DataGrid child.
  {
    re: /(?<!React\.)\buse(State|Navigate|Params|Form|Session|Memo|Effect)\b/,
    why: "a React hook",
  },
  { re: /\/\*/, why: "a JS block comment (F# uses `(*`)" },
  { re: / => /, why: "a JS arrow (F# uses `->`)" },
  { re: /\$\{/, why: "a JS template-literal placeholder" },
];

async function appFs(source: string): Promise<string> {
  const files = await generateSystemFiles(source);
  return [...files.entries()].find(([p]) => p.endsWith("src/App.fs"))![1];
}

/** Assert `app` (an emitted App.fs) carries no JS-ism, reporting the first
 *  offending line + which signature matched for a readable failure. */
function expectNoJsIsms(app: string, label: string): void {
  const lines = app.split("\n");
  for (const { re, why } of JS_ISMS) {
    const idx = lines.findIndex((l) => re.test(l));
    if (idx >= 0) {
      throw new Error(
        `${label}: JS-ism leaked into the Feliz output (${why})\n  App.fs:${idx + 1}: ${lines[idx]!.trim()}`,
      );
    }
  }
  // Belt-and-suspenders: the whole thing should still compile-shape as F# —
  // a bare `undefined`/`=>` anywhere is a fail even if line-splitting missed it.
  for (const { re } of JS_ISMS) expect(app).not.toMatch(re);
}

// Table and For over rows held in page state (sorted, filtered and paged in the
// browser), a component with a record parameter (KeyValueRow, Card,
// Bold/Italic), the bound fields, and the inline display primitives.
const RICH = `
system Shop {
  api ShopApi has routes(of: Catalog)
  subdomain Catalog {
    context Cat has handlers {
      enum Status { active inactive }
      valueObject Line { name: string  price: money  status: Status }
      aggregate Product has crud {
        name:   string
        stock:  int
      }
    }
  }
  storage db { type: postgres }
  resource catState { for: Cat, kind: state, use: db }
  ui WebApp {
    component ProductCard(p: Product) {
      body: Stack {
        Heading { p.name, level: 1 },
        KeyValueRow { "Stock", Text { p.stock } },
        Card { p.name, Bold { "In stock" }, Italic { "maybe" } }
      }
    }
    page Products {
      route: "/"
      state { lines: Line[]  pageNum: int = 1  sortKey: string = ""  sortDir: string = "asc"  q: string = ""  open: bool = false  count: int = 0 }
      action toggle() { open := not open }
      body: Stack {
        Heading { "Products", level: 1 },
        Badge { "beta" },
        Divider { },
        Skeleton { },
        Alert { "Failed" },
        Field { "Filter", bind: q },
        NumberField { "Count", bind: count },
        Toggle { "Open", bind: open },
        For { each: lines, l => Text { l.name } },
        Table {
          Column { "Name", l => l.name, sortable: true },
          Column { "Line", l => Stack {
            Text { l.name },
            Money { l.price },
            EnumBadge { l.status },
            Button { "Open", to: "/p" }
          } },
          rows: lines, sortKey: sortKey, sortDir: sortDir, page: pageNum, pageSize: 3, filter: q },
        Modal { Text { "Editing" }, open: open, title: "Editing" },
        Button { "Toggle", onClick: toggle }
      }
    }
  }
  deployable api { platform: node contexts: [Cat] dataSources: [catState] serves: ShopApi port: 3000 }
  deployable web { platform: feliz design: corporate targets: api ui: WebApp port: 3005 }
}
`;

// An auth app that reads `currentUser.<claim>` in a body, which the read side of the
// gate resolves to a `model.CurrentUser` option-match.
const CURRENT_USER = `
system Shop {
  user { id: string  email: string }
  auth { provider: keycloak  enforcement: opt }
  api ShopApi has routes(of: Catalog)
  subdomain Catalog {
    context Cat has handlers {
      aggregate Product is optimisticallyConcurrent { name: string }
    }
  }
  storage db { type: postgres }
  resource catState { for: Cat, kind: state, use: db }
  ui WebApp {
    page Home {
      route: "/"
      body: Stack { Heading { "Hi", level: 1 }, Text { currentUser.email } }
    }
  }
  deployable api { platform: node contexts: [Cat] dataSources: [catState] serves: ShopApi port: 3000 auth: required }
  deployable web { platform: feliz design: corporate targets: api ui: WebApp port: 3005 auth: ui }
}
`;

describe("feliz output carries no JS-isms", () => {
  it("rich explicit-page app (Table row lambda / record component / inline primitives)", async () => {
    expectNoJsIsms(await appFs(RICH), "rich");
  });

  it("currentUser.<claim> in a body (the read-side auth gap)", async () => {
    const app = await appFs(CURRENT_USER);
    expectNoJsIsms(app, "currentUser");
    // The concrete resolution: an option-match against the decoded claims.
    expect(app).toContain(
      '(match model.CurrentUser with Some currentUser -> currentUser.Email | None -> "")',
    );
  });
});
