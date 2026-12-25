// ---------------------------------------------------------------------------
// IdLink over an OPTIONAL reference — cross-frontend null-guard gate (M-T1.33,
// audit #2864 finding T4).
//
// `lastKnownLocation: Location id?` is ordinary domain modelling — "we don't
// know where the cargo is yet" — and the wire ships `null` for it.  Every pack
// builds the reference link by CONCATENATING that value into a route, and
// unguarded the six frontends failed six ways, two of them fatally: vue-tsc
// rejected `:title="row.lastKnownLocation"` with TS2345 and Fable rejected
// `("/locations/" + <string option>)`, while react/svelte/angular/flutter
// compiled and linked to the literal path `/locations/null`.
//
// The guard is one decision applied six ways: an ABSENT reference renders a
// plain em dash and NO link — the placeholder `FileLink` already established
// for an unset `File?`.  This proves it renders on every frontend, in BOTH
// scaffolded positions (the list cell and the detail row), and — just as
// important — that a REQUIRED reference is still emitted with no guard at all.
//
// The two halves of the resolution both have to work for this to pass, and each
// was independently broken: a cell walk has to know which aggregate its row is
// (`extendRowScope`), and that lookup has to see through the `rows.items` of a
// server-paged list (`cellRowAggregate`).  The detail-page assertions pass with
// neither, so the LIST assertions are the ones that hold those two honest.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

/** The static-bundle frameworks render on `platform: web`, named by the ui's
 *  `framework:`; feliz and flutter are their own platforms. */
const isWeb = (framework: string): boolean => framework !== "feliz" && framework !== "flutter";

/** A scaffolded aggregate carrying BOTH an optional cross-aggregate reference
 *  (`lastKnownLocation`) and a required one (`origin`) to the same target
 *  aggregate — so the guard and its absence are proved off one generation, and
 *  a fix that guarded everything indiscriminately would fail too. */
const scaffoldReferenceSystem = (framework: string): string =>
  bindUiApis(`
  system Freight {
    subdomain Ops {
      context Booking has handlers {
        aggregate Location has crud {
          name: string
          derived display: string = name
        }
        aggregate Cargo has crud {
          code: string
          lastKnownLocation: Location id?
          origin: Location id
          derived display: string = code
        }
      }
    }
    ui Web has scaffold(subdomains: [Ops], api: [OpsApi]) { ${isWeb(framework) ? `framework: ${framework}` : ""} }
    api OpsApi has routes(of: Ops)
    storage primary { type: postgres }
    resource opsState { for: Booking, kind: state, use: primary }
    deployable api {
      platform: node, contexts: [Booking], dataSources: [opsState],
      serves: OpsApi, port: 4300
    }
    deployable web { platform: ${isWeb(framework) ? "web" : framework}${designClauseFor(framework)}, targets: api, hosts: Web }
  }
`);

/** Concatenate every generated file so the assertions stay path-agnostic. */
function allFiles(files: Map<string, string>): string {
  let all = "";
  for (const content of files.values()) all += `\n${content}`;
  return all;
}

const generate = async (framework: string): Promise<string> =>
  allFiles(await generateSystemFiles(withPlurals(scaffoldReferenceSystem(framework))));

describe("IdLink — the JS/markup frontends guard an optional reference on truthiness", () => {
  // All four narrow the tested expression inside the true arm, so the link
  // renders over the ORIGINAL expression and only the split spelling differs.
  //
  // `listGuard` is the assertion that catches a row whose aggregate never
  // resolved: it reads the LIST cell, where the row is a rebound accessor param
  // over a server-paged `rows.items`.  `detailGuard` reads the detail page,
  // which resolves through a different path (`tryDetectApiHook`) and would keep
  // passing on its own.
  const JSX_FAMILY: ReadonlyArray<{
    target: string;
    listGuard: RegExp;
    detailGuard: RegExp;
    absent: string;
  }> = [
    {
      target: "react",
      listGuard: /\{row\.lastKnownLocation \? \(/,
      detailGuard: /\{cargo\.data\.lastKnownLocation \? \(/,
      absent: "<span>—</span>",
    },
    {
      target: "svelte",
      listGuard: /\{#if row\.lastKnownLocation\}/,
      detailGuard: /\{#if cargoById\.data\.lastKnownLocation\}/,
      absent: "<span>—</span>",
    },
    {
      target: "vue",
      listGuard: /<template v-if='row\.lastKnownLocation'>/,
      detailGuard: /<template v-if='cargoById\.data\.lastKnownLocation'>/,
      absent: "<span>—</span>",
    },
    {
      target: "angular",
      listGuard: /@if \(row\.lastKnownLocation\) \{/,
      detailGuard: /@if \(cargoById\.data\(\)!\.lastKnownLocation\) \{/,
      absent: "<span>—</span>",
    },
  ];

  for (const { target, listGuard, detailGuard, absent } of JSX_FAMILY) {
    it(`${target}: the optional reference links only when present, else an em dash`, async () => {
      const out = await generate(target);
      expect(out).toMatch(listGuard);
      expect(out).toMatch(detailGuard);
      expect(out).toContain(absent);
    });

    it(`${target}: the REQUIRED reference is emitted with no guard`, async () => {
      const out = await generate(target);
      // The `origin` link is present…
      expect(out).toContain("/locations/");
      // …and nothing tests it for null.  A guard that fired on every reference
      // would churn every committed frontend golden.
      expect(out).not.toContain("row.origin ?");
      expect(out).not.toContain("{#if row.origin}");
      expect(out).not.toContain("v-if='row.origin'");
      expect(out).not.toContain("@if (row.origin)");
    });
  }
});
