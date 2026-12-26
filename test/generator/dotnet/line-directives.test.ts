import { describe, expect, it } from "vitest";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles, generateSystemFilesWithSourceText } from "../../_helpers/generate.js";
import { asRoot } from "../../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// M7 phase 6a — .NET enhanced `#line` directives.  Reuses the exact fixture
// from test/system/sourcemap.test.ts (`Order.confirm()`: a `let` then an
// `emit`, both source-mapped) so the directive shape can be checked against
// SOURCE independently of the production `offsetToLineCol` helper — this
// file recomputes (line, col) with its own `lineCol` below rather than
// importing the implementation under test.
// ---------------------------------------------------------------------------

const SOURCE = asRoot(`
system SourceMapDemo {
  subdomain Sales {
    context Orders has handlers {
      valueObject Cost {
        amount: int
        currency: string
      }

      event OrderPlaced {
        order: Order id
      }

      aggregate Order is optimisticallyConcurrent {
        customerName: string
        total: Cost
        operation confirm() {
          let note = customerName
          emit OrderPlaced { order: id }
        }
      }

      aggregate Product is optimisticallyConcurrent {
        name: string
        price: int
        operation discontinue() { }
      }
    }
  }

  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  api SalesApi has routes(of: Sales)

  deployable dotnetApi { platform: dotnet contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
}

language Domain { term Order { plural: Orders } term Product { plural: Products } }
`);

const ORDER_CS_PATH = "dotnet_api/Orders/Domain/Orders/Order.cs";

/** 1-based (line, col) of `offset` within `text` — a deliberately
 *  independent (split-based, not char-scan) implementation from
 *  `src/generator/_trace/sourcemap.ts`'s `offsetToLineCol`, so this test
 *  doesn't just re-check the same arithmetic the production code runs. */
function lineCol(text: string, offset: number): { line: number; col: number } {
  const before = text.slice(0, offset);
  const rows = before.split("\n");
  return { line: rows.length, col: rows[rows.length - 1]!.length + 1 };
}

describe(".NET enhanced #line directives (M7 phase 6a)", () => {
  it("weaves a directive immediately before the let and emit statements, and one #line default after the body", async () => {
    const { files, docPath } = await generateSystemFilesWithSourceText(SOURCE, { sourcemap: true });
    const content = dotnetFile(files, ORDER_CS_PATH);
    expect(content, `${ORDER_CS_PATH} not emitted`).toBeDefined();
    const lines = content!.split("\n");

    // (a) the `let` statement — the directive now narrows to the RHS
    // expression's own span (`customerName`), not the whole `let note = …`
    // statement: `weaveLineDirectives` prefers a `let`'s inner `expr.origin`
    // when present (src/generator/dotnet/emit/entity.ts's `narrowedOrigin`).
    const letStmtText = "let note = customerName";
    const letStmtStart = SOURCE.indexOf(letStmtText);
    expect(letStmtStart).toBeGreaterThanOrEqual(0);
    const letRhsText = "customerName";
    const letStart = SOURCE.indexOf(letRhsText, letStmtStart);
    const letEnd = letStart + letRhsText.length;
    const letFrom = lineCol(SOURCE, letStart);
    const letTo = lineCol(SOURCE, letEnd);
    const letDirective = `#line (${letFrom.line},${letFrom.col})-(${letTo.line},${letTo.col}) "${docPath}"`;
    const letLineIdx = lines.findIndex((l) => l.includes("var note = this.CustomerName;"));
    expect(letLineIdx, "rendered let-statement line not found").toBeGreaterThan(0);
    expect(lines[letLineIdx - 1]).toBe(letDirective);

    // (b) the `emit` statement — `emit` isn't one of the narrowed kinds
    // (`assign`/`return`/`let`), so it keeps its whole-statement span.
    const emitText = "emit OrderPlaced { order: id }";
    const emitStart = SOURCE.indexOf(emitText);
    expect(emitStart).toBeGreaterThanOrEqual(0);
    const emitEnd = emitStart + emitText.length;
    const emitFrom = lineCol(SOURCE, emitStart);
    const emitTo = lineCol(SOURCE, emitEnd);
    const emitDirective = `#line (${emitFrom.line},${emitFrom.col})-(${emitTo.line},${emitTo.col}) "${docPath}"`;
    const emitLineIdx = lines.findIndex((l) => l.includes("_domainEvents.Add(new OrderPlaced("));
    expect(emitLineIdx, "rendered emit-statement line not found").toBeGreaterThan(0);
    expect(lines[emitLineIdx - 1]).toBe(emitDirective);

    // (c) exactly one `#line default` in the whole file, restoring real .cs
    // mapping for the method's trailing glue (AssertInvariants, closing brace).
    const defaultLines = lines.filter((l) => l === "#line default");
    expect(defaultLines).toHaveLength(1);
    const defaultIdx = lines.indexOf("#line default");
    expect(defaultIdx).toBeGreaterThan(emitLineIdx);
    expect(lines[defaultIdx + 1]).toContain("AssertInvariants");
  });

  it("debug/sourcemap.json statement regions still resolve after the weave (fragment anchoring survived)", async () => {
    const { files } = await generateSystemFilesWithSourceText(SOURCE, { sourcemap: true });
    const raw = dotnetFile(files, "debug/sourcemap.json")!;
    const map = JSON.parse(raw) as {
      files: Record<
        string,
        {
          target: [number, number];
          origin: import("../../../src/ir/types/origin.js").OriginRef;
          construct?: string;
        }[]
      >;
    };
    const regions = map.files[ORDER_CS_PATH];
    expect(regions, `no sourcemap regions recorded for ${ORDER_CS_PATH}`).toBeDefined();

    const opConstruct = "Orders.Order.confirm";
    const opRegions = regions!
      .filter((r) => r.construct === opConstruct)
      .sort((a, b) => a.target[0] - b.target[0]);
    // F-021 layered a MEMBER-declaration region onto the same construct (one
    // per operation body, carrying the `operation confirm() {` header's own
    // origin, so that line no longer resolves to `Order.cs:1`).  It is the one
    // region that CONTAINS another of this construct; the statement invariants
    // below are about the per-statement regions, so it is separated out — and
    // asserted, since the weave must not break its anchoring either.
    const encloses = (a: [number, number], b: [number, number]) =>
      a[0] <= b[0] && a[1] >= b[1] && (a[0] !== b[0] || a[1] !== b[1]);
    const declRegions = opRegions.filter((r) =>
      opRegions.some((o) => o !== r && encloses(r.target, o.target)),
    );
    expect(declRegions, "the member-declaration region survived the #line weave").toHaveLength(1);
    const stmtRegions = opRegions.filter((r) => !declRegions.includes(r));
    expect(stmtRegions).toHaveLength(2);

    const content = dotnetFile(files, ORDER_CS_PATH)!;
    const contentLines = content.split("\n");
    const fileLineCount = content.endsWith("\n") ? contentLines.length - 1 : contentLines.length;
    let prevEnd = 0;
    for (const r of stmtRegions) {
      const [start, end] = r.target;
      expect(start).toBeGreaterThanOrEqual(1);
      expect(end).toBeLessThanOrEqual(fileLineCount);
      expect(start).toBeLessThanOrEqual(end);
      expect(start).toBeGreaterThan(prevEnd);
      prevEnd = end;
      // Every recorded target line actually exists in the emitted content —
      // proves the fragment-anchor `content.indexOf(fragmentText)` search
      // still found a unique match with the directives woven in.
      expect(contentLines[start - 1]).toBeDefined();
    }
  });

  it("honest skip: {sourcemap:true} without sourceTexts weaves no directives", async () => {
    const files = await generateSystemFiles(SOURCE, { sourcemap: true });
    const content = dotnetFile(files, ORDER_CS_PATH)!;
    expect(content).not.toContain("#line");
  });

  // C5 (M-T6.75): the CLI hands `sourceTexts` to EVERY `generate system`
  // run, so the weave must also key on the recorder — docs/debugging.md
  // promises byte-identical output with `--sourcemap` off.
  it("without sourcemap, sourceTexts alone weaves no directives (and the file matches a plain generate)", async () => {
    const withTexts = dotnetFile(
      (await generateSystemFilesWithSourceText(SOURCE)).files,
      ORDER_CS_PATH,
    )!;
    const plain = dotnetFile(await generateSystemFiles(SOURCE), ORDER_CS_PATH)!;
    expect(withTexts).not.toContain("#line");
    expect(withTexts).toBe(plain);
    const mapped = dotnetFile(
      (await generateSystemFilesWithSourceText(SOURCE, { sourcemap: true })).files,
      ORDER_CS_PATH,
    )!;
    expect(mapped).toContain("#line");
  });
});
