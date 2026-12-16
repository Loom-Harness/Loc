// HEEx form — X id field renders as <.input type="select"> with
// mount-time options loading.
//
// Phase D Slice C from
// `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/platform-expansion-roadmap.md`.  Closes the second
// half of the walker TODO at `heex-walker.ts:1030`: T id types
// were falling through to text input.
//
// What this file pins:
//   1. An aggregate field with type `<Other> id` renders as
//      `<.input type="select" options={@<other_snake>_options}>` —
//      the options-list reference is by name; the actual list is
//      bound at mount/3.
//   2. The walker records the target aggregate on
//      `WalkResult.idOptionsBindings`; renderMount in liveview-emit.ts
//      iterates these and emits one
//      `socket |> assign(:<x_snake>_options, (case <Ctx>.list_<x_snake>s() do
//        {:ok, %{items: items}} -> items; {:ok, items} -> items; _ -> [] end)
//        |> Enum.map(...))` per binding (the paged findAll returns the
//        `%{items: …}` envelope; an abstract base stays a bare list).
//   3. The option-list maps each record to the id-as-label shape
//      `{to_string(r.id), r.id}` so the select stays functional (the right
//      value flows through on submit).
//   4. Non-id fields stay on their previous dispatch
//      (anti-regression).
//   5. Optional `X id?` still routes to select (the optional
//      wrapper unwraps before the id check).

import { describe, expect, it } from "vitest";
import { generateSystemFilesUnchecked } from "../../_helpers/index.js";

function findNewOrderHeex(files: Map<string, string>): string {
  for (const [path, content] of files) {
    if (path.endsWith("/new_order_live.ex")) return content;
  }
  throw new Error(
    `NewOrder LiveView not found. Files: ${[...files.keys()]
      .filter((p) => p.includes("live"))
      .slice(0, 5)
      .join(", ")}`,
  );
}

describe("HEEx form — `X id` field renders as <.input type='select'>", () => {
  it("falls back to id-as-label when target aggregate has no `derived display`", async () => {
    // No `derived display: string = ...` on Customer.  The walker
    // would still need a display for `string(<agg>)` semantics, but
    // for id-selects without one we fall back to showing the uuid as
    // the option label so the select stays functional (right value
    // flows through on submit).
    const files = await generateSystemFilesUnchecked(
      `
      system Demo {
        subdomain M {
          context C with scaffoldHandlers {
            aggregate Customer { name: string }
            repository Customers for Customer { }
            aggregate Order with crudish {
              customerId: Customer id
              derived display: string = "ord"
            }
            repository Orders for Order { }
          }
        }
        api DemoApi with scaffoldApi(of: M)
        ui DemoUi {
          page NewOrder { route: "/orders/new" body: CreateForm { of: Order } }
        }
        storage loomDb { type: postgres }
        resource cState { for: C, kind: state, use: loomDb }
        deployable phoenixApp {
          platform: elixir design: coreComponents, contexts: [C], dataSources: [cState], serves: DemoApi,
          ui: DemoUi, port: 4000
        }
      }
    `,
      "an id-ref to an aggregate with no `derived display` is exactly what " +
        "loom.ui-id-ref-no-display rejects — the uuid-label FALLBACK is the subject",
    );
    const heex = findNewOrderHeex(files);
    // Fallback {to_string(id), id} shape in the Enum.map over the vanilla
    // tuple-returning list fetch.
    expect(heex).toMatch(
      /\|> assign\(:customer_options, \(case [\w.]+\.list_customers\(\) do \{:ok, %\{items: items\}\} -> items; \{:ok, items\} -> items; _ -> \[\] end\) \|> Enum\.map\(fn r -> \{to_string\(r\.id\), r\.id\} end\)\)/,
    );
  });
});
