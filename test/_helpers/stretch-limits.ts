// The coverage run stretches every written test limit (`it("…", () => {…}, 240_000)`).
//
// Coverage makes the whole-corpus tests two to four times slower.  Their limits are
// written for a run without it, and vitest takes a written limit as it stands, so
// each new slow test would first fail a night.  `npm run test:coverage` sets
// `LOOM_STRETCH_LIMITS`; any other run leaves the limits alone.
import type { Plugin } from "vitest/config";

/** A number that follows a function body as the last argument of a call, from 10 s up:
 *  below that it is as likely a timer of the test itself. */
const LIMIT = /(\},\s*)(\d{2,}_\d{3}(?:_\d{3})*|\d{1,3}_\d{3}_\d{3}|\d{5,})(?=,?\s*\))/g;

export const stretchLimits = (code: string, factor: number): string =>
  code.replace(
    LIMIT,
    (_, before: string, limit: string) => before + Number(limit.replaceAll("_", "")) * factor,
  );

export function stretchLimitsPlugin(factor = Number(process.env.LOOM_STRETCH_LIMITS)): Plugin {
  return {
    name: "loom-stretch-limits",
    enforce: "pre",
    transform(code, id) {
      if (!(factor > 1) || !/\/(test|packages)\/.*\.ts$/.test(id)) return;
      return { code: stretchLimits(code, factor), map: null };
    },
  };
}
