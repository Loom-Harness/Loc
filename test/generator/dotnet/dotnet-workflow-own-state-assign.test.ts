// Workflow own-state mutation (workflow.md, "handle = own-state mutation") on
// .NET.  A `field := value` in a workflow body targeting one of the workflow's
// OWN state fields writes onto the loaded correlation-state row
// (`state.<Field>`, PascalCase) — flushed by the handler's SaveAsync at exit.
import { describe, expect, it } from "vitest";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/index.js";

// Scalar COMPOUND own-state mutation (`field += value` / `field -= value`).  It
// lowers to the same `assign` node with the value rewritten to a `binary` over
// the current value, so the `state.<Field> = <expr>` emitter renders the
// read-modify-write off the shared expression renderer — int as `+`/`-`, money
// as `decimal` `+`/`-`.
const COMPOUND_SRC = `
  system S {
    subdomain C {
      context C {
        aggregate Order {
          status: string
          operation place() { status := "Placed"  emit OrderPlaced { order: id, at: now() } }
        }
        repository Orders for Order {}
        event OrderPlaced { order: Order id, at: datetime }
        channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
        workflow OrderFulfillment {
          orderId: Order id
          attempts: int
          total: money
          create(p: OrderPlaced) by p.order { attempts += 1  total -= money("5.00") }
        }
      }
    }
    api A from C
    storage pg { type: postgres }
    resource sagaState { for: C, kind: state, use: pg }
    deployable d { platform: dotnet  contexts: [C]  dataSources: [sagaState]  serves: A  port: 4000 }
  }
`;

describe(".NET workflow own-state compound assignment", () => {
  it("emits decimal arithmetic for a money `total -= money(...)`", async () => {
    const files = await generateSystemFiles(COMPOUND_SRC);
    const handler = dotnetFile(files, "OrderFulfillmentStartOrderPlacedHandler.cs");
    expect(handler).toContain("state.Total = state.Total - 5.00m;");
  });
});
