// Optional fields must not emit a null dereference.
//
// `Budget?` ships `budget: null` on the wire, so an unguarded leaf read
// (`project.budget.amount`) throws at runtime on every record without one, and
// fails the frontends that type-check their pages (TS2531 "Object is possibly
// 'null'").  Same for a `File?`'s ref reads.
//
// React reads the record on its scaffolded detail page; the other frontends show
// one handed to a component.
//
// This is the FAST guard.  The full proof is the build tier, which runs the real
// type-checkers; these assertions are what fail in seconds when a refactor drops
// the guard.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";

/** One record's name, optional value object and optional file. */
const PROJECT_CARD = `component ProjectCard(project: Project) {
        body: Stack {
          Text { project.name }, Text { string(project.budget.amount) },
          Text { project.budget.currency }, FileLink { project.attachment }
        }
      }
      page Home { route: "/" body: Text { "Projects" } }`;

const SOURCE = (framework: "angular" | "svelte" | "react" | "vue", design: string) =>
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
    ui WebApp ${framework === "react" ? "has pages(of: [TrackingApi]), home " : ""}{
      framework: ${framework}
      ${framework === "react" ? "" : PROJECT_CARD}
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
`);

describe.each([
  "angularMaterial",
  "primeng",
  "spartanNg",
])("angular optional fields — %s", (design) => {
  const files = () => generateSystemFiles(withPlurals(SOURCE("angular", design)));

  it("null-chains an optional value object's leaf reads", async () => {
    const detail = (await files()).get("web/src/app/components/ProjectCard.ts")!;
    expect(detail).toContain("budget?.amount");
    expect(detail).toContain("budget?.currency");
    // The unguarded form is the TS2531 that failed `ng build`.
    expect(detail).not.toMatch(/budget\.(amount|currency)/);
  });

  it("leaves a REQUIRED member read verbatim", async () => {
    const detail = (await files()).get("web/src/app/components/ProjectCard.ts")!;
    expect(detail).toContain("project.name");
    expect(detail).not.toContain("project?.name");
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
    const detail = (await files()).get("web/src/app/components/ProjectCard.ts")!;
    expect(detail).toContain("attachment?.url");
    expect(detail).toContain("attachment?.key");
  });
});

describe.each([
  { framework: "react" as const, design: "shadcn", page: "web/src/pages/projects/detail.tsx" },
  { framework: "vue" as const, design: "shadcnVue", page: "web/src/components/ProjectCard.vue" },
])("$framework optional fields — the same read", ({ framework, design, page }) => {
  it("null-chains an optional value object's leaf reads", async () => {
    const detail = (await generateSystemFiles(withPlurals(SOURCE(framework, design)))).get(page)!;
    expect(detail).toContain("budget?.amount");
    // (A form's field path, `"budget.amount"`, is not a read.)
    expect(detail).not.toMatch(/project(\.data)?\.budget\.(amount|currency)/);
  });
});

describe.each(["shadcnSvelte", "flowbite"])("svelte optional fields — %s", (design) => {
  const files = () => generateSystemFiles(withPlurals(SOURCE("svelte", design)));

  it("null-chains an optional value object's leaf reads", async () => {
    const detail = (await files()).get("web/src/lib/components/ProjectCard.svelte")!;
    expect(detail).toContain("budget?.amount");
    expect(detail).not.toMatch(/budget\.(amount|currency)/);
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
