// An audited route must NOT dispatch domain events inside its own transaction.
//
// `audited` aggregates wrap the write in `db.transaction(async (tx) => …)` and
// hand the repository that `tx`.  `save()` dispatches at the end of its body —
// correct when it owns its handle, wrong there, because the ROUTE's transaction
// is still open.  The in-process dispatcher closes over the ROOT `db`, so an
// in-process subscriber that touches the database queries the very connection
// the open transaction holds: on a single-connection driver (the node
// behavioural leg's PGlite) that self-deadlocks, and on a pool it reads
// pre-commit state.
//
// It deadlocked rather than threw, which is why no error ever surfaced: the
// process simply stopped after `event_dispatched`. Only a runtime caller could
// find it, and this fixture had none until it was drained.
//
// A `work` holds what is raised in its transaction until the commit.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SOURCE = `system Depot {
  subdomain Ops {
    context Yard has handlers {
      event ParcelSent { parcel: Parcel id }
      aggregate Parcel is changeAudited, optimisticallyConcurrent {
        code: string
        operation send() {
          emit ParcelSent { parcel: id }
        }
      }
    }
  }

  api YardApi has routes(of: Ops)
  storage primary { type: postgres }
  resource yardState { for: Yard, kind: state, use: primary }

  deployable d {
    platform: node
    contexts: [Yard]
    dataSources: [yardState]
    serves: YardApi
    port: 4000
  }
}`;

describe("audited routes defer dispatch past their own transaction", () => {
  it("opens the repository on the transaction's work, which holds its events back", async () => {
    // Wiring: that a `work` sends events after its commit is the kit's (`test/kit`).
    const files = await generateSystemFiles(SOURCE);
    const routes = [...files.entries()].find(([p]) => p.endsWith("yard/dispatch.ts"));
    expect(routes, "no yard/dispatch.ts emitted").toBeDefined();
    const src = routes![1];
    expect(src).toMatch(
      /await work\.transaction\(async \(work\) => \{\n\s+const parcelRepository: HandedParcelRepository = new ParcelRepository\(work\);/,
    );
    expect(src).not.toMatch(/\bevents\b|ambientWork/);
  });
});
