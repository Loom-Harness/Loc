// M-T6.48 (.NET arm) — malformed numeric input answered **500**.
//
// `money` and `datetime` cross the wire as strings, and the controller turned
// them into domain values with a bare parse:
//
//     decimal.Parse(request.NewPrice, CultureInfo.InvariantCulture)
//
// `{"price": "12,50"}` therefore threw `FormatException` inside the action.
// `DomainExceptionFilter` has no arm for it, so it fell through to the generic
// tail and the caller got `500 { "detail": "internal" }` — for input the server
// itself refused.  Node answers the same body with **422** and
// `errors: [{ pointer: "/price", message: "Invalid decimal: \"12,50\"" }]`
// (`lib/schemas.ts` `moneySchema`), so the two backends disagreed on both the
// status and whether the client is told which field is wrong.
//
// The fix keeps the parse where it is — `throw` is an expression in C# 7+ and
// `out var` declares into the enclosing block, so `TryParse ? v : throw` fits
// the argument position the bare `Parse` occupied — and adds a
// `WireFormatException` arm to the filter that renders node's envelope
// verbatim.
//
// Compile-verified: the generated project builds under
// `mcr.microsoft.com/dotnet/sdk:10.0` with `/warnaserror`.  (It did NOT at
// first: naming the property `Pointer` is CA1720 "identifier contains type
// name", which is an ERROR under that flag — hence `FieldPointer`.)

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
system Mon {
  subdomain S {
    context Ord has handlers {
      valueObject Bid {
        offer: money
      }
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        price: money
        due: datetime
        best: Bid
      }
      workflow Settle transactional {
        create(amount: money) {
          send CreateOrderCommand { code: "x", price: amount, due: now(), best: Bid { offer: amount } }
        }
      }
    }
  }
  api OrdApi has routes(of: S)
  storage primary { type: postgres }
  resource ordState { for: Ord, kind: state, use: primary }
  deployable d {
    platform: dotnet
    contexts: [Ord]
    dataSources: [ordState]
    serves: OrdApi
    port: 4000
  }
}

language Domain { term Order { plural: Orders } term Settle { plural: Settles } }
`;

function bySuffix(files: Map<string, string>, suffix: string): string {
  const text = dotnetFile(files, suffix);
  if (text === undefined) throw new Error(`no generated file ending in ${suffix}`);
  return text!;
}

describe(".NET wire ingress — a malformed money/datetime is 422, not 500", () => {
  it("no bare `decimal.Parse` / `DateTime.Parse` survives in any emitted file", async () => {
    const files = await generateSystemFiles(SRC);
    for (const [path, content] of files) {
      if (!path.endsWith(".cs")) continue;
      // The guarded forms are `decimal.TryParse(` / `DateTime.TryParse(`; the
      // bare ones are what threw.
      expect(content, `${path} still parses money without a guard`).not.toMatch(
        /(?<!Try)\bdecimal\.Parse\(/,
      );
      expect(content, `${path} still parses datetime without a guard`).not.toMatch(
        /(?<!Try)\bDateTime\.Parse\(/,
      );
    }
  });

  it("the create action guards its money field and names it by JSON pointer", async () => {
    const files = await generateSystemFiles(SRC);
    const ctrl = bySuffix(files, "Api/OrdersController.cs");
    expect(ctrl).toContain(
      "global::D.Kernel.WireFormatException.IsMoneyGrammar(request.Price) && " +
        "decimal.TryParse(request.Price, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, " +
        "CultureInfo.InvariantCulture, out var __wp_request_Price)",
    );
    expect(ctrl).toContain(
      `new global::D.Kernel.WireFormatException("/price", $"Invalid decimal: \\"{request.Price}\\"", "field.money-grammar", new System.Collections.Generic.Dictionary<string, object?> { ["value"] = request.Price })`,
    );
  });

  it("the money parse admits node's grammar only — never a thousands separator", async () => {
    // `NumberStyles.Number` (and `Any`, `Currency`) carry AllowThousands, so
    // "12,50" parsed as 1250 and was ACCEPTED where every other backend
    // answers 422.  The style is not enough on its own — AllowDecimalPoint
    // still takes "5." and ".5" — so the grammar gate in front of it is what
    // states node's `^-?\d+(\.\d+)?$`.
    const files = await generateSystemFiles(SRC);
    let parses = 0;
    for (const [path, content] of files) {
      if (!path.endsWith(".cs")) continue;
      for (const m of content.matchAll(/decimal\.TryParse\(([^,]+), ([^,]+), CultureInfo/g)) {
        parses++;
        expect(m[2], `${path}: ${m[0]}`).not.toMatch(
          /AllowThousands|NumberStyles\.(Number|Any|Currency)\b/,
        );
        expect(content, `${path}: an ungated money parse`).toContain(
          `WireFormatException.IsMoneyGrammar(${m[1]}) && ${m[0]}`,
        );
      }
    }
    // create + update price, the VO offer on both, the workflow amount.
    expect(parses).toBeGreaterThanOrEqual(5);
    const common = bySuffix(files, "Domain/Common/DomainException.cs");
    expect(common).toContain("public static bool IsMoneyGrammar(string? value)");
  });

  it("a datetime field is guarded the same way", async () => {
    const ctrl = bySuffix(await generateSystemFiles(SRC), "Api/OrdersController.cs");
    expect(ctrl).toContain("DateTime.TryParse(request.Due, CultureInfo.InvariantCulture");
    expect(ctrl).toContain(
      `WireFormatException("/due", $"Invalid datetime: \\"{request.Due}\\"", "field.rule")`,
    );
  });

  it("a money field INSIDE a value object points at the nested path", async () => {
    const ctrl = bySuffix(await generateSystemFiles(SRC), "Api/OrdersController.cs");
    expect(ctrl).toContain(`WireFormatException("/best/offer",`);
  });

  it("a workflow request param is guarded too — same seam, other controller", async () => {
    const ctrl = bySuffix(await generateSystemFiles(SRC), "Api/OrdWorkflowsController.cs");
    expect(ctrl).toContain("decimal.TryParse(request.Amount,");
    expect(ctrl).toContain(`WireFormatException("/amount",`);
  });

  it("the exception carries FieldPointer — `Pointer` is a /warnaserror CA1720 error", async () => {
    const common = bySuffix(await generateSystemFiles(SRC), "Domain/Common/DomainException.cs");
    expect(common).toContain("public sealed class WireFormatException : Exception");
    expect(common).toContain("public string FieldPointer { get; }");
    expect(common).not.toContain("public string Pointer { get; }");
  });

  it("every action that can now throw it already declares 422", async () => {
    const ctrl = bySuffix(await generateSystemFiles(SRC), "Api/OrdersController.cs");
    // Split into per-action blocks at the [Http…] attributes and assert that
    // any block containing a guard also declares the 422 response.
    const blocks = ctrl.split(/\n {4}\[Http/).slice(1);
    const guarded = blocks.filter((b) => b.includes("WireFormatException"));
    expect(guarded.length).toBeGreaterThan(0);
    for (const b of guarded) {
      expect(
        b,
        `an action throws WireFormatException but declares no 422:\n${b.slice(0, 400)}`,
      ).toContain('ProducesResponseType(typeof(ProblemResponse), 422, "application/problem+json")');
    }
  });
});
