// React canonical-destroy consumption — the per-aggregate API module emits
// a `useDelete<Agg>` mutation hook, and the shared client gains an
// `api.delete` helper, ONLY when some served aggregate has a canonical
// (unnamed) destroy (declared or via `crud`).  Plain aggregates'
// modules — and projects with no hard-delete at all — stay byte-identical.
// Mirrors the Hono / .NET destroy slices.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const FIXTURE = `
  system S {
    subdomain Ops {
      context Ops has handlers {
        aggregate Widget is optimisticallyConcurrent, has crud {
          label: string
          size: int
        }
        aggregate Gadget is optimisticallyConcurrent { name: string }
      }
    }
    api OpsApi has routes(of: Ops)
    ui WebApp {
      page List {
        route: "/widgets"
        body: Stack {
          Heading { "Widgets" },
          Text { OpsApi.listWidgets().isLoading }
        }
      }
    }
    storage loomDb { type: postgres }
    resource opsState { for: Ops, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [Ops], dataSources: [opsState], serves: OpsApi, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: WebApp { OpsApi: api }, port: 3001 }
  }
`;

describe("React canonical-destroy → useDelete hook", () => {
  it("emits useDelete<Agg> for the crud aggregate", async () => {
    const files = await generateSystemFiles(withPlurals(FIXTURE));
    const mod = files.get("web/src/api/widget.ts");
    expect(mod, "widget.ts api module should be emitted").toBeDefined();
    expect(mod).toContain("export function useDeleteWidget()");
    expect(mod).toContain("await api.delete(`/widgets/${pathSegment(to.id)}`, headers);");
  });

  it("adds the api.delete helper to the shared client", async () => {
    const files = await generateSystemFiles(withPlurals(FIXTURE));
    const client = files.get("web/src/api/client.ts");
    // A write goes out under a key, as `post` does.
    expect(client).toMatch(
      /delete: \(path: string, headers\?: .*\n.*method: "DELETE", headers: \{ \[ATTEMPT_KEY\]: attemptKey\(\)/,
    );
  });

  it("does NOT emit useDelete for a plain aggregate (gating)", async () => {
    const files = await generateSystemFiles(withPlurals(FIXTURE));
    const mod = files.get("web/src/api/gadget.ts");
    if (mod) expect(mod).not.toContain("useDeleteGadget");
  });
});
