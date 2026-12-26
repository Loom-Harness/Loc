// Every React pack's emitted .tsx must PARSE.
//
// A template that writes a JSX expression container as `prop={\{{ … }}` emits an
// attribute that opens with THREE braces and closes with two:
//
//     yAxisProps={{{ allowDecimals: !(…) }} />
//
// That is not a type error, it is a SYNTAX error, and `ddd generate system`
// reports nothing: the generator splices text.
//
// This gate is the SYNTAX FLOOR: it runs the TypeScript parser over every `.tsx`
// each React pack emits for a few primitive-dense pages.  No `npm install`, no
// type resolution, no network — a parse is all it takes to separate "this pack
// emits JavaScript" from "this pack emits characters".  Packs are discovered
// from `designs/*/*/pack.json`, so a new React pack is covered the day it lands.

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const DESIGNS_DIR = path.resolve(__dirname, "..", "..", "..", "designs");

/** Every built-in pack whose manifest renders JSX (absent `format` = react). */
function reactPacks(): ReadonlyArray<{ label: string; family: string }> {
  const found: Array<{ label: string; family: string }> = [];
  for (const family of fs.readdirSync(DESIGNS_DIR).sort()) {
    const familyDir = path.join(DESIGNS_DIR, family);
    if (!fs.statSync(familyDir).isDirectory()) continue;
    for (const version of fs.readdirSync(familyDir).sort()) {
      const manifestPath = path.join(familyDir, version, "pack.json");
      if (!fs.existsSync(manifestPath)) continue;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { format?: string };
      if ((manifest.format ?? "react") !== "react") continue;
      found.push({ label: `${family}/${version}`, family });
    }
  }
  return found;
}

/** Pages dense enough to reach the primitives whose templates are most likely to
 *  mis-balance a brace.  On the reference pack: charts, and the api's own list,
 *  form and detail pages.  On every pack: the bound inputs, the layout and the
 *  display primitives, which need no data. */
function source(design: string): string {
  const live = design === "shadcn";
  return `
system X {
  subdomain S {
    context C has handlers {
      enum St { Open, Closed }
      aggregate Ticket is optimisticallyConcurrent, has crud {
        st: St
        weight: int
        derived display: string = "t"
        // Operations named after TS/JS RESERVED WORDS.  "void an invoice"
        // and "import a batch" are ordinary domain verbs, and the DSL accepts
        // them — but the detail page binds one local per operation
        // named lowerFirst(op.name), so operation void() must not emit
        //     const void = useVoidTicket(id ?? "");
        // which is TS1389 plus two cascading TS1109s.
        // (An operation named import is refused by the grammar, so the
        // three here are the ones a model can actually carry.)
        operation void() { weight := 0 }
        operation default() { weight := 1 }
        operation typeof() { weight := 2 }
      }
      projection ByStatus {
        st: St
        tickets: int
        from Ticket as t
        group by t.st
        select st = t.st, tickets = count()
      }
    }
  }
  api TicketApi has routes(of: S)
  ui Web${live ? " has pages(of: [TicketApi]), home" : ""} {
    framework: react
    ${
      live
        ? `page Dash {
      route: "/dash"
      body: Stack {
        Chart { of: TicketApi.listByStatus(), kind: "bar", x: r => r.st, y: r => r.tickets },
        Chart { of: TicketApi.listByStatus(), kind: "line", x: r => r.st, y: r => r.tickets }
      }
    }`
        : ""
    }
    page Inputs {
      route: "/inputs"
      state { name: string = ""  count: int = 0  active: bool = false  pick: string = "" }
      action reset() { name := "" }
      body: Card {
        Field { "Name", bind: name },
        NumberField { "Count", bind: count },
        Toggle { "On", bind: active },
        SelectField { "Pick", bind: pick, options: ["a", "b"] },
        Button { "Reset", onClick: reset }
      }
    }
    page Display {
      route: "/display"
      state { rows: string[] }
      body: Stack {
        Toolbar { Heading { "Display", level: 2 }, Badge { "new" } },
        Tabs { Tab { "One", Text { "1" } }, Tab { "Two", Text { "2" } } },
        Grid { Stat { "Tickets", "3" }, Image { "/logo.png", alt: "Logo" } },
        Timeline { of: rows },
        Alert { "Careful" }
      }
    }
  }
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], dataSources: [r], serves: TicketApi, port: 3000 }
  deployable web { platform: web, targets: api, ui: Web${live ? " { TicketApi: api }" : ""}, design: ${design}, port: 3001 }
}
`;
}

/** Syntax diagnostics only — no program, no type checker, no module
 *  resolution.  `parseDiagnostics` is populated by the scanner/parser, so this
 *  answers exactly one question: is the emitted text valid TSX? */
function parseErrors(fileName: string, text: string): string[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
  // `parseDiagnostics` is internal but stable, and is the only way to read
  // syntax errors without building a Program (which would need node_modules).
  const diags = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  return diags.map((d) => {
    const pos = d.start != null ? sf.getLineAndCharacterOfPosition(d.start) : undefined;
    const where = pos ? `${pos.line + 1}:${pos.character + 1}` : "?";
    return `${fileName}(${where}): TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
  });
}

describe("react packs emit parseable TSX", () => {
  it.each(reactPacks())("$label", { timeout: 120_000 }, async ({ family }) => {
    const files = await generateSystemFiles(source(family));
    const tsx = [...files].filter(([p]) => p.endsWith(".tsx"));
    expect(tsx.length, `${family}: no .tsx emitted`).toBeGreaterThan(3);
    expect(tsx.map(([p]) => p)).toEqual(
      expect.arrayContaining(["web/src/pages/inputs.tsx", "web/src/pages/display.tsx"]),
    );
    const errors = tsx.flatMap(([p, t]) => parseErrors(p, t));
    expect(errors, `${family} emitted unparseable TSX:\n${errors.join("\n")}`).toEqual([]);
  });

  it("reaches the chart primitive, and the parser really reports bad TSX", async () => {
    // Non-vacuity 1 — the model under test does emit the charts.
    const files = await generateSystemFiles(source("shadcn"));
    const dash = [...files].find(([p]) => p.endsWith("pages/dash.tsx"))?.[1];
    expect(dash, "dash page not emitted").toBeDefined();
    expect(dash!).toContain("allowDecimals={");
    expect(dash!).toContain("BarChart");
    expect(dash!).toContain("LineChart");
    // Non-vacuity 2 — the detector flags the three-brace shape.
    const planted = parseErrors("planted.tsx", "const a = <X yAxisProps={{{ b: 1 }} />;");
    expect(planted.length).toBeGreaterThan(0);
  });
});
