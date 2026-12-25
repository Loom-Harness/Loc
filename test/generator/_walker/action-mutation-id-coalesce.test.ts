// The `Action(<instance>.<op>)` mutation hoist must pass a `string`, not a
// `string | undefined`.
//
// The shared walker (`_walker/primitives/controls.ts`) optional-chains the
// receiver because on a byId Detail page it IS the query `data` — `undefined`
// until the fetch resolves, and dereferencing `.id` of pending data crashes
// React on mount.  But `use<Op><Agg>` is generated as `(id: string)`, so the
// `undefined` that `?.` admits is a TS2345 on the page unless the hoist
// coalesces it, the way every SIBLING hoist on the same page (`update`,
// `restore` — which go through `routeIdExpr`'s `id ?? ""`) does.
//
// Covered on React, the frontend that renders a page's api reads.
//
// The receiver here must be a QUERY BINDING, not a component prop — a prop is
// typed non-optional, so `props.order?.id` is already `string` and the defect
// is invisible.  The scaffolded Detail page is the shape that exposes it, and
// the fixture composes the real `softDeletable, softDelete` stdlib pair so the
// macro-built `Action(data.softDelete, then: navigate(…))` is what gets walked.
//
// Mutation-proved: restoring `const idExpr = \`${…}?.id\`` (no `?? ""`) in
// `controls.ts` fails the assertion.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SYS = bindUiApis(`
system Soft {
  subdomain Work {
    context W has handlers {
      aggregate Project is softDeletable has crud, softDelete {
        name: string
        derived display: string = name
      }
    }
  }
  api WorkApi has routes(of: Work)
  ui WebApp has pages(of: [WorkApi]), home {
    framework: react
  }
  storage primary { type: postgres }
  resource wState { for: W, kind: state, use: primary }
  deployable api {
    platform: node
    contexts: [W]
    dataSources: [wState]
    serves: WorkApi
    port: 4501
  }
  deployable web {
    platform: web design: shadcn
    targets: api
    ui: WebApp
    port: 4502
  }
}
`);

function find(files: Map<string, string>, suffix: string): string {
  for (const [k, v] of files) if (k.endsWith(suffix)) return v;
  throw new Error(`no file ending ${suffix}; got ${[...files.keys()].join(", ")}`);
}

/** The generated client's own hook signature — the half of the mismatch that
 *  makes an un-coalesced argument a type error.  Asserted so the test fails
 *  loudly if the client ever starts accepting `string | undefined` (at which
 *  point the page assertions below would be pinning a shape that no longer
 *  proves anything). */
const HOOK_SIGNATURE = "export function useSoftDeleteProject(id: string) {";

describe("Action mutation hoist coalesces the optional-chained receiver id", () => {
  it("react: the scaffolded Detail page hoists a `string`, not `string | undefined`", async () => {
    const files = await generateSystemFiles(withPlurals(SYS));
    // Half one of the mismatch: the hook demands a non-optional id.
    expect(find(files, "api/project.ts"), "client hook signature changed").toContain(
      HOOK_SIGNATURE,
    );

    const src = find(files, "src/pages/projects/detail.tsx");
    // Half two: the page must satisfy it.
    expect(src, "uncoalesced Action id hoist").toContain(
      'const softDeleteProject = useSoftDeleteProject(project.data?.id ?? "");',
    );
    // The uncoalesced spelling, which the containment above would not exclude
    // if the coalesce were appended somewhere else on the line.
    expect(src).not.toContain("useSoftDeleteProject(project.data?.id)");

    // The `?.` itself must SURVIVE — the coalesce is not licence to drop the
    // guard that keeps the page from dereferencing pending query data.
    expect(src, "optional chain dropped").toMatch(/\bproject(?:ById)?\.data\?\.id/);

    // Control: a sibling hoist on the same page coalesces the route id the
    // same way, so this is one convention, not a fallback of its own.
    expect(src).toMatch(/useRestoreProject\(id \?\? ""\)/);
  });
});
