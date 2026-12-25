// Claims-eval defect D1, frontend half.  A field (or workflow param) typed by
// an enum declared in a SIBLING context is legal, and enrichment records the
// sibling's enums on `ctx.siblingEnums` — but the frontend form emitters
// resolved the name against the context's OWN `ctx.enums`, missed, and took
// their silent fallback:
//
//   react    `defaultValues: { kind: "" }` (tsc error against the z.enum
//            request schema) and a `<TextInput>` instead of the enum `<Select>`
//   angular  an enum `<mat-select>` with NO options
//
// The same held for a workflow form whose param is the sibling enum (the
// eval's File Claim form).  Fixed by resolving through `enumPool(ctx)`; the
// census in `test/system/enum-pool-census.test.ts` keeps new sites honest.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";

/** `ui` is `framework: <fw>, design: …`: the framework goes on the ui, the
 *  rest on the `web` deployable. */
const src = (ui: string): string => {
  const [, fw, rest] = /^framework: (\w+)(.*)$/.exec(ui)!;
  return bindUiApis(`
system R {
  subdomain S {
    context A has handlers {
      published enum Kind { Fire, Theft }
      aggregate Pol has crud { name: string  derived display: string = name }
    }
    context B has handlers {
      aggregate Clm has crud { kind: A.Kind  title: string  derived display: string = title }
      command FileClm { kind: A.Kind  title: string }
      commandHandler FileClmHandler(cmd: FileClm): Clm id {
        let o = Clm.create(kind: cmd.kind, title: cmd.title)
        return o.id
      }

      workflow fileClm transactional {
        create(kind: A.Kind, title: string) {
          send FileClm { kind: kind, title: title }
        }
      }
    }
  }
  ui W has scaffold(subdomains: [S]) { framework: ${fw} }
  storage primary { type: postgres }
  resource a { for: A, kind: state, use: primary }
  resource b { for: B, kind: state, use: primary }
  api SApi has routes(of: S)
  deployable api { platform: node, contexts: [A, B], dataSources: [a, b], port: 3000, serves: SApi }
  deployable web { platform: web ${rest.includes("design:") ? "" : "design: mantine"}${rest}, targets: api, ui: W, port: 3001 }
}
`);
};

function bySuffix(files: Map<string, string>, suffix: string): string {
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  if (!key) throw new Error(`no generated file ending in ${suffix}`);
  return files.get(key)!;
}

describe("a sibling-context enum renders as an enum on the frontends", () => {
  it("react: create + workflow forms default to the first member and render the enum Select", async () => {
    const files = await generateSystemFiles(withPlurals(src("framework: react, design: mantine")));
    for (const [page, testId] of [
      ["pages/clms/new.tsx", "clms-new-input-kind"],
      ["pages/workflows/file-clm.tsx", "workflow-file_clm-input-kind"],
    ] as const) {
      const tsx = bySuffix(files, page);
      expect(tsx, page).toContain('defaultValues: { kind: "Fire", title: "" }');
      expect(tsx, page).toMatch(
        new RegExp(
          // The label and option labels are identity-keyed (`B.Clm.field.kind`,
          // `A.ClaimKind.value.Fire`): the sibling enum keeps its own context.
          `<Select label=\\{ t\\("\\w+\\.\\w+\\.field\\.kind", "Kind"\\) \\} data-testid="${testId}" data=\\{ \\(\\["Fire","Theft"\\]\\)\\.map`,
        ),
      );
      expect(tsx, page).not.toMatch(/<TextInput label=\{ t\("\w+\.\w+\.field\.kind"/);
    }
  });

  it("angular: the enum select lists the sibling enum's members", async () => {
    const files = await generateSystemFiles(
      withPlurals(src("framework: angular, design: angularMaterial")),
    );
    for (const page of ["clm-new.component.ts", "file-clm-workflow.component.ts"]) {
      expect(bySuffix(files, page), page).toContain('<mat-select formControlName="kind"');
      // The option labels are identity-keyed under the enum's own context
      // (`A.Kind.value.Fire`), not the form's (`B`).
      expect(bySuffix(files, page), page).toMatch(
        /<mat-select formControlName="kind"[^>]*><mat-option value="Fire">\{\{ t\("A\.Kind\.value\.Fire", "Fire"\) \}\}<\/mat-option><mat-option value="Theft">\{\{ t\("A\.Kind\.value\.Theft", "Theft"\) \}\}<\/mat-option><\/mat-select>/,
      );
    }
  });
});
