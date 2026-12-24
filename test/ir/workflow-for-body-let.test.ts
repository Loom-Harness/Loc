// A `let` inside a workflow `for` body binds for the rest of that body.
//
// It did not, for the VALIDATOR only:
//
//     for l in ls { let p = Part.get(l.partId)  p.consume(l.qty) }
//     -> loom.workflow-foreach-unknown-binding: 'p.consume(...)' references
//        unknown binding 'p'
//
// The `for-each` arm walked the loop body looking only for `op-call`s and never
// recorded the `repo-let`/`factory-let` bindings it passed on the way.  So the
// diagnostic pointed at the USE, one line below a `let` that plainly declares
// the name — which reads as "you have a typo", not "this shape is unsupported"
// (F-002).
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const LOOP =
  "for l in ls { let p = Part.get(l.partId)  send ConsumePartCommand { id: p.id, qty: l.qty } }";

const sys = (platform: string) => `
system X {
  subdomain S {
    context C has handlers {
      aggregate Part { sku: string  stockOnHand: int
        operation consume(qty: int) { precondition stockOnHand >= qty  stockOnHand := stockOnHand - qty } }
      aggregate Order { note: string }
      aggregate Line { orderId: Order id  partId: Part id  qty: int }
      criterion LinesOf(o: Order id) of Line = this.orderId == o
      workflow finishB {
        create(orderId: Order id) {
          let ls = Line.all(LinesOf(orderId))
          ${LOOP}
        }
      }
    }
  }
  api SApi has routes(of: S)
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  deployable api { platform: ${platformSource(platform)}, contexts: [C], dataSources: [r], port: 3000 serves: SApi }
}

language Domain { term Part { plural: Parts } term Order { plural: Orders } term Line { plural: Lines } }
`;

async function errorCodes(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

describe("a `let` in a workflow `for` body is in scope after it", () => {
  it("no longer reports the binding as unknown", async () => {
    expect(await errorCodes(sys("node"))).not.toContain("loom.workflow-foreach-unknown-binding");
  });

  it("validates clean", async () => {
    expect(await errorCodes(sys("node"))).toEqual([]);
  });

  it("a genuinely unbound name in the loop IS still reported", async () => {
    // The fix records real bindings; it does not stop the check working.  A
    // relaxation that swallowed the whole diagnostic would pass the two
    // assertions above and be worthless.
    const bogus = sys("node").replace(LOOP, "for l in ls { q.consume(l.qty) }");
    expect(await errorCodes(bogus)).toContain("loom.workflow-foreach-unknown-binding");
  });
});

// The same op-call binding check one level further down: a body nested inside
// a `for` body (here a second `for`) is checked too, with its own loop
// variable bound.  The nested-body check used to look only at its own top
// level, so an op-call on an unbound name two levels down validated clean.
describe("a body nested inside a `for` body is checked the same way", () => {
  const nested = (inner: string) =>
    sys("node").replace(LOOP, `for l in ls { for m in ls { ${inner} } }`);

  it("an op-call on a name bound by the inner loop validates clean", async () => {
    const src = nested("let p = Part.get(m.partId)  p.consume(m.qty)");
    expect(src).toContain("for m in ls");
    expect(await errorCodes(src)).not.toContain("loom.workflow-foreach-unknown-binding");
  });

  it("an op-call on an unbound name two levels down IS reported", async () => {
    expect(await errorCodes(nested("q.consume(m.qty)"))).toContain(
      "loom.workflow-foreach-unknown-binding",
    );
  });
});
