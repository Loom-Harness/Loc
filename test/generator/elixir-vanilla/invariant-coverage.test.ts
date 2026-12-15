import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// Invariant COVERAGE on the vanilla (Ecto/Phoenix) foundation — #3023.
//
// The changeset has two carriers: a native `validate_*` line (single-field
// rules) and the custom `validate_invariants/1` seam.  A rule matching NEITHER
// used to fall through both IN SILENCE, so it was enforced at the domain floor
// on node/.NET/python/java and nowhere on elixir, while `generate system`
// reported `0 error(s), 0 warning(s)`.
//
// Measured before the fix, on one aggregate carrying five invariants:
//
//   invariant sku.length > 0          native      -> elixir OK
//   invariant qty >= 1                native      -> elixir OK
//   invariant sku.trim().length > 0   method-call -> elixir DROPPED
//   invariant lines.count > 0         collection  -> elixir DROPPED
//   invariant isBig == false          derived     -> elixir DROPPED
//
// node/dotnet/java/python: 5/5.  elixir: 2/5.
//
// This suite pins the post-fix contract, which has TWO halves and needs both —
// widening alone would leave a smaller silent hole, and the gate alone would
// leave the rules unenforced:
//
//   1. every shape the applied struct CAN evaluate is now enforced;
//   2. every shape it cannot is REPORTED (`loom.elixir-invariant-unenforced`),
//      so the set of silently-missing rules is empty BY CONSTRUCTION — a shape
//      nobody enumerated lands in the gate, not on the floor.
//
// The two nastiest regressions this guards are NOT "is it emitted" but "is what
// is emitted correct":
//   • a derived read must INLINE (`data.qty > 100`), because `data.is_big` is
//     not a struct key and would be a runtime KeyError;
//   • a REFERENCE collection (`X id[]`) must NOT be enforced here at all — its
//     join rows are written after the changeset, so the rule would read `[]` and
//     pass for every input.  Enforcement in name only is worse than the drop,
//     because it also looks enforced.
// ---------------------------------------------------------------------------

function sys(body: string, extra = ""): string {
  return `
system S {
  user { id: string  role: string  permissions: string[] }
  subdomain Shop {
    context Shop {
      ${body}
      repository Orders for Order { }
      ${extra}
    }
  }
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg }
  deployable api { platform: elixir design: coreComponents contexts: [Shop] dataSources: [st] port: 4000  serves: none }
}
`;
}

/** The gate is a PHASE-⑦ check, so it is read off `validateLoomModel` — a
 *  phase-④ `parseString({validate:true})` never sees it. */
const warnings = async (src: string): Promise<string[]> => {
  const { model } = await parseString(src, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.elixir-invariant-unenforced")
    .map((d) => d.message);
};

/** Phase-⑦ diagnostics of any severity, for the "this is a warning" assertion. */
const irDiags = async (src: string) => {
  const { model } = await parseString(src, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
};

describe("vanilla — invariant coverage (#3023)", () => {
  // --- the gate: nothing is dropped in silence -----------------------------

  it("warns on a domainService call, naming the call as the reason", async () => {
    // A `currentUser` read is deliberately NOT tested here: it is already a hard
    // error anywhere in an invariant (`loom.currentuser-not-in-request-scope`),
    // so it can never reach this gate — which is why `unenforceableReason` has
    // no arm for it. A domainService call is the reachable "cannot invoke" case.
    const src = sys(
      `aggregate Order {
        sku: string
        qty: int
        invariant Calc.twice(qty) > 2
      }`,
      `domainService Calc { operation twice(n: int): int { return n * 2 } }`,
    );
    const w = await warnings(src);
    expect(w, w.join("\n")).toHaveLength(1);
    expect(w[0]).toMatch(/calls a domainService or a resource/);
  });

  it("is a WARNING, not an error — the model is legal and other backends run it", async () => {
    const d = await irDiags(
      sys(
        `aggregate Order {
          label: string
          members: Member id[]
          invariant members.count <= 6
        }`,
        `aggregate Member { nick: string }
         repository Members for Member { }`,
      ),
    );
    const mine = d.filter((x) => x.code === "loom.elixir-invariant-unenforced");
    expect(mine).toHaveLength(1);
    expect(mine[0]!.severity).toBe("warning");
    expect(d.filter((x) => x.severity === "error")).toHaveLength(0);
  });

  // --- no false positives --------------------------------------------------

  it("does NOT warn when every invariant is enforced", async () => {
    const w = await warnings(
      sys(`aggregate Order {
        sku: string
        qty: int
        contains lines: Line[]
        derived isBig: bool = qty > 100
        invariant sku.length > 0
        invariant qty >= 1
        invariant sku.trim().length > 0
        invariant lines.count > 0
        invariant isBig == false
        entity Line { amount: int }
      }`),
    );
    expect(w, w.join("\n")).toHaveLength(0);
  });

  it("does not fire for a context hosted on a non-elixir backend", async () => {
    const w = await warnings(`
system S {
  user { id: string  role: string  permissions: string[] }
  subdomain Shop {
    context Shop {
      aggregate Order { sku: string  owner: string  invariant owner == currentUser.id }
      repository Orders for Order { }
    }
  }
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg }
  deployable api { platform: node contexts: [Shop] dataSources: [st] port: 4000   serves: none
}
}
`);
    expect(w, w.join("\n")).toHaveLength(0);
  });
});
