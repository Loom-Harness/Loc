// ---------------------------------------------------------------------------
// IdLink over an OPTIONAL reference — cross-frontend null-guard gate.
//
// `lastKnownLocation: Location id?` is ordinary domain modelling — "we don't
// know where the cargo is yet" — and the wire ships `null` for it.  Every pack
// builds the reference link by CONCATENATING that value into a route, so an
// unguarded one either fails the frontend's type check or links to the literal
// path `/locations/null`.
//
// The guard is one decision applied per target: an ABSENT reference renders a
// plain em dash and NO link — the placeholder `FileLink` uses for an unset
// `File?`.  This proves it renders on the JS/markup frontends, in BOTH
// positions (a table cell and a record's own field), and — just as important —
// that a REQUIRED reference is still emitted with no guard at all.
//
// A cell walk has to know which aggregate its row is (`extendRowScope`), and on
// a server-paged list that lookup has to see through `rows.items`
// (`cellRowAggregate`).  React's pages are scaffolded from the api, so its LIST
// assertion holds both; the other frontends show records handed to a component.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";
import { recordMarkup } from "./record-markup.js";

/** An aggregate carrying BOTH an optional cross-aggregate reference
 *  (`lastKnownLocation`) and a required one (`origin`) to the same target
 *  aggregate — so the guard and its absence are proved off one generation, and
 *  a fix that guarded everything indiscriminately would fail too. */
const referenceSystem = (framework: string): string =>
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
    ui Web ${
      framework === "react"
        ? "has pages(of: [OpsApi]), home { framework: react }"
        : `{ framework: ${framework} ${recordMarkup(framework, "Cargo", {
            columns: `Column { "Last seen", o => IdLink { o.lastKnownLocation, of: Location } },
              Column { "Origin", o => IdLink { o.origin, of: Location } }`,
            record: "IdLink { entry.lastKnownLocation, of: Location }",
          })} }`
    }
    api OpsApi has routes(of: Ops)
    storage primary { type: postgres }
    resource opsState { for: Booking, kind: state, use: primary }
    deployable api {
      platform: node, contexts: [Booking], dataSources: [opsState],
      serves: OpsApi, port: 4300
    }
    deployable web { platform: web${designClauseFor(framework)}, targets: api, hosts: Web }
  }
`);

/** Concatenate every generated file so the assertions stay path-agnostic. */
function allFiles(files: Map<string, string>): string {
  let all = "";
  for (const content of files.values()) all += `\n${content}`;
  return all;
}

const generate = async (framework: string): Promise<string> =>
  allFiles(await generateSystemFiles(withPlurals(referenceSystem(framework))));

describe("IdLink — the JS/markup frontends guard an optional reference on truthiness", () => {
  // All four narrow the tested expression inside the true arm, so the link
  // renders over the ORIGINAL expression and only the split spelling differs.
  //
  // `listGuard` is the assertion that catches a row whose aggregate never
  // resolved: it reads the table cell, where the row is a rebound accessor
  // param.  `recordGuard` reads one record's own field, which resolves through a
  // different path and would keep passing on its own.
  const JSX_FAMILY: ReadonlyArray<{
    target: string;
    listGuard: RegExp;
    recordGuard: RegExp;
    absent: string;
  }> = [
    {
      target: "react",
      listGuard: /\{row\.lastKnownLocation \? \(/,
      recordGuard: /\{cargo\.data\.lastKnownLocation \? \(/,
      absent: "<span>—</span>",
    },
    {
      target: "svelte",
      listGuard: /\{#if row\.lastKnownLocation\}/,
      recordGuard: /\{#if entry\.lastKnownLocation\}/,
      absent: "<span>—</span>",
    },
    {
      target: "vue",
      listGuard: /<template v-if='row\.lastKnownLocation'>/,
      recordGuard: /<template v-if='entry\.lastKnownLocation'>/,
      absent: "<span>—</span>",
    },
    {
      target: "angular",
      listGuard: /@if \(row\.lastKnownLocation\) \{/,
      recordGuard: /@if \(entry\.lastKnownLocation\) \{/,
      absent: "<span>—</span>",
    },
  ];

  for (const { target, listGuard, recordGuard, absent } of JSX_FAMILY) {
    it(`${target}: the optional reference links only when present, else an em dash`, async () => {
      const out = await generate(target);
      expect(out).toMatch(listGuard);
      expect(out).toMatch(recordGuard);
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
