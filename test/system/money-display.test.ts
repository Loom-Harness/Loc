// `Money(m)` over a built-in `Money` shows `m.amount` with the code `m.currency`.
// It renders on react + shadcn and is refused on a frozen design pack
// (`expr:moneyDisplay@ui`); the emitted `<MoneyValue … currency={ … } />` is
// not observable by a boot, so the spelling is a string claim.
import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

const MODEL = `
// Operators over the built-in \`Money\` (\`src/util/money-algebra.ts\`):
//
//   Money ± Money → Money, Money × / ÷ scalar → Money, Money ÷ Money → decimal,
//   an ordering → bool — each checks the two codes first, and two different
//   currencies are the 422 \`problem.currency-mismatch\`.
//   Money == / != Money never raises: a different code is unequal, and the
//   amounts compare by value (10 == 10.00).
//   Money.zero(c) is the zero amount in currency c; \`lines.sum(λ)\` over Money
//   is Money? (absent when empty), \`lines.sum(λ, zero: z)\` is Money.
//
// The \`test\` block is the in-memory proof; the \`test e2e\` block is the wire
// proof (a mismatch is a 422 on every route that computes one) and carries
// this fixture's golden.
system MoneyOps {
  subdomain Billing {
    context Billing with scaffoldHandlers {
      valueObject Line { price: Money }

      aggregate Invoice {
        subtotal: Money
        tax: Money
        threshold: Money
        lines: Line[]
        credit: Money = Money.zero(EUR)

        derived total: Money = subtotal + tax
        derived net: Money = subtotal - tax
        derived doubled: Money = subtotal * 2
        derived tripled: Money = 3 * subtotal
        derived half: Money = subtotal / 2
        derived taxShare: decimal = tax / subtotal
        derived overThreshold: bool = subtotal > threshold
        derived atMostThreshold: bool = subtotal <= threshold
        derived sameAsTax: bool = subtotal == tax
        derived none: Money = Money.zero(USD)
        derived linesTotal: Money? = lines.sum(l => l.price)
        derived linesOrZero: Money = lines.sum(l => l.price, zero: Money.zero(EUR))

        create(subtotal: Money, tax: Money, threshold: Money, lines: Line[]) { }

        operation addTax(extra: Money) {
          tax := tax + extra
        }

        operation scale(by: decimal) {
          subtotal := subtotal * by
        }

        test "Money arithmetic and comparisons in one currency" {
          let i = Invoice.create(
            subtotal: Money { amount: money("100"), currency: EUR },
            tax: Money { amount: money("20"), currency: EUR },
            threshold: Money { amount: money("50.00"), currency: EUR },
            lines: [Line { price: Money { amount: money("1.50"), currency: EUR } },
                    Line { price: Money { amount: money("2.25"), currency: EUR } }])
          expect(i.linesTotal.amount).toBe(money("3.75"))
          expect(i.linesOrZero.amount).toBe(money("3.75"))
          expect(i.none.amount).toBe(money("0"))
          expect(i.none.currency).toBe(USD)
          expect(i.credit.currency).toBe(EUR)
          expect(i.total.amount).toBe(money("120"))
          expect(i.total.currency).toBe(EUR)
          expect(i.net.amount).toBe(money("80"))
          expect(i.doubled.amount).toBe(money("200"))
          expect(i.tripled.amount).toBe(money("300"))
          expect(i.half.amount).toBe(money("50"))
          expect(i.taxShare).toBe(0.2)
          expect(i.overThreshold).toBe(true)
          expect(i.atMostThreshold).toBe(false)
          expect(i.sameAsTax).toBe(false)
          i.addTax(Money { amount: money("5"), currency: EUR })
          expect(i.tax.amount).toBe(money("25"))
          expect(i.addTax(Money { amount: money("5"), currency: USD })).toThrow()
        }
      }
      repository Invoices for Invoice { }
    }
  }

  api BillingApi with scaffoldApi(of: Billing) { }
  storage primary { type: postgres }
  resource billingState { for: Billing, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [Billing]
    dataSources: [billingState]
    serves: BillingApi
    port: 4000
  }

  ui InvoiceUi {
    api Billing: BillingApi
    page Show {
      route: "/show"
      title: "Show"
      body: QueryView {
        of: Billing.Invoice.all,
        loading: Loader {},
        empty: Empty { "none" },
        data: rows => Stack { For { each: rows, i => Money(i.total) } }
      }
    }
  }
  deployable web {
    platform: web
    design: shadcn
    targets: d
    ui: InvoiceUi { Billing: d }
    port: 3001
  }

  test e2e "Money operators on the wire, and a currency mismatch is a 422" against d {
    let i = api.invoices.create({
      subtotal: { amount: money("100"), currency: "EUR" },
      tax: { amount: money("20"), currency: "EUR" },
      threshold: { amount: money("50"), currency: "EUR" },
      lines: [{ price: { amount: money("1.50"), currency: "EUR" } }, { price: { amount: money("2.25"), currency: "EUR" } }]
    })
    let read = api.invoices.getById(i)
    expect(read.total.amount).toBe("120.0000")
    expect(read.total.currency).toBe("EUR")
    expect(read.half.amount).toBe("50.0000")
    expect(read.taxShare).toBe(0.2)
    expect(read.linesTotal.amount).toBe("3.7500")
    expect(read.linesOrZero.amount).toBe("3.7500")
    expect(read.none.amount).toBe("0.0000")
    expect(read.none.currency).toBe("USD")
    expect(read.credit.currency).toBe("EUR")
    expect(read.overThreshold).toBe(true)
    expect(read.sameAsTax).toBe(false)

    expect(api.invoices.addTax(i, { extra: { amount: money("1"), currency: "USD" } })).toThrow(422)
    api.invoices.addTax(i, { extra: { amount: money("1.50"), currency: "EUR" } })
    let taxed = api.invoices.getById(i)
    expect(taxed.tax.amount).toBe("21.5000")

    api.invoices.scale(i, { by: 1.5 })
    let scaled = api.invoices.getById(i)
    expect(scaled.subtotal.amount).toBe("150.0000")

    let all = api.invoices.all()
    expect(all.items.length).toBe(1)

  }

  test e2e "A mixed-currency Money sum is a 422" against d {
    let i = api.invoices.create({
      subtotal: { amount: money("1"), currency: "EUR" },
      tax: { amount: money("1"), currency: "EUR" },
      threshold: { amount: money("1"), currency: "EUR" },
      lines: [{ price: { amount: money("1"), currency: "EUR" } }, { price: { amount: money("1"), currency: "USD" } }]
    })
    expect(api.invoices.getById(i)).toThrow(422)
  }
}
`;

describe("Money(m) over the built-in Money", () => {
  it("is accepted on react + shadcn", async () => {
    const r = await validate(MODEL);
    expect(r.diagnostics.map((d) => d.code)).not.toContain("loom.target-frozen-unsupported");
  });

  it("is refused on a frozen design pack", async () => {
    const r = await validate(MODEL.replace("design: shadcn", "design: mantine"));
    const refusal = r.diagnostics.find((d) => d.code === "loom.target-frozen-unsupported");
    expect(refusal?.message).toContain("`Money(m)` over a built-in `Money`");
  });
});
