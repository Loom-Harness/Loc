// A rule without a message of its own: the live targets say that it does not
// hold (`chrome.ruleNotMet`), the frozen ones answer its bare name.
//
// Absence and spelling: which targets keep the old text, and which key a second
// language falls back to.  What the browser shows is `test/behavioral/i18n-ui.mjs`,
// what a server answers the wire goldens.

import { describe, expect, it } from "vitest";
import {
  namedRuleText,
  RULE_NOT_MET,
  ruleNotMet,
  withLiveRuleTexts,
} from "../../../src/generator/_i18n/rule-text.js";
import { withSourceOverrides } from "../../../src/generator/_i18n/source-text.js";
import { goldenForFrozenRuleTexts } from "../../_helpers/wire-record.js";

const RULE = { key: "C.Order.rule.emailLooksRight", text: "Email looks right" };
const live = (fn: () => string): string => withLiveRuleTexts(true, fn);

describe("a rule without a message", () => {
  it("says that it is not met on a live target, and keeps its name on a frozen one", () => {
    expect(live(() => namedRuleText(RULE))).toBe("Not met: email looks right");
    expect(namedRuleText(RULE)).toBe("Email looks right");
    expect(live(() => withLiveRuleTexts(false, () => namedRuleText(RULE)))).toBe(
      "Email looks right",
    );
  });

  it("keeps an acronym's capitals", () => {
    expect(ruleNotMet(RULE_NOT_MET, "SKU is set")).toBe("Not met: SKU is set");
    expect(ruleNotMet(RULE_NOT_MET, "A name is given")).toBe("Not met: a name is given");
  });

  it("reads the author's own message as written, and the author's own sentence around a name", () => {
    const own = new Map([[RULE.key, "An e-mail address has an @"]]);
    expect(live(() => withSourceOverrides(own, () => namedRuleText(RULE)))).toBe(
      "An e-mail address has an @",
    );
    const sentence = new Map([["chrome.ruleNotMet", "Check this: {rule}."]]);
    expect(live(() => withSourceOverrides(sentence, () => namedRuleText(RULE)))).toBe(
      "Check this: email looks right.",
    );
  });

  it("a frozen leg is compared with the bare name, and with everything else as recorded", () => {
    const entry = (message: string, code = RULE.key) => ({
      seq: 1,
      method: "POST",
      path: "/api/orders",
      status: 422,
      body: { code, detail: message, errors: [{ code, message, pointer: "/email" }] },
    });
    const as = (message: string, code?: string) =>
      goldenForFrozenRuleTexts([entry(message, code)] as never)[0]!.body;
    expect(as("Not met: email looks right")).toEqual(entry("Email looks right").body);
    expect(as("An own message")).toEqual(entry("An own message").body);
    expect(as("Not met: x", "problem.domain-floor")).toEqual(
      entry("Not met: x", "problem.domain-floor").body,
    );
  });
});
