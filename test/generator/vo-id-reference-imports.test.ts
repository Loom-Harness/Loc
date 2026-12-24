// A VALUE OBJECT that names a type from ANOTHER emitted file.
//
// `renderTsType` maps an `id` type to `Ids.<Agg>Id`, a namespace that lives in
// `domain/ids.ts`.  The value-object emitter derived its import header from the
// VO's FIELDS and nothing else, and had no `Ids` arm at all — so
// `valueObject Berth { ship: Ship id }` emitted `domain/value-objects.ts` with
// ZERO import statements and `readonly ship: Ids.ShipId` inside it:
// `TS2503: Cannot find namespace 'Ids'`, twice (freight audit D3 / M-T6.64).
//
// This is the FAST half of the proof.  `corpus:vo-id-reference` owns whether
// the emitted projects actually BUILD on all five backends; this file owns the
// import HEADER, so a regression is a `npm test` failure in seconds rather than
// a compile-tier failure minutes later — and so the three type POSITIONS that
// can each name an id independently (a field, a `derived` type, a `function`
// parameter) are each pinned on their own, which no corpus fixture can do
// without three near-identical fixtures.
//
// The other four backends were already correct — python imports the id NewType,
// .NET collects `using`s over the same four positions, java wildcard-imports
// the ids package, elixir is untyped — so their assertions here are a
// REGRESSION guard on behaviour that already shipped, not a new claim.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { generateCorpusCasePyRoles as generateCorpusCase } from "../fixtures/corpus/harness.js";

const FEATURE = "vo-id-reference";

function fileEndingWith(files: Map<string, string>, suffix: string): string {
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  expect(hit, `no emitted file ends with ${suffix} — the probe is stale`).toBeDefined();
  return hit![1];
}

/** A one-context system whose sole value object names an id in exactly ONE
 *  rendered type position, so each position is proven to drive the import on
 *  its own.  `body` is spliced into `valueObject Berth { … }`. */
function systemWith(body: string): string {
  return `system Ports {
  subdomain Harbour {
    context Docking has handlers {
      aggregate Ship { name: string }
      valueObject Berth {
        ${body}
      }
      aggregate Dock has crud { name: string  berth: Berth }
    }
  }
  api DockingApi has routes(of: Harbour)
  storage primary { type: postgres }
  resource dockingState { for: Docking, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [Docking]
    dataSources: [dockingState]
    serves: DockingApi
    port: 4000
  }
}
language Domain { term Ship { plural: Ships } term Dock { plural: Docks } }
`;
}

describe("a value object holding a cross-aggregate reference imports its id type", () => {
  it("node: `docking/value-objects.ts` imports the Ids namespace it references", async () => {
    const src = fileEndingWith(
      await generateCorpusCase(FEATURE, "node"),
      "docking/value-objects.ts",
    );
    // The defect, stated as the thing that was missing.  Only type positions
    // reference it, so the derived import is type-only.
    expect(src).toContain('import type * as Ids from "./ids";');
    // …and the reference that made it necessary, in all three type positions.
    expect(src).toContain("readonly ship: Ids.ShipId;");
    expect(src).toContain("get assignedShip(): Ids.ShipId");
    expect(src).toContain("servesShip(other: Ids.ShipId)");
  });

  it("node: a scalar-only value object keeps an Ids-free header", async () => {
    // The other half of a CONDITIONAL import: adding it unconditionally would
    // be an equally valid way to make the case above pass, and would put a
    // dead import into nearly every generated project (the corpus is almost
    // entirely scalar-only VOs).
    const files = await generateSystemFiles(systemWith("position: int\n        label: string"));
    const src = fileEndingWith(files, "docking/value-objects.ts");
    expect(src).not.toContain("./ids");
  });

  it.each([
    ["a field", "ship: Ship id"],
    ["a `derived` type", "position: int\n        derived assignedShip: Ship id? = null"],
    [
      "a `function` parameter",
      "position: int\n        function servesShip(s: Ship id): bool = position > 0",
    ],
  ])("node: an id in %s alone drives the import", async (_label, body) => {
    const src = fileEndingWith(
      await generateSystemFiles(systemWith(body)),
      "docking/value-objects.ts",
    );
    expect(src).toContain('import type * as Ids from "./ids";');
    expect(src).toContain("Ids.ShipId");
  });

  it("node: a money-valued EXPRESSION drives the Decimal import with no money field", async () => {
    // The other half of the same rule, and the reason the header keys on the
    // rendered BODY as well as on the type positions: an invariant can produce
    // a `Decimal` with no `money` field anywhere on the value object.
    const src = fileEndingWith(
      await generateSystemFiles(`system Fees {
  subdomain Billing {
    context Billing has handlers {
      valueObject Fee {
        rate: int
        invariant money(rate) > money("5.00")
      }
      aggregate Bill is optimisticallyConcurrent, has crud { name: string  fee: Fee }
    }
  }
  api BillingApi has routes(of: Billing)
  storage primary { type: postgres }
  resource billingState { for: Billing, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [Billing]
    dataSources: [billingState]
    serves: BillingApi
    port: 4000
  }
}
language Domain { term Bill { plural: Bills } }
`),
      "billing/value-objects.ts",
    );
    expect(src).toContain('import Decimal from "decimal.js";');
    expect(src).toContain("new Decimal(this.rate)");
  });

  it("node: an invariant MESSAGE naming Decimal does not mint a dead import", async () => {
    // The body scan strips string literals before matching, so the prose in a
    // `because` message cannot pull in an import the code does not need.  This
    // is what makes the scan safe to widen from types to bodies.
    const src = fileEndingWith(
      await generateSystemFiles(
        systemWith("position: int\n        invariant berthPositive: position > 0"),
      ),
      "docking/value-objects.ts",
    );
    expect(src).not.toContain("decimal.js");
    expect(src).not.toContain("./ids");
  });
});
