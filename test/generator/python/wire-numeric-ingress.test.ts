import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { pyFile } from "../../_helpers/python-layout.js";

// ---------------------------------------------------------------------------
// M-T6.48, python arm — a malformed money string is a 422, not a 500.
//
// `money` crosses the wire as a STRING and the route re-parses it with
// `Decimal(...)` (`pyWireToDomain`).  That parse was bare, so `{"price":
// "12,50"}` raised `decimal.InvalidOperation` out of the handler and FastAPI
// answered **500** — a client error reported as a server fault.  node answers a
// typed 4xx and .NET (whose arm landed first, W1b) answers 422 with
// `{pointer, message}`.
//
// The guard is a constrained request-side alias (`MoneyStr`) rather than a
// try/except at the parse: pydantic already builds that exact envelope, and a
// field-level validator's error carries the field's own `loc`, so the pointer
// is `/price` — and `/best/offer` for a value-object field — with no pointer
// plumbing at the raise site.  Sibling of
// `test/generator/dotnet/wire-numeric-ingress.test.ts`.
// ---------------------------------------------------------------------------

const SRC = `
system S {
  subdomain D {
    context C {
      valueobject Offer { price: money  note: string? }
      aggregate Product with crudish {
        name:  string
        price: money
        rate:  decimal
        best:  Offer
        operation reprice(newPrice: money) { price := newPrice }
      }
      repository Products for Product { }
    }
  }
  api A from D
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api1 { platform: python contexts: [C] dataSources: [st] serves: A port: 8000 }
}
`;

const filesFor = async () => {
  const files = await generateSystemFiles(SRC);
  const get = (suffix: string) => pyFile(files, suffix) as string;
  return { wire: get("app/http/wire_models.py"), routes: get("app/http/product_routes.py") };
};

describe("python money ingress (M-T6.48)", () => {
  it("declares the money grammar once, spelled from the Codec fact", async () => {
    const { wire } = await filesFor();
    // ASCII `[0-9]` (python's `\d` also matches `"١٢"`) and `\Z` (python's `$`
    // also matches before a trailing newline, so `"12\n"` would pass).
    expect(wire).toContain('_MONEY_RE = re.compile(r"^-?[0-9]+(\\.[0-9]+)?\\Z")');
    expect(wire).toContain("MoneyStr = Annotated[");
    expect(wire).toContain("AfterValidator(_money_str),");
  });

  it("constrains every REQUEST money field — create, update, operation param and VO", async () => {
    const { wire, routes } = await filesFor();
    // The value object, so a nested field reports `/best/offer`.
    expect(wire).toMatch(/class Offer\(BaseModel\):\n\s+price: MoneyStr/);
    // Create + update bodies and the operation parameter.
    expect([...routes.matchAll(/price: MoneyStr/g)].length).toBeGreaterThanOrEqual(2);
    expect(routes).toContain("newPrice: MoneyStr");
    expect(routes).toContain("from app.platform.http.wire_models import");
    expect(routes).toContain("MoneyStr");
  });

  it("leaves the RESPONSE side a bare str, and `decimal` a float, untouched", async () => {
    const { routes } = await filesFor();
    // Our own digits going out — the constraint could never fire, and
    // narrowing it would publish a needless restriction to clients.
    expect(routes).toMatch(/price: str/);
    // `decimal` is the control: a JSON number (RS-24), not a string, so the
    // MONEY guard is not its business and must not have reached it.  Its
    // annotation is the float-backed `WireNum` alias since F17 (a JSON boolean
    // or string is not a number), which is a different rule with its own gate —
    // so the control asserts what it is about: `rate` is float-typed, and is
    // NOT money-guarded.
    expect(routes).toMatch(/rate: (float|WireNum)/);
    expect(routes).not.toMatch(/rate: MoneyStr/);
    expect(routes).not.toContain("rate: MoneyStr");
  });
});
