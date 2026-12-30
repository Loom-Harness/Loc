// What a dead letter says of its failure (`kit/node/platform/outbox/letter-text`): text
// that quotes no value, and the names of the event's fields the withheld text quotes.

import { DrizzleQueryError } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import "~/platform/obs/query-error";
import { letterText } from "~/platform/outbox/letter-text";

const event = { type: "Sales.Placed", order: "4711", pin: "S3CRET", qty: 70000, __origin: "o" };
const named = (name: string, message: string, more: object = {}): Error =>
  Object.assign(new Error(message), { name, ...more });

describe("the text of a dead letter", () => {
  it("names the field a database error quotes the value of", () => {
    const cause = named("error", 'invalid input syntax for type uuid: "S3CRET"', { code: "22P02" });
    expect(letterText(new DrizzleQueryError("select $1", ["S3CRET"], cause), event, true)).toBe(
      "Failed query: select $1: a value cannot be read as the type it is stored as [22P02] (about the value of 'pin')",
    );
  });

  it("keeps the database's text where it names tables and constraints only", () => {
    const cause = named("error", 'violates unique constraint "k"', { code: "23505" });
    expect(letterText(new DrizzleQueryError("insert", [], cause), event, true)).toBe(
      'Failed query: insert: violates unique constraint "k" [23505]',
    );
  });

  it("keeps a rule of the model, and says nothing of a field whose value it has as a word", () => {
    const rule = named("DomainError", "pin != S3CRET", { kind: "precondition" });
    expect(letterText(rule, event, false)).toBe("pin != S3CRET");
  });

  it("names a failed call, and the field its cause quotes", () => {
    const failed = named("UpstreamFailed", "mail.send failed", {
      cause: new Error("550 no mailbox <4711>"),
    });
    expect(letterText(failed, event, false)).toBe("mail.send failed (about the value of 'order')");
  });

  it("says in its own words what failed where the app's text has an id in it", () => {
    expect(letterText(named("AggregateNotFoundError", "Order 4711 not found"), event, true)).toBe(
      "a row that it needs was not found (about the value of 'order')",
    );
  });

  it("withholds every other text, the author's own errors included", () => {
    expect(letterText(new RangeError("70000 is too much"), event, true)).toBe(
      "RangeError (about the value of 'qty'); the log has its text",
    );
    expect(letterText(named("DomainError", "no S3CRET here"), event, false)).toBe(
      "DomainError (about the value of 'pin')",
    );
    expect(letterText(named("a S3CRET name", "x", { code: "ECONNREFUSED" }), event, false)).toBe(
      "Error [ECONNREFUSED]",
    );
    expect(letterText("S3CRETS", event, false)).toBe("Error");
    expect(letterText(Object.create(null), event, false)).toBe("Error");
  });

  it("is text a row can hold", () => {
    const rule = named("DomainError", `a \0${"x".repeat(9_000)}`, { kind: "invariant" });
    expect(letterText(rule, event, false)).toHaveLength(2_000);
    expect(letterText(rule, event, false)).not.toContain("\0");
  });
});
