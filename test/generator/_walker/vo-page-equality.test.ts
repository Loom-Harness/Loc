// Value-object `==` / `!=` (and `.equals`, which lowers to the same node) in a
// `ui` page expression compares by VALUE on every frontend.
//
// A page-side value object on the four JS frontends is the plain JSON object
// the wire delivered, so the host `===` would compare REFERENCES — two parcels
// shipped to the same address would render "split".  Flutter's wire models
// declare no `operator ==`, so Dart's `==` is identity too.  Each renders
// `loomValueEquals(a, b)` and the file (or Flutter's `lib/value_equals.dart`)
// carries the helper.  F# records already compare structurally; Feliz only
// lifts an optional/plain pair into one type.  HEEx's `==` on maps is
// structural and is pinned unchanged.  Scalar `==` is byte-identical.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { jsValueEqualsHelper } from "../../../src/generator/_frontend/value-equals.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor, platformSource } from "../../fixtures/corpus/backends.js";
import { recordMarkup } from "./record-markup.js";

/** `target` is a web framework, `feliz`, `flutter`, or `elixir` (LiveView). */
const source = (target: string, withVoCompare = true) => {
  const heex = target === "elixir";
  const web = !["elixir", "feliz", "flutter"].includes(target);
  const voColumns = withVoCompare
    ? `
            Column { "A", o => Text { o.shipTo == o.billTo ? "same" : "split" } },
            Column { "B", o => Text { o.shipTo != o.billTo ? "moved" : "stayed" } },
            Column { "C", o => Text { o.shipTo.equals(o.billTo) ? "eqyes" : "eqno" } },
            Column { "D", o => Text { o.alt == o.shipTo ? "altsame" : "altdiff" } },`
    : "";
  return bindUiApis(`
system VoEq {
  subdomain Ops {
    context Ops has handlers {
      valueObject Address {
        street: string
        zip: string
      }
      aggregate Parcel has crud {
        title: string
        shipTo: Address
        billTo: Address
        alt: Address?
      }
    }
  }
  api OpsApi has routes(of: Ops)
  ui Web {
    ${web ? `framework: ${target}` : ""}
    ${recordMarkup(target, "Parcel", {
      columns: `${voColumns}
            Column { "E", o => Text { o.shipTo.zip == o.billTo.zip ? "zipsame" : "zipdiff" } },
            Column { "F", o => Text { o.alt == null ? "noalt" : "hasalt" } }`,
    })}
  }
  storage primary { type: postgres }
  resource opsState { for: Ops, kind: state, use: primary }
  deployable svc {
    platform: ${platformSource(heex ? "elixir" : "node")}
    contexts: [Ops]
    resources: [opsState]
    serves: OpsApi
    ${heex ? "ui: Web" : ""}
    port: 4000
  }
  ${heex ? "" : `deployable web { platform: ${web ? "web" : target}${designClauseFor(target)} targets: svc ui: Web port: 3000 }`}
}
`);
};

/** The file the compared rows are rendered in. */
async function boardFile(target: string, withVoCompare = true): Promise<string> {
  const files = await generateSystemFiles(source(target, withVoCompare));
  const hit = [...files].find(
    ([p, c]) => /RecordRows|board|App\.fs$/i.test(p) && c.includes("zipsame"),
  );
  expect(hit, `no emitted ${target} board page — the probe is stale`).toBeDefined();
  return hit![1];
}

const JS_TARGETS: ReadonlyArray<{
  target: string;
  helper: string;
  scope: RegExp;
}> = [
  {
    target: "react",
    helper: "valueEquals",
    scope: /function valueEquals\(a: unknown, b: unknown\): boolean \{/,
  },
  // Inside the `<script setup>` block, which the template reads.
  {
    target: "vue",
    helper: "valueEquals",
    scope: /<script setup lang="ts">[\s\S]*function valueEquals\([\s\S]*<\/script>/,
  },
  {
    target: "svelte",
    helper: "valueEquals",
    scope: /<script lang="ts">[\s\S]*function valueEquals\([\s\S]*<\/script>/,
  },
  {
    target: "angular",
    helper: "valueEquals",
    scope: /function valueEquals\(a: unknown, b: unknown\): boolean \{/,
  },
];

describe("value-object == in page expressions compares by value", () => {
  for (const { target, helper, scope } of JS_TARGETS) {
    it(`${target}: renders the helper and defines it in scope`, async () => {
      // The arms' texts are catalog messages on the reference pair.
      const page = (await boardFile(target)).replace(/\bt\("[\w.]+", ("[^"]*")\)/g, "$1");
      expect(page).toContain(`${helper}(row.shipTo, row.billTo) ? "same"`);
      expect(page).toContain(`(!${helper}(row.shipTo, row.billTo)) ? "moved"`);
      // `.equals` lowers to the same (parenthesised) node.
      expect(page).toContain(`(${helper}(row.shipTo, row.billTo)) ? "eqyes"`);
      expect(page).toContain(`${helper}(row.alt, row.shipTo) ? "altsame"`);
      expect(page).not.toMatch(/row\.shipTo !?== row\.billTo/);
      expect(page).toMatch(scope);
      // Scalar comparisons and the presence test keep the host operator.
      expect(page).toContain("(row.shipTo.zip === row.billTo.zip)");
      // React tests an answer's field for both absences; its type admits `undefined`.
      expect(page).toContain(target === "react" ? "(row.alt == null)" : "(row.alt === null)");
      if (target === "angular") {
        expect(page).toContain(`protected readonly ${helper} = ${helper};`);
      }
    });

    it(`${target}: a page with no value-object comparison carries no helper`, async () => {
      const page = await boardFile(target, false);
      expect(page).not.toContain(`${helper}(`);
    });
  }
});

describe("the emitted JS helper compares by value", () => {
  const eq = new Function(
    `${ts.transpileModule(jsValueEqualsHelper(), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}\nreturn loomValueEquals;`,
  )() as (a: unknown, b: unknown) => boolean;

  class FakeDecimal {
    constructor(readonly v: number) {}
    equals(o: unknown): boolean {
      return o instanceof FakeDecimal && o.v === this.v;
    }
  }

  it("two distinct objects with the same fields are equal", () => {
    expect(eq({ street: "Main", zip: "1" }, { street: "Main", zip: "1" })).toBe(true);
    expect(eq({ street: "Main", zip: "1" }, { street: "Main", zip: "2" })).toBe(false);
  });

  it("nested values, lists, dates and money (an `equals` object) recurse", () => {
    expect(eq({ a: [{ x: 1 }], d: new Date(5) }, { a: [{ x: 1 }], d: new Date(5) })).toBe(true);
    expect(eq({ a: [{ x: 1 }] }, { a: [{ x: 1 }, { x: 2 }] })).toBe(false);
    expect(eq({ m: new FakeDecimal(1.5) }, { m: new FakeDecimal(1.5) })).toBe(true);
    expect(eq({ m: new FakeDecimal(1.5) }, { m: "1.5" })).toBe(false);
  });

  it("absent optional fields match however they are spelled; absent vs present does not", () => {
    expect(eq({ a: 1, b: null }, { a: 1 })).toBe(true);
    expect(eq({ a: 1, b: undefined }, { a: 1, b: null })).toBe(true);
    expect(eq(null, undefined)).toBe(true);
    expect(eq(null, { a: 1 })).toBe(false);
    expect(eq({ a: 1, b: 2 }, { a: 1 })).toBe(false);
  });
});
