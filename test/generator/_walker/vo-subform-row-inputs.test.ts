import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// A value-object collection's ROW sub-fields render like the same types do at
// top level.
//
// In a `Leg[]` row, `voyage: Voyage id` is a picker, `loadTime: datetime` a
// date-time input, and each sub-field reports its own validation error.  All
// three come from one place: the `field-input-array` row arm renders each row
// VM's own `template`, which `prepareFormFieldVM` computes the way it does for a
// flat field.  `idTargetsInFields` descends `array → valueobject → id`, so the
// page hoists the pickers' queries; the "hook is read" assertion below is what
// proves the row uses them rather than fetching options and discarding them.
//
// Two TS-side seams go with the template, and neither shows in the markup:
//   - `needsController` covers an array whose row mounts a wrapper;
//   - `registerFormFieldImports` walks `rowFields`, so the picker's own pack
//     import is present.
//
// Fast suite: no docker, no LOOM_* env — pure in-memory generation.  The
// compile half (`tsc --noEmit` against the generated project's real deps) is
// the `generated-react-build` gate.
// ---------------------------------------------------------------------------

const SOURCE = `
system Freight {
  subdomain Ops {
    context Shipping has handlers {
      aggregate Location is optimisticallyConcurrent, has crud { code: string  derived display: string = code }
      aggregate Voyage is optimisticallyConcurrent, has crud { ref: string  derived display: string = ref }
      valueObject Leg { voyage: Voyage id  loadLocation: Location id  loadTime: datetime }
      aggregate Cargo is optimisticallyConcurrent, has crud { tracking: string  legs: Leg[] }
    }
  }
  api OpsApi has routes(of: Ops)
  ui Web has pages(of: [OpsApi]), home { }
  storage pg { type: postgres }
  resource st { for: Shipping, kind: state, use: pg }
  deployable api { platform: node, contexts: [Shipping], dataSources: [st], serves: OpsApi, port: 4000 }
  deployable web { platform: web, targets: api, ui: Web { OpsApi: api }, port: 3000, design: shadcn }
}
language Domain { term Location { plural: Locations } term Voyage { plural: Voyages } term Cargo { plural: Cargos } }
`;

/** The scaffolded Create page — where the `Leg[]` subform is rendered. */
async function cargoNewPage(): Promise<string> {
  const files = await generateSystemFiles(SOURCE);
  const entry = [...files.entries()].find(([p]) => p.endsWith("pages/cargos/new.tsx"));
  expect(entry, "expected a scaffolded cargos/new.tsx").toBeDefined();
  return entry?.[1] ?? "";
}

describe("value-object subform rows render per type, not as free text (react/shadcn)", () => {
  it("an `X id` row sub-field binds the hoisted picker query", async () => {
    const page = await cargoNewPage();

    // The row must exist at all, or everything below is vacuous.
    expect(page, "no Leg row was emitted").toContain("legs.${index}.voyage");

    // The hoisted query is READ inside the row.  A `toContain("voyages")` would
    // pass on the `const` line alone.
    expect(
      page.match(/\bvoyages\.data\b/g)?.length ?? 0,
      "`voyages` is declared but never read — the page fetches the picker options " +
        "and throws them away",
    ).toBeGreaterThan(0);
    expect(page.match(/\blocations\.data\b/g)?.length ?? 0).toBeGreaterThan(0);

    // …and it is bound as a picker, not spliced into a text input.
    // The options hook returns a bare array, so the row reads `.data` itself.
    expect(page).toContain("(voyages.data ?? [])");
    expect(page).not.toMatch(/voyages\w*\.data\?\.items/);
  });

  it("a `datetime` row sub-field renders the date-time input", async () => {
    const page = await cargoNewPage();
    const at = page.search(/<DateTimeInput\b/);
    expect(at, "no date-time input anywhere on the page").toBeGreaterThan(-1);
    expect(
      page.slice(Math.max(0, at - 600), at + 600),
      "the date-time input is not the `loadTime` row sub-field",
    ).toContain("loadTime");
  });

  it("every row sub-field reports its own validation error", async () => {
    const page = await cargoNewPage();
    // The fields report through `<FormMessage />` inside a `FormField` bound to
    // the row's indexed path.
    const field = page.slice(page.indexOf("name={`legs.${index}.loadTime`}"));
    expect(field.length, "no field bound at the row path").toBeGreaterThan(1);
    expect(field.slice(0, field.indexOf("</FormItem>"))).toContain("<FormMessage />");
  });

  it("the row picker's wrapper is imported", async () => {
    const page = await cargoNewPage();
    // `FormField` is the wrapper the row picker mounts; a page that renders one
    // without importing it emits a file that cannot build.
    expect(page).toMatch(/import \{[^}]*\bFormField\b[^}]*\} from "@\/components\/ui\/form"/);
  });
});
