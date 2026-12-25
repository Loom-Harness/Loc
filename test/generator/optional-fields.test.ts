// Optional fields must not emit a null dereference — Angular + Svelte.
//
// M-FT.22 / finding S9.  `Budget?` ships `budget: null` on the wire, so the
// scaffolded detail page's flattened leaf row (`p.budget.amount`) throws at
// runtime on every record without one.  React and Vue bundle it green because
// their build never type-checks a page; the two frontends that DO type-check
// theirs fail outright — `ng build` with TS2531 "Object is possibly 'null'",
// svelte-check with "'projectById.data.budget' is possibly 'null' or
// 'undefined'".  Same shape for a `File?`: Angular's `fieldInput` matched on
// the RAW field type, so an optional File missed the File arm (and its
// `FileRef` / `api` / `AbstractControl` imports) while the control it emitted
// was still typed `FormControl<FileRef | null>` — TS2304 twice.
//
// This is the FAST guard.  The full proof is the build tier
// (`LOOM_ANGULAR_BUILD_CASE=optional:…`, `LOOM_SVELTE_BUILD_CASE=…
// optional-fields.ddd:…`), which runs the real type-checkers; these assertions
// are what fail in seconds when a refactor drops the guard.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { livePages } from "../_helpers/live-pages.js";
import { withPlurals } from "../_helpers/plurals.js";

const SOURCE = (framework: "angular" | "svelte" | "react" | "vue", design: string) =>
  livePages(
    bindUiApis(`
  system OptFields {
    subdomain Core {
      context Tracking has handlers {
        valueObject Budget {
          amount: decimal
          currency: string
        }
        aggregate Project is optimisticallyConcurrent, has crud {
          name: string
          note: string?
          budget: Budget?
          attachment: File?
          derived display: string = name
          operation fund(amount: decimal, currency: string) {
            budget := Budget { amount: amount, currency: currency }
          }
        }
      }
    }
    api TrackingApi has routes(of: Core)
    ui WebApp has scaffold(subdomains: [Core], api: [TrackingApi]) {
      framework: ${framework}
    }
    storage primary { type: postgres }
    storage blobs { type: localDisk }
    resource trackingState { for: Tracking, kind: state, use: primary }
    resource trackingFiles { for: Tracking, kind: objectStore, use: blobs }
    deployable api {
      platform: node
      contexts: [Tracking]
      dataSources: [trackingState, trackingFiles]
      serves: TrackingApi
      port: 3000
    }
    deployable web {
      platform: web
      targets: api
      ui: WebApp
      port: 3004
      design: ${design}
    }
  }
`),
  );

describe.each([
  "angularMaterial",
  "primeng",
  "spartanNg",
])("angular optional fields — %s", (design) => {
  const files = () => generateSystemFiles(withPlurals(SOURCE("angular", design)));

  it("null-chains an optional value object's leaf reads on the detail page", async () => {
    const detail = (await files()).get("web/src/app/pages/project-detail.component.ts")!;
    expect(detail).toContain("budget?.amount");
    expect(detail).toContain("budget?.currency");
    // The unguarded form is the TS2531 that failed `ng build`.
    // (A form control's string path, `get('budget.amount')`, is not a read.)
    expect(detail).not.toMatch(/(?<!get\(')budget\.(amount|currency)/);
  });

  it("leaves a REQUIRED member read verbatim", async () => {
    const detail = (await files()).get("web/src/app/pages/project-detail.component.ts")!;
    expect(detail).toContain(".data()!.name");
    expect(detail).not.toContain(".data()!?.name");
  });

  it("types a File RESPONSE field as the client's FileRef, not `unknown`", async () => {
    const api = (await files()).get("web/src/api/project.ts")!;
    expect(api).toContain('import type { FileRef } from "./client";');
    expect(api).toContain("attachment: FileRef | null;");
    // Request-side stays `unknown`: the control is `FormControl<FileRef | null>`
    // and `getRawValue()` has to stay assignable for a REQUIRED File too.
    expect(api).toContain("attachment: unknown | null;");
  });

  it("null-chains FileLink's ref reads (Angular narrows no chain off a call)", async () => {
    const detail = (await files()).get("web/src/app/pages/project-detail.component.ts")!;
    expect(detail).toContain("attachment?.url");
    expect(detail).toContain("attachment?.key");
  });

  it("renders an optional File as a file input and imports what it needs", async () => {
    const create = (await files()).get("web/src/app/pages/project-new.component.ts")!;
    expect(create).toContain("attachment: new FormControl<FileRef | null>(null)");
    // Both names the control + its upload handler reference.
    expect(create).toMatch(/import \{[^}]*\bFileRef\b[^}]*\} from "\.\.\/\.\.\/api\/client"/);
    expect(create).toMatch(/import \{[^}]*\bapi\b[^}]*\} from "\.\.\/\.\.\/api\/client"/);
    expect(create).toMatch(/import \{[^}]*\bAbstractControl\b[^}]*\} from "@angular\/forms"/);
    expect(create).toContain('<input type="file"');
  });
});

describe.each([
  { framework: "react" as const, design: "shadcn", page: "web/src/pages/projects/detail.tsx" },
  { framework: "vue" as const, design: "shadcnVue", page: "web/src/pages/projects/detail.vue" },
])("$framework optional fields — the same read, where nothing type-checked it", ({
  framework,
  design,
  page,
}) => {
  // React and Vue emitted the identical `p.budget.amount` and bundled green,
  // because `vite build` type-checks nothing.  That is a runtime `TypeError`
  // on every record without a budget — and once #2749 made the generated
  // `build` script run tsc/vue-tsc first, a build failure too.
  it("null-chains an optional value object's leaf reads", async () => {
    const detail = (await generateSystemFiles(withPlurals(SOURCE(framework, design)))).get(page)!;
    expect(detail).toContain("budget?.amount");
    expect(detail).not.toMatch(/data\.budget\.(amount|currency)/);
  });
});

describe.each(["shadcnSvelte", "flowbite"])("svelte optional fields — %s", (design) => {
  const files = () => generateSystemFiles(withPlurals(SOURCE("svelte", design)));

  it("null-chains an optional value object's leaf reads on the detail page", async () => {
    const detail = (await files()).get("web/src/routes/(app)/projects/[id]/+page.svelte")!;
    expect(detail).toContain("budget?.amount");
    expect(detail).not.toMatch(/data\.budget\.(amount|currency)/);
  });

  it("types a form's bound values off what it SEEDS, not the wire's optionality", async () => {
    const forms = (await files()).get("web/src/lib/forms.svelte.ts")!;
    // `values` is the stripped shape; the schema type still governs `submit`.
    expect(forms).toContain("export type FormValues<T>");
    expect(forms).toContain("values: FormValues<T>;");
    expect(forms).toContain("submit(onValid: (values: T) => Promise<void> | void)");
    // A File field is the one member that stays nullable — "nothing uploaded
    // yet" is a real state the form seeds as `null`.
    expect(forms).toContain("FileRefValue");
  });
});
