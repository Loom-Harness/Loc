// The Feliz `renderNotice` seam spells its text as an F# string literal.
//
// String tier, on purpose: the one notice the walker raises today
// (`giveUpNotice` for an entity-history read) carries fixed text with no quote,
// backslash or newline, so no `.ddd` reaches a notice whose escaping a compile
// or a booted app could observe.  The seam takes arbitrary text, and an F#
// literal that a `"` or `\` breaks out of is a build error in `App.fs`; this
// pins that the seam goes through the target's one F# literal funnel.
//
// The check is a round trip, not a spelling: F#'s `\"`, `\\`, `\n` and `\t`
// escapes read exactly as JSON's, so `JSON.parse` of the emitted literal must
// give back the text the notice was asked to show.

import { describe, expect, it } from "vitest";
import { felizTarget } from "../../../src/generator/feliz/feliz-target.js";

const LITERAL = /prop\.text ("(?:[^"\\]|\\.)*") \]$/;

function noticeText(text: string): string {
  const rendered = felizTarget.renderNotice!(text);
  const m = rendered.match(LITERAL);
  if (!m) throw new Error(`no single F# literal closes the notice: ${rendered}`);
  return JSON.parse(m[1]!) as string;
}

describe("Feliz renderNotice escaping", () => {
  for (const text of [
    "History is not yet supported on feliz",
    'a "quoted" word',
    "a back\\slash and a trailing one\\",
    "two\nlines\tand a tab",
  ]) {
    it(`round-trips ${JSON.stringify(text)}`, () => {
      expect(noticeText(text)).toBe(text);
    });
  }
});
