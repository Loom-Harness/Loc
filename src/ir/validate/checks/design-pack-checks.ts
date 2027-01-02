// ---------------------------------------------------------------------------
// Custom design packs are LOADED and checked before codegen.
//
// `design: "<path>"` names a user-supplied pack directory.  The AST validator
// cannot open it (it runs in the browser too) and says only
// `loom.design-pack-custom-unchecked`; every way the pack can be malformed —
// no `pack.json`, no `emits`, a missing `.hbs`, an unknown `stack`, a missing
// required primitive, a bad or undeclared chrome string, an ICU hole in a HEEx
// template, a `shellFiles` key not in `emits`, a template that does not parse —
// would otherwise surface as an uncoded crash out of the pack loader.
//
// Phase ⑦ is pure, so it does not read the disk itself: the host hands it a
// `DesignPackInspector` (the CLI passes `fsDesignPackInspector`), and the
// inspector's defect list is the SAME one the loader refuses on
// (`src/generator/_packs/pack-defects.ts`, vocabulary in
// `src/util/design-pack-defects.ts`).  With no inspector — the browser
// playground, the in-memory `src/api/` toolkit — the check is skipped and the
// AST warning is the whole story, exactly as before.
//
// One error per deployable: a format that does not match the framework is
// `loom.design-pack-format-mismatch` (the code a built-in pack of the wrong
// format gets, and every other defect follows from it); anything else is one
// `loom.design-pack-invalid` naming the defects.  A template the pack may leave
// out (one of a frozen pack it was made from) is a defect only where the ui
// renders through it.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  builtinPackNamesForFormat,
  expectedFrameworkFor,
  expectedPackFormatFor,
} from "../../../language/validators/data/platform-rules.js";
import { parseBuiltinDesignRef } from "../../../util/builtin-formats.js";
import {
  type DesignPackInspector,
  describePackDefects,
  type PackDefect,
} from "../../../util/design-pack-defects.js";
import { snake } from "../../../util/naming.js";
import { FRAME_PRIMITIVES } from "../../../util/post-freeze-constructs.js";
import { controlTemplates } from "../../plan/filter-controls.js";
import type { EnrichedDeclaredSystemIR, ExprIR, UiIR } from "../../types/loom-ir.js";
import { allUiBodies } from "../../util/bodies.js";
import { bodyUsesPrimitive } from "../../util/uses-primitive.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** One defect per template a frame or a filter control of `ui` renders with and
 *  the pack leaves out. */
function unwrittenButUsed(ui: UiIR, unwritten: readonly string[]): PackDefect[] {
  const bodies: ExprIR[] = [];
  allUiBodies(ui, (b) => {
    if (b.form === "expr") bodies.push(b.expr);
  });
  const templates = FRAME_PRIMITIVES.filter((name) =>
    bodies.some((b) => bodyUsesPrimitive(b, name)),
  ).map((name) => [name, `primitive-${snake(name).replaceAll("_", "-")}`] as const);
  const used = new Map([...bodies.flatMap(controlTemplates), ...templates].map(([n, t]) => [t, n]));
  return [...used].flatMap(([template, name]) => {
    if (!unwritten.includes(template)) return [];
    return [
      {
        kind: "required-missing" as const,
        message: `missing template ${template}, which ui '${ui.name}' renders \`${name}\` with (declare it in pack.json's \`emits\` map)`,
      },
    ];
  });
}

export function validateCustomDesignPacks(
  sys: EnrichedDeclaredSystemIR,
  inspect: DesignPackInspector | undefined,
  diags: LoomDiagnostic[],
): void {
  if (inspect === undefined) return;
  for (const d of sys.deployables) {
    const design = d.design;
    if (design === undefined || parseBuiltinDesignRef(design) !== null) continue;
    const framework = d.uiFramework ?? expectedFrameworkFor(d.platform, !!d.uiName);
    const expectedFormat = expectedPackFormatFor(framework);
    // Feliz (a daisyUI theme name) and Flutter (no pack at all) have no `.hbs`
    // pack pipeline; their `design:` is checked by the AST validator.
    if (expectedFormat === undefined) continue;
    const inspection = inspect(design, d.designBaseDir);
    if (inspection === null) continue;
    const source = `${sys.name}/${d.name}`;
    if (inspection.format !== undefined && inspection.format !== expectedFormat) {
      diags.push({
        severity: "error",
        message: diagMessage("loom.design-pack-format-mismatch", {
          design,
          actualFormat: inspection.format,
          framework,
          expectedFormat,
          menu: builtinPackNamesForFormat(expectedFormat),
        }),
        source,
        code: "loom.design-pack-format-mismatch",
      });
      continue;
    }
    const ui = sys.uis.find((u) => u.name === d.uiName);
    const defects = [
      ...inspection.defects,
      ...(ui ? unwrittenButUsed(ui, inspection.unwritten ?? []) : []),
    ];
    if (defects.length === 0) continue;
    diags.push({
      severity: "error",
      message: diagMessage("loom.design-pack-invalid", {
        design,
        name: d.name,
        defects: describePackDefects(defects),
      }),
      source,
      code: "loom.design-pack-invalid",
    });
  }
}
