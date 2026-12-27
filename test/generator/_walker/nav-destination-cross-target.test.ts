// ---------------------------------------------------------------------------
// Cross-target NAVIGATION-DESTINATION gate.
//
// A computed destination (`to: Greet(who)`) rides `emitExpr`, i.e. the same
// per-target leaf table the rest of the body uses, and reaches markup through
// `navAttrFragment` (a static path stays a plain attribute; a computed one binds
// the framework's way).  A primitive that cannot read its destination renders
// WITHOUT navigation — a link that goes nowhere, a button that does nothing —
// with no diagnostic, which is what this gate stops.
//
// Two properties, per target:
//   1. DYNAMIC — the computed destination reaches BOTH the anchor's attribute
//      and the button's navigate call, in that target's own language.
//   2. STATIC — a link to a page with a fixed route renders as the plain
//      attribute each pack emits.
//
// The regexes accept any of the attribute NAMES a pack may pick (`to` on a
// React `RouterLink`, `href` on a plain `<a>`, `routerLink` on Angular), since
// the attribute name is the pack's decision and the spelling is the target's.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

const BODY = `Stack {
        Anchor { "Greet", to: Greet(who) },
        Button { "Go", to: Greet(who) },
        Anchor { "Static", to: Fixed() }
      }`;

/** feliz and flutter host their own framework; the other frontends are a
 *  `platform: web` bundle rendering the framework the ui names. */
const spaSystem = (target: string): string => {
  const selfHosted = target === "feliz" || target === "flutter";
  return bindUiApis(`
  system Demo {
    subdomain S { context C has handlers { } }
    ui Web {
      ${selfHosted ? "" : `framework: ${target}`}
      page Landing { route: "/" body: Stack { Text { "home" } } }
      page Fixed { route: "/x" body: Text { "fixed" } }
      page Greet(who: string) { route: "/greet/:who" body: ${BODY} }
    }
    storage loomDb { type: postgres }
    resource cState { for: C, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: none }
    deployable web { platform: ${selfHosted ? target : "web"}${designClauseFor(target)}, targets: api, ui: Web, port: 3001 }
  }
`);
};

// Phoenix SELF-HOSTS the ui (`targets:` is a validator error on a backend
// deployable), so its system shape differs — same page bodies.
const phoenixSystem = bindUiApis(`
  system Demo {
    subdomain S {
      context C has handlers {
        aggregate Doc is optimisticallyConcurrent { name: string }
      }
    }
    api DemoApi has routes(of: S)
    ui Web {
      page Landing { route: "/" body: Stack { Text { "home" } } }
      page Fixed { route: "/x" body: Text { "fixed" } }
      page Greet(who: string) { route: "/greet/:who" body: ${BODY} }
    }
    storage loomDb { type: postgres }
    resource cState { for: C, kind: state, use: loomDb }
    deployable phoenixApp {
      platform: elixir design: coreComponents, contexts: [C], dataSources: [cState], serves: DemoApi,
      ui: Web, port: 4000
    }
  }
`);

interface Target {
  readonly name: string;
  readonly source: string;
  /** Emitted files carrying the Greet page's rendered body. */
  readonly page: RegExp;
  /** The computed destination bound as the anchor's link attribute. */
  readonly dynamicAnchor: RegExp;
  /** The computed destination reaching the button's navigate call. */
  readonly dynamicButton: RegExp;
  /** A fixed route as the plain attribute the packs emit. */
  readonly staticAnchor: RegExp;
}

const TARGETS: readonly Target[] = [
  {
    name: "react",
    source: spaSystem("react"),
    page: /\/src\/pages\/greet\.tsx$/,
    dynamicAnchor: /\b(to|href)=\{\("\/greet\/" \+ who\)\}/,
    dynamicButton: /navigate\(\("\/greet\/" \+ who\)\)/,
    staticAnchor: /\b(to|href)="\/x"/,
  },
  {
    name: "vue",
    source: spaSystem("vue"),
    page: /\/src\/pages\/greet\.vue$/,
    dynamicAnchor: /:(to|href)='\("\/greet\/" \+ who\)'/,
    dynamicButton: /navigate\(\("\/greet\/" \+ who\)\)/,
    staticAnchor: /\s(to|href)="\/x"/,
  },
  {
    name: "svelte",
    source: spaSystem("svelte"),
    page: /\+page\.svelte$/,
    dynamicAnchor: /\b(to|href)=\{\("\/greet\/" \+ who\)\}/,
    dynamicButton: /navigate\(\("\/greet\/" \+ who\)\)/,
    staticAnchor: /\b(to|href)="\/x"/,
  },
  {
    name: "angular",
    source: spaSystem("angular"),
    page: /\/src\/app\/pages\/greet\.component\.ts$/,
    dynamicAnchor: /\[(routerLink|href)\]='\("\/greet\/" \+ who\)'/,
    dynamicButton: /router\.navigateByUrl\(\("\/greet\/" \+ who\)\)/,
    // Angular binds even a static destination — `navAttrAlwaysBound`.
    staticAnchor: /\[(routerLink|href)\]='"\/x"'/,
  },
  {
    name: "feliz",
    source: spaSystem("feliz"),
    page: /src\/App\.fs$/,
    // F#, not JS: `prop.href` takes the expression directly.
    dynamicAnchor: /prop\.href \("\/greet\/" \+ who\)/,
    dynamicButton: /Router\.navigatePath\(\("\/greet\/" \+ who\)\)/,
    staticAnchor: /prop\.href "\/x"/,
  },
  {
    name: "flutter",
    source: spaSystem("flutter"),
    page: /lib\/pages\/greet_page\.dart$/,
    // Dart string literals are single-quoted.
    dynamicAnchor: /Navigator\.of\(context\)\.pushNamed\(\('\/greet\/' \+ who\)\)/,
    dynamicButton: /Navigator\.pushNamed\(context, \('\/greet\/' \+ who\)\)/,
    staticAnchor: /pushNamed\('\/x'\)/,
  },
  {
    name: "phoenixLiveView",
    source: phoenixSystem,
    page: /greet_live\.ex$/,
    dynamicAnchor: /<\.link navigate=\{"\/greet\/" <> @who\}/,
    dynamicButton: /<\.button to=\{"\/greet\/" <> @who\}/,
    staticAnchor: /<\.link navigate=\{~p"\/x"\}/,
  },
];

/** The rendered page file(s) for a target, concatenated. */
async function renderGreet(t: Target): Promise<string> {
  const files = await generateSystemFiles(t.source);
  const matched = [...files].filter(([p]) => t.page.test(p));
  expect(
    matched.length,
    `${t.name}: no emitted path matched ${t.page} — the assertions below would be vacuous`,
  ).toBeGreaterThan(0);
  return matched.map(([, c]) => c).join("\n");
}

describe("computed `to:` destinations render on every frontend", () => {
  for (const t of TARGETS) {
    it(`${t.name}: an Anchor with a computed destination links to it`, async () => {
      expect(await renderGreet(t)).toMatch(t.dynamicAnchor);
    });

    it(`${t.name}: a Button with a computed destination navigates to it`, async () => {
      expect(await renderGreet(t)).toMatch(t.dynamicButton);
    });

    it(`${t.name}: a page with a fixed route renders as a static link`, async () => {
      expect(await renderGreet(t)).toMatch(t.staticAnchor);
    });
  }
});
