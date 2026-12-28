// A field (or workflow param) typed by an enum declared in a SIBLING context is
// legal, and enrichment records the sibling's enums on `ctx.siblingEnums`.  A
// form emitter that resolves the name against the context's OWN `ctx.enums`
// misses and takes a silent fallback: `defaultValues: { kind: "" }` (a tsc error
// against the z.enum request schema) and a text input instead of the enum
// select.  Resolution goes through `enumPool(ctx)`; the census in
// `test/system/enum-pool-census.test.ts` keeps new sites honest.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";

const SRC = bindUiApis(`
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

      workflow fileClm transactional: default {
        create(kind: A.Kind, title: string) {
          send FileClm { kind: kind, title: title }
        }
      }
    }
  }
  ui W has pages(of: [SApi]), home { framework: react }
  storage primary { type: postgres }
  resource a { for: A, kind: state, use: primary }
  resource b { for: B, kind: state, use: primary }
  api SApi has routes(of: S)
  deployable api { platform: node, contexts: [A, B], dataSources: [a, b], port: 3000, serves: SApi }
  deployable web { platform: web design: shadcn, targets: api, ui: W, port: 3001 }
}
`);

function bySuffix(files: Map<string, string>, suffix: string): string {
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  if (!key) throw new Error(`no generated file ending in ${suffix}`);
  return files.get(key)!;
}

describe("a sibling-context enum renders as an enum on the frontend", () => {
  it("react: create + workflow forms seed no value and render the enum's select", async () => {
    const files = await generateSystemFiles(withPlurals(SRC));
    for (const [page, testId] of [
      ["pages/clms/new.tsx", "clms-new-input-kind"],
      ["pages/workflows/file-clm.tsx", "workflow-file_clm-input-kind"],
    ] as const) {
      const tsx = bySuffix(files, page);
      expect(tsx, page).toContain('defaultValues: { kind: undefined!, title: "" }');
      // The option labels are identity-keyed under the enum's own context
      // (`A.Kind.value.Fire`), not the form's (`B`).
      expect(tsx, page).toContain(`<SelectTrigger data-testid="${testId}">`);
      expect(tsx, page).toContain("KIND_VALUES.map(");
      expect(tsx, page).toContain("{ kindLabel(value) }");
    }
    const enums = bySuffix(files, "lib/enums.ts");
    expect(enums).toContain('export const KIND_VALUES = ["Fire", "Theft"];');
    expect(enums).toContain('Fire: t("A.Kind.value.Fire", "Fire"),');
  });
});
