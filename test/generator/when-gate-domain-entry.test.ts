// M-T6.38 — a `when` state gate is enforced at the DOMAIN-METHOD entry, not
// only at the route.
//
// Every caller of the domain method meets the gate: the route's handler, the
// handler of a command a workflow or reaction sends, an `extern` command
// handler, the LiveView action seam.  A gate at the route alone would let the
// others write in silence, with no 409 and no log — the absence of a refusal,
// which a wire-shape differential cannot see (the request that should have been
// refused is never made over HTTP).  The route keeps its own pre-load check, so
// the HTTP answer (409 + problem envelope) is produced before the aggregate is
// touched.
//
// Why one shared test rather than five: the claim is a PARITY claim — the gate
// has to be an invariant of the domain method on every backend, or a model
// written once against a five-target system silently means different things per
// target.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** A `when`-gated operation beside an ungated one. */
const SOURCE = (platform: string) => `
system GateProbe {
  subdomain Sales {
    context Orders has handlers {
      enum St { Draft, Shipped, Cancelled }
      aggregate Order has crud {
        code: string
        status: St
        operation place() {
          status := St.Shipped
        }
        operation cancel() when this.status != St.Shipped and this.status != St.Cancelled {
          status := St.Cancelled
        }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource salesState { for: Orders, kind: state, use: primary }
  deployable api {
    platform: ${platformSource(platform)}
    contexts: [Orders]
    dataSources: [salesState]
    serves: SalesApi
    port: 8080
  }
}

language Domain { term Order { plural: Orders } }
`;

/** The refusal detail — one derived rule, byte-identical on all five
 *  (`domain-denial-detail-parity.test.ts` pins that half). */
const DETAIL = "operation 'cancel' is not allowed in the current state of Order.";

/** Per-backend: where the DOMAIN method lives. */
const BACKENDS: {
  platform: string;
  /** The file holding the aggregate's operation methods. */
  domain: RegExp;
}[] = [
  {
    platform: "node",
    domain: /\/orders\/order\.ts$/,
  },
  {
    platform: "dotnet",
    domain: /\/Domain\/Orders\/Order\.cs$/,
  },
  {
    platform: "java",
    domain: /\/Order\.java$/,
  },
  {
    platform: "python",
    domain: /\/app\/domain\/order\.py$/,
  },
  {
    platform: "elixir",
    // Phoenix hosts the operation on the CONTEXT module, and has always gated
    // it there — the only backend that was already correct.
    domain: /\/lib\/[^/]+\/orders\.ex$/,
  },
];

async function pick(platform: string, path: RegExp): Promise<string> {
  const files = await generateSystemFiles(SOURCE(platform));
  const hit = [...files.entries()].find(([p]) => path.test(p));
  if (!hit) {
    throw new Error(
      `no emitted file matched ${path} for ${platform} — emitted:\n` +
        [...files.keys()].sort().join("\n"),
    );
  }
  return hit[1];
}

describe("M-T6.38 — the `when` state gate is a property of the domain method", () => {
  for (const b of BACKENDS) {
    it(`${b.platform}: the domain method refuses before it mutates`, async () => {
      const domain = await pick(b.platform, b.domain);
      expect(
        domain,
        "the `when` gate is missing from the domain method — every non-route " +
          "caller (workflow step, saga cascade, extern handler) then writes unrefused",
      ).toContain(DETAIL);
    });

    it(`${b.platform}: a PRIVATE gated operation is gated too`, async () => {
      // A private operation has no route — which is precisely why the gate has
      // to live on the method: the only callers it can have are in-system ones.
      // (The validator warns that a private `when` exposes no `can-<op>` query;
      // it does NOT mean the gate is inert.)
      const files = await generateSystemFiles(
        SOURCE(b.platform).replace("operation cancel() when", "private operation cancel() when"),
      );
      const hit = [...files.entries()].find(([p]) => b.domain.test(p));
      expect(hit?.[1]).toContain(DETAIL);
    });

    it(`${b.platform}: an ungated operation emits no refusal`, async () => {
      // `place()` carries no `when`, so the same domain file must not have
      // grown a gate for it — a backend that widened the predicate onto every
      // operation would fail here rather than at runtime.
      const domain = await pick(b.platform, b.domain);
      expect(domain).not.toContain("operation 'place' is not allowed in the current state");
    });
  }
});
