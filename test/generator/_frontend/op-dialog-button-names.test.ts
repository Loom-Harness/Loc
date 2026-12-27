// No two controls in an operation dialog share an accessible name.
//
// `operation cancel(…)` and `operation close(…)` are among the commonest domain
// operations, and a dialog's submit button is named after its operation — so a
// dismiss button that also says "Cancel", or a corner close icon that also says
// "Close", gives the dialog two identically-named controls with opposite
// effects (a screen reader announces them the same).  Both dismissing labels are
// derived once (`opDialogChrome`); this test generates the detail page and reads
// the button names AND the close icon's name straight out of the emitted
// op-dialog markup.

import { describe, expect, it } from "vitest";
import { opDialogChrome } from "../../../src/generator/_walker/i18n-chrome.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYSTEM = bindUiApis(`
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order {
        status: string
        operation cancel(reason: string) { status := "cancelled" }
        operation close() { status := "closed" }
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Orders, kind: state, use: primary }
  api SalesApi has routes(of: Sales)
  deployable api { platform: node contexts: [Orders] serves: SalesApi dataSources: [st] port: 8080 }
  ui WebApp has pages(of: [SalesApi]), home { framework: react }
  deployable web { platform: web targets: api ui: WebApp port: 3001 design: shadcn }
}
language Domain { term Order { plural: Orders } }
`);

/** The emitted source of the op's dialog — from where the dialog opens to the
 *  end of its footer.  The page's TRIGGER button (also named after the op) sits
 *  before the opening tag, so it is never counted. */
function dialogRegion(files: Map<string, string>, op: string): string {
  const hit = [...files].find(
    ([k, v]) => !/test|spec|e2e/i.test(k) && v.includes(`orders-op-${op}-form`),
  );
  if (!hit) throw new Error(`no emitted file carries the ${op} form`);
  const src = hit[1];
  const marker = src.indexOf(`orders-op-${op}-form`);
  const submit = src.indexOf(`orders-op-${op}-submit`, marker);
  expect(submit, "op dialog has a submit button").toBeGreaterThan(marker);
  const start = src.lastIndexOf("<DialogContent", marker);
  expect(start, "op dialog has an opening anchor").toBeGreaterThanOrEqual(0);
  const tail = src.slice(submit).split("\n").slice(0, 3).join("\n");
  return src.slice(start, submit) + tail;
}

/** The corner close icon's accessible name: the dialog's `closeLabel` prop. */
const closeIconNames = (region: string): string[] =>
  [...region.matchAll(/closeLabel=\{\s*(?:t\("[^"]*",\s*"([^"]*)"\)|"([^"]*)")/g)].map(
    (m) => m[1] ?? m[2]!,
  );

/** Strip a `t("key", "Default")` binding down to its English. */
const text = (inner: string): string =>
  inner
    .replace(/\bt\s*\(\s*"[^"]*"\s*,\s*"([^"]*)"\)/g, "$1")
    .replace(/[{}()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The label is the text run right before the closing tag — the opening tag's
 *  attributes carry `=>` arrows, so they cannot be skipped by `[^>]*`. */
const buttonNames = (region: string): string[] =>
  [...region.matchAll(/>([^<>]*)<\/(?:Button|button)>/g)].map((m) => text(m[1]!));

describe("op dialog: no two controls share an accessible name", () => {
  it.each(["cancel", "close"])("operation %s(…)", async (op) => {
    const region = dialogRegion(await generateSystemFiles(SYSTEM), op);
    const buttons = buttonNames(region);
    const icons = closeIconNames(region);
    expect(
      buttons.some((n) => new RegExp(`^${op}\\b`, "i").test(n)),
      `the submit button names the action: ${JSON.stringify(buttons)}`,
    ).toBe(true);
    expect(icons, "the dialog renders one close icon").toHaveLength(1);
    const names = [...buttons, ...icons];
    const lowered = names.map((n) => n.toLowerCase());
    expect(new Set(lowered).size, `control names: ${JSON.stringify(names)}`).toBe(lowered.length);
  });

  it("keeps the conventional labels beside any other operation", async () => {
    const files = await generateSystemFiles(SYSTEM);
    const cancel = dialogRegion(files, "cancel");
    expect([...buttonNames(cancel), ...closeIconNames(cancel)]).toEqual([
      "Go back",
      "Cancel",
      "Close",
    ]);
    const close = dialogRegion(files, "close");
    expect([...buttonNames(close), ...closeIconNames(close)]).toEqual([
      "Cancel",
      "Close",
      "Close dialog",
    ]);
  });
});

describe("opDialogChrome", () => {
  it("derives dismiss and close labels that never equal the submit label or each other", () => {
    expect(opDialogChrome("Cancel")).toEqual({ dismiss: "goBack", close: "close" });
    expect(opDialogChrome(" cancel ")).toEqual({ dismiss: "goBack", close: "close" });
    expect(opDialogChrome("Close")).toEqual({ dismiss: "cancel", close: "closeDialog" });
    expect(opDialogChrome("close  dialog")).toEqual({ dismiss: "cancel", close: "close" });
    expect(opDialogChrome("Cancel Booking")).toEqual({ dismiss: "cancel", close: "close" });
  });
});
