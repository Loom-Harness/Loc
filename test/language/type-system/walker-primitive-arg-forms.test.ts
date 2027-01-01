// `WALKER_PRIMITIVE_ARG_FORMS` says which page-primitive arguments are read in
// one written form only; `loom.page-primitive-arg-form` refuses the rest.  The
// rows are held to the emitters: a value read with a literal reader is dropped
// when it is anything else, so its argument has to have a row.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WALKER_PRIMITIVE_ARG_FORMS } from "../../../src/util/walker-primitive-arg-forms.js";
import { WALKER_PRIMITIVE_ARG_VALUES } from "../../../src/util/walker-primitive-arg-values.js";
import { WALKER_PRIMITIVE_NAMED_ARGS } from "../../../src/util/walker-primitive-args.js";
import { validate } from "../../_helpers/versioned.js";

const DIR = join(import.meta.dirname, "../../../src/generator/_walker/primitives");
const READER_FORM: Record<string, string> = {
  stringNamed: "string",
  boolNamed: "bool",
  numericNamed: "int",
  stateBindArg: "state",
};

/** Literal reads that are not refused, with the reason. */
const OPEN: Record<string, string> = {
  testid: "the walker core reads a computed testid; only its namespace use wants a literal",
  label: "`Icon` still names itself from a computed label",
  kind: "`loom.chart-kind-invalid`",
};

describe("the argument forms", () => {
  it("every argument an emitter reads as a literal has a row of that form", () => {
    const rows = new Set(
      Object.values(WALKER_PRIMITIVE_ARG_FORMS).flatMap((args) =>
        Object.entries(args).map(([arg, f]) => `${arg} ${f.form}`),
      ),
    );
    const read = new Set<string>();
    for (const file of readdirSync(DIR)) {
      const src = readFileSync(join(DIR, file), "utf8");
      for (const m of src.matchAll(
        /\b(stringNamed|boolNamed|numericNamed|stateBindArg)\(\w+, "(\w+)"/g,
      ))
        read.add(`${m[2]} ${READER_FORM[m[1]!]}`);
    }
    expect(read.size).toBeGreaterThan(25);
    expect([...read].filter((r) => !rows.has(r) && !(r.split(" ")[0]! in OPEN))).toEqual([]);
  });

  it("names only arguments the primitive has, and every closed vocabulary", () => {
    for (const [name, args] of Object.entries(WALKER_PRIMITIVE_ARG_FORMS))
      for (const arg of Object.keys(args))
        expect(WALKER_PRIMITIVE_NAMED_ARGS[name], `${name}.${arg}`).toContain(arg);
    for (const key of Object.keys(WALKER_PRIMITIVE_ARG_VALUES)) {
      const [name, arg] = key.split(".") as [string, string];
      if (key !== "Money.format")
        expect(WALKER_PRIMITIVE_ARG_FORMS[name]?.[arg]?.form).toBe("string");
    }
  });
});

async function codes(body: string, binding = ""): Promise<string[]> {
  const { diagnostics } = await validate(`system S {
  subdomain D { context C has handlers { aggregate Order has crud { code: string } } }
  api A has routes(of: D)
  ui Web {
    page Home {
      route: "/"
      state { note: string = "", big: bool = false, n: int = 0, xs: string[] = [] }
      derived shout: string = note
      action go() { n := 1 }
      body: ${body}
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] resources: [st] serves: A port: 4000 }
  deployable w { platform: web targets: d ui: Web${binding} design: shadcn port: 3000 }
}
language Domain { term Order { plural: Orders } }`);
  return diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? d.message);
}

describe("loom.page-primitive-arg-form", () => {
  it.each([
    'Heading { "x", level: "2" }',
    'Heading { "x", level: 9 }',
    'Heading { "x", level: n }',
    'Card { "x", variant: big ? "raised" : "flat" }',
    'Grid { Text { "x" }, cols: 0 }',
    'Grid { Text { "x" }, cols: [4, 3, 2, 1] }',
    'Field { "Note", bind: shout }',
    'Field { "Note", bind: "note" }',
    'Table { rows: xs, Column { "A", x => Text { "a" } }, striped: big }',
    'Button { "Go", onClick: 3 }',
    'Button { "Go", onClick: n }',
    'Button { "Go", onClick: big ? n : 1 }',
  ])("refuses %s", async (body) => {
    expect(await codes(body)).toEqual(["loom.page-primitive-arg-form"]);
  });

  it.each([
    'Heading { "x", level: 6 }',
    'Card { Text { "x" }, variant: "raised" }',
    'Grid { Text { "x" }, cols: [3, 2] }',
    'Field { "Note", bind: note }',
    'Table { rows: xs, Column { "A", x => Text { "a" } }, striped: true, pageSize: 5 }',
    'Button { "Go", onClick: go }',
  ])("allows %s", async (body) => {
    expect(await codes(body)).toEqual([]);
  });

  it("a list slot given something else is `loom.ui-slot-type`", async () => {
    expect(await codes('Table { rows: 3, Column { "A", x => Text { "a" } } }')).toEqual([
      "loom.ui-slot-type",
    ]);
  });
});

it("a page of rows is left to `loom.table-paged-read`", async () => {
  const table = (read: string, rows: string): string =>
    `QueryView { of: ${read}, data: d => Table { rows: ${rows}, Column { "Code", o => Text { o.code } } } }`;
  expect(await codes(table("A.listOrders()", "d"), " { A: d }")).toEqual(["loom.table-paged-read"]);
  const page = 'A.listOrders(page: n, pageSize: 20), paged: true, error: Text { "e" }';
  expect(await codes(table(page, "d.items"), " { A: d }")).toEqual([]);
});
