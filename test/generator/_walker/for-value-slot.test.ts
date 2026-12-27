// ---------------------------------------------------------------------------
// A `For` that SPLICES a list may only do so where the slot IS a list (Feliz).
//
// `For { each: …, x => … }` lowers to a splice on the two expression targets:
// `yield!` (F#) and `...` (Dart).  Both are legal ONLY inside a list literal —
// F# reports FS0747 for a `yield!` outside a list/array/sequence expression,
// and a Dart spread outside a collection literal does not parse at all.  A
// ternary branch or a `match` arm takes ONE element, so a splice there is an app
// that fails to build while `ddd parse` reports `0 error(s), 0 warning(s)`.
//
// The walker says which slot a child lands in (`ChildSlot`), and each target
// answers for itself.  These are end-to-end gates on purpose: a unit test on
// `renderForEach` would prove the target obeys the flag but not that the WALKER
// sets it.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

/** One page body on Feliz. */
function sys(body: string): string {
  return bindUiApis(`
    system Shop {
      subdomain Sales {
        context Orders has handlers {
          aggregate Order { code: string }
        }
      }
      api SalesApi has routes(of: Sales)
      storage pg { type: postgres }
      resource ordersState { for: Orders, kind: state, use: pg }
      ui WebApp {
        framework: feliz
        page Listing {
          route: "/orders"
          state { flag: bool = true  codes: string[] = ["a", "b"] }
          body: ${body}
        }
      }
      deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
      deployable web { platform: feliz design: corporate targets: api ui: WebApp port: 3000 }
    }
  `);
}

const ITEM = `For { each: codes, o => Text { o } }`;

async function emitted(body: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(sys(body)));
  const hit = [...files].find(([p]) => p.endsWith("src/App.fs"));
  if (!hit) throw new Error(`no src/App.fs emitted; got ${[...files.keys()].join(", ")}`);
  return hit[1];
}

describe("feliz: `For` splices only into a list slot", () => {
  it("a ternary branch takes ONE element, not a `yield!`", async () => {
    const fs = await emitted(`flag ? ${ITEM} : Text { "off" }`);
    expect(fs).toContain("React.fragment (model.Codes |> List.map (fun o ->");
    expect(fs).not.toContain("yield!");
  });

  it("a `match` arm takes ONE element, not a `yield!`", async () => {
    const fs = await emitted(`match {
         flag == true => ${ITEM}
         else => Text { "off" }
       }`);
    expect(fs).toContain("React.fragment (model.Codes |> List.map (fun o ->");
    expect(fs).not.toContain("yield!");
  });
});
