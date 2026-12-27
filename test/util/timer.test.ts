// Cadence helpers (scheduling.md, M-T4.1) — the lowest-altitude unit tests for
// `src/util/timer.ts`, shared by the AST cadence validator and the lowering.

import { CronExpressionParser } from "cron-parser";
import { describe, expect, it } from "vitest";
import {
  checkCron,
  cronEquivalentOf,
  MIN_INTERVAL_MS,
  parseDurationMs,
} from "../../src/util/timer.js";

describe("parseDurationMs", () => {
  it("parses each unit to milliseconds", () => {
    expect(parseDurationMs("500ms")).toBe(500);
    expect(parseDurationMs("15s")).toBe(15_000);
    expect(parseDurationMs("5m")).toBe(300_000);
    expect(parseDurationMs("2h")).toBe(7_200_000);
    expect(parseDurationMs("1d")).toBe(86_400_000);
  });
  it("returns 0 for an unparseable duration", () => {
    expect(parseDurationMs("")).toBe(0);
    expect(parseDurationMs("15")).toBe(0); // no unit
    expect(parseDurationMs("abc")).toBe(0);
  });
});

describe("checkCron", () => {
  it("accepts a valid 5-field expression and @nicknames", () => {
    expect(checkCron("*/5 * * * *")).toBeNull();
    expect(checkCron("0 2 * * *")).toBeNull();
    expect(checkCron("@daily")).toBeNull();
    expect(checkCron("@hourly")).toBeNull();
  });
  it("rejects an out-of-range field", () => {
    expect(checkCron("*/5 * 99 * *")).toMatch(/day-of-month must be 1-31/);
    expect(checkCron("99 * * * *")).toMatch(/minute must be 0-59/);
  });
  it.each([
    ["0 0 30 2 *", /never fires: no month it names has a day 30/],
    ["0 0 31 4,6 *", /never fires: no month it names has a day 31/],
    ["*/0 * * * *", /minute step "\/0" must be at least 1/],
    ["50-10 * * * *", /minute range "50-10" runs backwards \(write "50-59,0-10"/],
    ["1-2-3 * * * *", /minute value "1-2-3" is not/],
    ["*/5/2 * * * *", /minute value "\*\/5\/2" is not/],
    ["1,,2 * * * *", /minute value "" is not/],
  ])("rejects %s, which no runner can start", (cron, why) => {
    expect(checkCron(cron)).toMatch(why);
  });
  it("accepts a rare date, and a date beside a day of the week", () => {
    expect(checkCron("0 0 29 2 *")).toBeNull();
    expect(checkCron("0 0 30 2,3 *")).toBeNull();
    expect(checkCron("0 0 30 2 1")).toBeNull();
  });
  // The generated node app hands the text to `cron-parser` while it boots, so a
  // text this check lets through and the parser refuses is an app that never starts.  (`1-2-3` it reads as
  // `1-2`; the check refuses that one on purpose, above.)
  it("accepts exactly what cron-parser can find a time for", () => {
    const minutes = [
      "0",
      "*",
      "*/7",
      "*/0",
      "5/10",
      "50-10",
      "1-5/2",
      "0,59",
      "60",

      "*/5/2",
    ];
    const days = ["*", "1", "28", "29", "30", "31", "30-31", "29,30", "*/31", "30/1", "31-30"];
    const months = ["*", "1", "2", "4", "2,4", "2,3", "4-6/2", "*/3", "2/2", "12-1", "0"];
    const weekdays = ["*", "1", "0-7", "7-1", "8"];
    const differ: string[] = [];
    let accepted = 0;
    const compare = (cron: string): void => {
      let found = true;
      try {
        CronExpressionParser.parse(cron, { currentDate: new Date(0), tz: "UTC" }).prev();
      } catch {
        found = false;
      }
      if (found) accepted++;
      if (found !== (checkCron(cron) === null)) differ.push(`${cron} (${checkCron(cron)})`);
    };
    for (const minute of minutes) compare(`${minute} 0 * * *`);
    for (const d of days)
      for (const m of months) for (const w of weekdays) compare(`0 0 ${d} ${m} ${w}`);
    expect(accepted).toBeGreaterThan(100);
    expect(differ).toEqual([]);
  });
  it("rejects a wrong field count and unknown nickname", () => {
    expect(checkCron("*/5 * *")).toMatch(/5-field/);
    expect(checkCron("@yearlyish")).toMatch(/unknown cron nickname/);
  });
});

describe("cronEquivalentOf", () => {
  it("returns the cron for a cleanly-expressible interval", () => {
    expect(cronEquivalentOf(300_000)).toBe("*/5 * * * *"); // 5m
    expect(cronEquivalentOf(6 * 3_600_000)).toBe("0 */6 * * *"); // 6h
    expect(cronEquivalentOf(86_400_000)).toBe("0 0 * * *"); // 24h
  });
  it("returns null for intervals cron cannot express", () => {
    expect(cronEquivalentOf(15_000)).toBeNull(); // sub-minute
    expect(cronEquivalentOf(7 * 60_000)).toBeNull(); // 7m — non-dividing
    expect(cronEquivalentOf(90 * 60_000)).toBeNull(); // 90m — non-dividing hours
  });
  it("has a one-second floor", () => {
    expect(MIN_INTERVAL_MS).toBe(1_000);
  });
});
