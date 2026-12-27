// ---------------------------------------------------------------------------
// `loom.unresolved-page-ref` — the last silent-drop door in a page body (A17).
//
// A bare name in a rendered slot resolves at emit time against the route
// params, the `state { }` fields, the `derived` bindings, an enclosing lambda's
// parameter, a `<Store>.<field>` read, or a `let`.  Anything else lowers to
// `refKind: "unknown"` and the walker emits a COMMENT in its place
// (`walker-core.ts` — `{/* ref: nosuchthing */}` on React/Vue/Svelte/Angular,
// `Html.none` on Feliz, `SizedBox.shrink()` on Flutter).
//
// So `Text { nosuchthing }` passed phases ④ AND ⑦ and shipped a page with the
// content gone, on all six frontends.  The CALL spelling of the same typo
// (`Text { Nosuchthing(x) }`) has been gated since `loom.unknown-page-element`;
// the REF spelling was gated nowhere.  This closes the last entry point of the
// #2554/#2567/#2568 silent-drop class.
//
// The gate reads every expression a ui holds.  `Status.Open` and `A.Thing.all`
// root at an `unknown` ref BY DESIGN (an enum name, an api handle), and a slot
// like `of:` names a declaration, so those positions are left alone; a name
// another check reports is reported once.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.unresolved-page-ref";

const wrap = (uiBody: string) =>
  bindUiApis(`
system Demo {
  subdomain S {
    context C has handlers {
      enum Status { Open, Closed }
      aggregate Customer { name: string  status: Status
        operation rename(to: string) { name := to }
      }
    }
  }
  api A has routes(of: S)
  ui Web {
    framework: react
    ${uiBody}
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 3000 }
  deployable web { platform: web design: mantine  targets: api  port: 3001  ui: Web }
}`);

async function diagnostics(uiBody: string) {
  const { model, errors } = await parseString(wrap(uiBody));
  if (errors.length) throw new Error(`unexpected parse/validation errors:\n${errors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

const codes = async (uiBody: string): Promise<string[]> =>
  (await diagnostics(uiBody)).map((d) => d.code ?? "");

describe("loom.unresolved-page-ref — the gate", () => {
  it("flags a bare unresolved ref in a text slot", async () => {
    expect(await codes(`page X { route: "/x"  body: Text { nosuchthing } }`)).toContain(CODE);
  });

  it("flags it however deeply nested — inside a Card inside a Stack", async () => {
    expect(
      await codes(`page X { route: "/x"  body: Stack { Card { "T", Text { nosuchthing } } } }`),
    ).toContain(CODE);
  });

  it("flags it inside a compound expression a rendered slot interpolates", async () => {
    // The slot renders the whole ternary; the unresolved name is one operand
    // deep, which is still `/* unresolved */ undefined` in the emitted code.
    expect(
      await codes(`page X { route: "/x"  body: Text { nosuchthing ? "yes" : "no" } }`),
    ).toContain(CODE);
  });

  it("flags it in a COMPONENT body too — a component has the same resolution set", async () => {
    expect(
      await codes(`
        component Panel(title: string) { body: Stack { Text { title }, Text { nosuchthing } } }
        page X { route: "/x"  body: Panel("Hi") }
      `),
    ).toContain(CODE);
  });

  it("is an error, names the host, and names the ref", async () => {
    const d = (await diagnostics(`page X { route: "/x"  body: Text { nosuchthing } }`)).find(
      (x) => x.code === CODE,
    );
    expect(d?.severity).toBe("error");
    // The host lives in `source` (the CLI prints `${code} ${source}: …`), so
    // the message must not repeat it — see F2-FFE-9.
    expect(d?.source).toBe("page 'X'");
    expect(d?.message).toMatch(/nosuchthing/);
  });

  // The gate's first cut scanned `positionalArgsOf(e)` only, so the identical
  // defect in a NAMED argument passed clean — including the `undefined`-emitting
  // form (`<MoneyValue value={ /* unresolved: x */ undefined } />`, a guaranteed
  // TypeError that also fails `tsc --noEmit` / `svelte-check` / `vue-tsc`).
  // Named args are how authors spell value slots, so this was the common half.
  it("flags an unresolved ref in a NAMED argument, not just a positional", async () => {
    expect(await codes(`page X { route: "/x"  body: Text { value: nosuchthing } }`)).toContain(
      CODE,
    );
  });

  it("flags the `undefined`-emitting named-arg form on a value primitive", async () => {
    expect(await codes(`page X { route: "/x"  body: Money { value: alsomissing } }`)).toContain(
      CODE,
    );
  });

  it("flags a named arg nested in a compound expression", async () => {
    expect(
      await codes(`page X { route: "/x"  body: Text { value: nosuchthing ? "y" : "n" } }`),
    ).toContain(CODE);
  });

  it("reports ONE diagnostic per name, however often the page repeats the typo", async () => {
    const hits = (
      await diagnostics(
        `page X { route: "/x"  body: Stack { Text { nosuchthing }, Text { nosuchthing } } }`,
      )
    ).filter((d) => d.code === CODE);
    expect(hits).toHaveLength(1);
  });
});

describe("loom.unresolved-page-ref — what it must NOT flag", () => {
  it("POSITIVE CONTROL: a route parameter resolves", async () => {
    expect(
      await codes(`page X(kind: string) { route: "/x/:kind"  body: Text { kind } }`),
    ).not.toContain(CODE);
  });

  it("POSITIVE CONTROL: a `state` field and a `derived` binding resolve", async () => {
    expect(
      await codes(`
        page X {
          route: "/x"
          state { n: string = "a" }
          derived d: string = n
          body: Stack { Text { n }, Text { d } }
        }
      `),
    ).not.toContain(CODE);
  });

  it("POSITIVE CONTROL: a lambda-bound name inside a QueryView data arm resolves", async () => {
    expect(
      await codes(`
        page X {
          route: "/x"
          body: QueryView {
            of: A.Customer.all,
            loading: Skeleton { },
            error: Alert { "e" },
            empty: Empty { "none" },
            data: rows => Stack { Text { "rows" } }
          }
        }
      `),
    ).not.toContain(CODE);
  });

  it("POSITIVE CONTROL: an enum-name RECEIVER is not a rendered ref", async () => {
    // `Status` lowers to `refKind: "unknown"` by design — it is the receiver of
    // a member walk, not a value the slot reads.  A check that flagged it would
    // reject a shipped shape, which is why the walk stops at receivers.
    expect(await codes(`page X { route: "/x"  body: Text { Status.Open } }`)).not.toContain(CODE);
  });

  it("POSITIVE CONTROL: an api HANDLE receiver is not a rendered ref either", async () => {
    expect(
      await codes(`
        page X {
          route: "/x"
          body: QueryView {
            of: A.Customer.all,
            loading: Skeleton { },
            error: Alert { "e" },
            empty: Empty { "none" },
            data: rows => Text { "ok" }
          }
        }
      `),
    ).not.toContain(CODE);
  });

  it("POSITIVE CONTROL: a NAMED receiver-rooted arg is still not a rendered ref", async () => {
    // `of:` is a named arg whose value roots at an api handle — widening the
    // scan from positionals to every arg must not start flagging it.
    expect(
      await codes(`
        page X {
          route: "/x"
          body: QueryView {
            of: A.Customer.all,
            loading: Skeleton { },
            error: Alert { "e" },
            empty: Empty { "none" },
            data: rows => Text { value: rows }
          }
        }
      `),
    ).not.toContain(CODE);
  });

  it("POSITIVE CONTROL: a STRUCTURAL named slot is not a value read", async () => {
    // `of:` names a DECLARATION.  It lowers to `refKind: "unknown"` like every
    // other bare name, but the walker resolves it against the model, not the
    // page's value scope — every scaffolded page in the corpus spells it, so
    // flagging it would reject shipped output.
    expect(
      await codes(`
        page X {
          route: "/x"
          body: CreateForm { of: Customer, submitLabel: "Save" }
        }
      `),
    ).not.toContain(CODE);
  });

  it("POSITIVE CONTROL: `op:` naming an OPERATION is structural too", async () => {
    // The shape the angular walker fixtures ship (`OperationForm { of: Order,
    // op: addNote }`).  An operation name is a declaration, not a value.
    expect(
      await codes(`
        page X {
          route: "/x"
          body: OperationForm { of: Customer, op: rename }
        }
      `),
    ).not.toContain(CODE);
  });

  it("POSITIVE CONTROL: a resolved name in a named arg raises nothing", async () => {
    expect(
      await codes(`page X(kind: string) { route: "/x/:kind"  body: Text { value: kind } }`),
    ).not.toContain(CODE);
  });

  it("a page with no unresolved names raises nothing", async () => {
    expect(await codes(`page X { route: "/x"  body: Stack { Text { "a" } } }`)).not.toContain(CODE);
  });
});

const rows = (child: string) => `
  page X { route: "/x"
    body: QueryView { of: A.Customer.all, data: rows => ${child} } }`;
const table = (args: string) => `
  component List(xs: Customer[]) { body: Table { rows: xs, ${args} } }
  page X { route: "/x"  body: Text { "a" } }`;
const page = (body: string, members = "") => `
  page X { route: "/x"
    state { s: string = ""  b: bool = false }
    ${members}
    body: ${body} }`;

/** One misspelled name (`zzz`) in each kind of place a ui reads a name. */
const EVERYWHERE: Readonly<Record<string, string>> = {
  "a Column's cell": table('Column { "N", o => zzz }'),
  "an operand in a Column's cell": table('Column { "N", o => o.name == zzz ? "a" : "b" }'),
  "a DataGrid's cell": rows('DataGrid { rows: rows, Column { "N", o => zzz } }'),
  "a Table's rows": page('Table { rows: zzz, Column { "N", o => "a" } }'),
  "a Table's key": table('key: r => zzz, Column { "N", o => o.name }'),
  "a For's collection": page('For { each: zzz, r => Text { "a" } }'),
  "a For's item": rows("For { each: rows, r => zzz }"),
  "a match condition": page('match { zzz => Text { "a" } else => Text { "b" } }'),
  "a match arm": page('Text { match { b => zzz else => "b" } }'),
  "a method's argument": page('Text { s.replace("a", zzz) }'),
  "a read's argument": page(
    "QueryView { of: A.Customer.byId(zzz), single: true, data: c => Text { c.name } }",
  ),
  "a permission query": page('Text { can zzz.rename(to: "a") ? "a" : "b" }'),
  "a list element": page("For { each: [zzz], r => Text { r } }"),
  "a member's receiver": page("Text { zzz.name }"),
  "a link's target": page('Anchor { "a", to: zzz }'),
  "a button's disabled": page(
    'Button { "a", onClick: go, disabled: zzz }',
    'action go() { s := "" }',
  ),
  "a component's argument": `component Panel(t: string) { body: Text { t } } ${page("Panel { t: zzz }")}`,
  "a derived": page("Text { d }", "derived d: string = zzz"),
  "a page title": page('Text { "a" }', "title: zzz"),
  "an action's assignment": page('Button { "a", onClick: go }', "action go() { s := zzz }"),
  "an action's let": page('Button { "a", onClick: go }', "action go() { let k = zzz  s := k }"),
  "a handler's argument": page(
    'Button { "a", onClick: set(zzz) }',
    "action set(v: string) { s := v }",
  ),
  "a frame": `frame: Frame { footer: Text { zzz } } ${page('Text { "a" }')}`,
  "a store's action": `store St { state { k: string = "" } action set() { k := zzz } } ${page('Text { "a" }')}`,
};

describe("loom.unresolved-page-ref — wherever a ui reads a name", () => {
  for (const [place, src] of Object.entries(EVERYWHERE)) {
    it(`flags ${place}, once`, async () => {
      const hits = (await diagnostics(src)).filter((d) => d.code === CODE);
      expect(hits.map((d) => d.message.includes("`zzz`"))).toEqual([true]);
    });
  }

  /** The same places with names that resolve. */
  const FINE: Readonly<Record<string, string>> = {
    "an enum value in a cell": table('Column { "N", o => o.status == Open ? "a" : "b" }'),
    "a page in an action's navigate": page(
      'Button { "a", onClick: go }',
      "action go() { navigate(X) }",
    ),
    "a declaration read through its context's name": page(
      "For { each: C.Customer.all, r => Text { r.name } }",
    ),
    "a let and an action parameter": `store St { state { k: string = "" } action set(v: string) { let w = v  k := w } } ${page("Text { St.k }")}`,
    "a route parameter in a read": `
      page X(id: Customer id) { route: "/x/:id"
        body: QueryView { of: A.Customer.byId(id), single: true, data: c => Text { c.name } } }`,
  };
  for (const [place, src] of Object.entries(FINE)) {
    it(`leaves ${place} alone`, async () => {
      expect(await codes(src)).not.toContain(CODE);
    });
  }

  /** A name another check reports: that one error, and not this one too. */
  const OWNED: Readonly<Record<string, readonly [string, string]>> = {
    "a handler slot": [page('Button { "a", onClick: zzz }'), "loom.unresolved-action-ref"],
    "an api's missing probe": [
      page('Text { can A.nope(id: "a") ? "a" : "b" }'),
      "loom.api-call-unrouted-probe",
    ],
    "a bind": [page('Field { "a", bind: zzz }'), "loom.page-primitive-arg-form"],
    "a closed vocabulary": [
      page('Button { "a", onClick: go, variant: zzz }', 'action go() { s := "" }'),
      "loom.page-primitive-unknown-arg-value",
    ],
    "a method's receiver": [page("Text { zzz.trim() }"), "loom.method-call-unresolved-receiver"],
    "a read's handle": [
      page('QueryView { of: zzz.Customer.all, data: c => Text { "a" } }'),
      "loom.ui-read-unresolved",
    ],
  };
  for (const [place, [src, owner]] of Object.entries(OWNED)) {
    it(`leaves ${place} to ${owner}`, async () => {
      const found = await codes(src);
      expect(found).toContain(owner);
      expect(found).not.toContain(CODE);
    });
  }
});
