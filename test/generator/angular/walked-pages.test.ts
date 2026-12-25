import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Button + the event-handler seam.  Angular `(click)` binds a STATEMENT, not
// a function value — an arrow there is created and discarded (a silent
// runtime no-op).  The `renderEventHandler` target seam inlines the lambda's
// statements, so a counter `onClick: e => { count := count + 1 }` lowers to
// `(click)='count.set((count() + 1))'`.  (ng build-verified separately.)
// ---------------------------------------------------------------------------

const BUTTON_SOURCE = `
  system Smoke {
    subdomain Sales {
      context Orders has handlers {
        aggregate Order is optimisticallyConcurrent, has crud { total: int }
      }
    }
    ui Web {
      framework: angular
      page Home {
        route: "/"
        title: "Home"
        state { count: int = 0 }
        action inc() { count := count + 1 }
        action reset() { count := 0 }
        body: Stack {
          Button { "Increment", onClick: inc, variant: "primary", testid: "inc" },
          Button { "Reset", onClick: reset, testid: "reset" }
        }
      }
    }
    storage primary { type: postgres }
    resource ordersState { for: Orders, kind: state, use: primary }
    deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], port: 8080, serves: none
}
    deployable web { platform: web design: angularMaterial, targets: api, ui: Web, port: 3004 }
  }
`;

async function buttonPage(): Promise<string> {
  const all = await generateSystemFiles(BUTTON_SOURCE);
  return all.get("web/src/app/pages/home.component.ts")!;
}

describe("angular generator — Button + event-handler seam", () => {
  it("binds the onClick handler as a STATEMENT, not a discarded arrow", async () => {
    const page = await buttonPage();
    // The handler is a named `action` (the only form `loom.effect-in-lambda`
    // admits), so it hoists to a component METHOD and the binding invokes it.
    // Both halves matter: the binding is a statement, and the write it performs
    // is the signal `.set` — not an arrow the template would discard.
    expect(page).toContain("(click)='inc()'");
    expect(page).toContain("(click)='reset()'");
    expect(page).toContain("inc() { this.count.set((this.count() + 1)); }");
    expect(page).toContain("reset() { this.count.set(0); }");
    // The JSX arrow wrapper must NOT survive into an Angular event binding.  Scoped
    // to the template: the class body legitimately carries arrows (the document
    // title `effect`, `computed` fields).
    const template = page.slice(
      page.indexOf("template: `"),
      page.indexOf("`,", page.indexOf("template: `")),
    );
    expect(template).not.toContain("() =>");
  });
});

// ---------------------------------------------------------------------------
// Inline / media / layout primitives — Bold/Italic/InlineCode/KeyValueRow/
// Empty/Skeleton/Avatar/Image/Loader/Icon/Grid/Tabs.  Tabs (mat-tab-group)
// manages its own selection so it needs no page state; Icon inlines the
// trusted builtin SVG directly (no sanitizer); the multi-Skeleton unrolls via
// the new `range` Handlebars helper.  (ng build-verified separately.)
// ---------------------------------------------------------------------------

const INLINE_SOURCE = `
  system Smoke {
    subdomain Sales {
      context Orders has handlers {
        aggregate Order is optimisticallyConcurrent, has crud { total: int }
      }
    }
    ui Web {
      framework: angular
      page Home {
        route: "/"
        title: "Home"
        body: Stack {
          Bold { "bold" },
          Italic { "italic" },
          InlineCode { ".ddd" },
          KeyValueRow { "Status", Text { "Active" } },
          Grid {
            Card { "One", Text { "first" } }
          },
          Tabs {
            Tab { "Overview", Text { "overview body" } }
          },
          Avatar { src: "/a.png", alt: "user" },
          Image { src: "/logo.png", alt: "logo" },
          Loader { size: "lg" },
          Skeleton { count: 3, height: 20 },
          Icon { name: "github", size: "md" },
          Empty { "Nothing here yet" }
        }
      }
    }
    storage primary { type: postgres }
    resource ordersState { for: Orders, kind: state, use: primary }
    deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], port: 8080, serves: none
}
    deployable web { platform: web design: angularMaterial, targets: api, ui: Web, port: 3004 }
  }
`;

async function inlinePage(): Promise<string> {
  const all = await generateSystemFiles(INLINE_SOURCE);
  return all.get("web/src/app/pages/home.component.ts")!;
}

describe("angular generator — inline / media / layout primitives", () => {
  it("walks the inline + media primitives to their markup", async () => {
    const page = await inlinePage();
    // Inline text primitives walk through the i18n seam (M-T1.11).
    expect(page).toContain('<strong>{{ t("Web.page.Home.bold.prdwty", "bold") }}</strong>');
    expect(page).toContain('<em>{{ t("Web.page.Home.italic.qw1oq5", "italic") }}</em>');
    expect(page).toContain(
      '<code class="app-inline-code">{{ t("Web.page.Home.code.rarma7", ".ddd") }}</code>',
    );
    expect(page).toContain('<div class="app-key-value-row">');
    expect(page).toContain('<img class="app-avatar" src="/a.png" alt="user" />');
    expect(page).toContain('<img class="app-image" src="/logo.png" alt="logo" />');
    expect(page).toContain(
      '<div class="app-empty">{{ t("Web.page.Home.empty.j0zoai", "Nothing here yet") }}</div>',
    );
  });
});
