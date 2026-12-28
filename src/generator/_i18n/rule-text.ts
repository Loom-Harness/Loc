// ---------------------------------------------------------------------------
// The text and wire code a tripped rule answers with — the ONE place every
// backend asks.
//
// A NAMED rule (`invariant nameRequired: …`) answers its identity key's
// source-language text: the `locales/en/<Ctx>.json` override when there is
// one, else the English default lowering derived (`MessageIR.text`).  Its wire
// `code` is that identity key.
//
// The default is the rule's name.  A rule is named for what HOLDS, so on a live
// target the default says that it does not (`chrome.ruleNotMet`, "Not met: email
// looks right"); a frozen target answers the bare name it was frozen with.
//
// An UNNAMED rule answers a GENERIC message.  Never its `.ddd` source: an
// expression like `qty <= stock` is the model's internals, not a sentence a
// user can act on, and it would leak the DSL into every response.  The source
// stays available to server-side diagnostics (the generated code still carries
// the predicate itself).  Its code is the generic key, which is also its
// catalog key:
//
//   field.rule            the rule points at one field
//   problem.domain-floor  anything else
//
// — both registered with the other wire error codes in
// `wire-error-text.ts`, and overridable through `locales/en/_chrome.json`
// like any other key.
// ---------------------------------------------------------------------------

import type { ExprIR, InvariantIR, MessageIR } from "../../ir/types/loom-ir.js";
import { singleFieldShape } from "../../ir/util/invariant-classify.js";
import { fieldCode, wireCode } from "../../ir/util/wire-policy.js";
import { sourceText } from "./source-text.js";
import { wireErrorMessage } from "./wire-error-text.js";

/** The catalog key of the sentence a rule without a message of its own answers. */
export const RULE_NOT_MET_KEY = "chrome.ruleNotMet";
export const RULE_NOT_MET = "Not met: {rule}";

let live = false;

/** Run `fn` with the rule texts of a live target (`on`) or a frozen one.  Ambient,
 *  as the source overrides are (`withSourceOverrides`): the text is read at every
 *  place a rule is emitted, and is a property of the target. */
export function withLiveRuleTexts<T>(on: boolean, fn: () => T): T {
  const previous = live;
  live = on;
  try {
    return fn();
  } finally {
    live = previous;
  }
}

/** `sentence` with the rule's name in it.  The name stands inside a sentence, so
 *  its first word loses its capital, unless it is an acronym. */
export function ruleNotMet(sentence: string, name: string): string {
  const inner = /^\p{Lu}(?!\p{Lu})/u.test(name) ? name[0]!.toLowerCase() + name.slice(1) : name;
  return sentence.replace("{rule}", () => inner);
}

/** The source-language text of a named rule's `MessageIR`. */
export function namedRuleText(message: MessageIR): string {
  const byName = live
    ? ruleNotMet(sourceText(RULE_NOT_MET_KEY, RULE_NOT_MET), message.text)
    : message.text;
  return sourceText(message.key, byName);
}

/** The generic key an UNNAMED rule answers with. */
function genericRuleKey(rule: { expr: ExprIR; guard?: ExprIR; source: string }): string {
  return singleFieldShape({ expr: rule.expr, guard: rule.guard, source: rule.source })
    ? fieldCode("rule")
    : wireCode("domain-floor");
}

/** The wire `code` a tripped rule carries: a named rule's identity key, else
 *  the generic key for its shape.  Always also its catalog key. */
export function ruleCode(rule: Pick<InvariantIR, "expr" | "guard" | "source" | "message">): string {
  return rule.message ? rule.message.key : genericRuleKey(rule);
}

/** The user-facing text a tripped rule answers with: its named text, else the
 *  generic message for its shape.  Never the rule's source expression. */
export function ruleText(rule: Pick<InvariantIR, "expr" | "guard" | "source" | "message">): string {
  if (rule.message) return namedRuleText(rule.message);
  return wireErrorMessage(genericRuleKey(rule));
}

/** The `detail` a rule tripped at the DOMAIN FLOOR answers with — the text of
 *  the same key as the floor's `code`.  A named rule carries its identity key
 *  through the throw, so its text is its named text; an unnamed one answers
 *  the plain floor body (`problem.domain-floor`), so its text is the
 *  domain-floor sentence even when the rule is single-field-shaped (that
 *  shape's `field.rule` text belongs to the wire rung's `errors[]` entry,
 *  which names the field). */
export function floorRuleText(
  rule: Pick<InvariantIR, "expr" | "guard" | "source" | "message">,
): string {
  if (rule.message) return namedRuleText(rule.message);
  return wireErrorMessage(wireCode("domain-floor"));
}
