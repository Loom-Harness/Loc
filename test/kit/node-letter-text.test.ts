// What a dead letter says of its failure (`kit/node/platform/outbox/letter-text`): text
// from closed lists, and the names of the event's fields the withheld text quotes.  An
// author's errors are booted in `test/behavioral/letter-texts.mjs`.

import { DrizzleQueryError } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import "~/platform/obs/query-error";
import { state } from "~/platform/obs/stated";
import { placesOf, letterText as textOf } from "~/platform/outbox/letter-text";

const KNOWN = { rules: new Set(["pin != S3CRET"]), calls: new Set(["mail.send"]) };
const event = { type: "Sales.Placed", order: "4711", pin: "S3CRET", qty: 70000, __origin: "o" };
const letterText = (error: unknown, logged: boolean): string => textOf(error, event, logged, KNOWN);
const named = (name: string, message: string, more: object = {}): Error =>
  Object.assign(new Error(message), { name, ...more });
const failedQuery = (message: string, more: object) =>
  new DrizzleQueryError("select $1", ["S3CRET"], named("error", message, more));

describe("the text of a dead letter", () => {
  it("names the field a database error quotes the value of", () => {
    const err = failedQuery('invalid input syntax for type uuid: "S3CRET"', { code: "22P02" });
    expect(letterText(err, true)).toBe(
      "a value cannot be read as the type it is stored as [22P02] (about the value of 'pin')",
    );
  });

  it("names the constraint of a database error, and no text of the statement", () => {
    const err = failedQuery('violates "k"', { code: "23505", constraint: "k" });
    expect(letterText(err, true)).toBe(
      'duplicate key value violates unique constraint "k" [23505]',
    );
    const built = failedQuery('column "S3CRET" does not exist', { code: "42703" });
    expect(letterText(built, true)).toBe(
      "a statement does not fit the database [42703] (about the value of 'pin')",
    );
  });

  it("takes a database's text only from an error of the app's own database layer", () => {
    const foreign = named("error", 'no "S3CRET"', { code: "23505", constraint: "S3CRET" });
    expect(letterText(foreign, false)).toBe("Error (about the value of 'pin')");
    const wrapped = named("Error", "payment for S3CRET failed", {
      cause: failedQuery("x", { code: "23505", constraint: "k" }),
    });
    expect(letterText(wrapped, false)).toBe(
      "duplicate key value violates unique constraint \"k\" [23505] (about the value of 'pin')",
    );
  });

  it("keeps a rule of the model, and says nothing of a field whose value it has as a word", () => {
    expect(letterText(named("DomainError", "pin != S3CRET"), false)).toBe("pin != S3CRET");
    const broken = named("InvariantError", "Order.place broke an invariant: pin != S3CRET", {
      cause: named("DomainError", "pin != S3CRET"),
    });
    expect(letterText(broken, false)).toBe("an invariant broke: pin != S3CRET");
  });

  it("names a call of the model, and the field its cause quotes", () => {
    const cause = new Error("550 no mailbox <4711>");
    const failed = named("UpstreamFailed", "mail.send failed", { port: "mail", op: "send", cause });
    expect(letterText(failed, false)).toBe("mail.send failed (about the value of 'order')");
    const forged = named("UpstreamFailed", "x", { port: "S3CRET", op: "send" });
    expect(letterText(forged, false)).toBe("UpstreamFailed");
  });

  it("says in its own words what failed where the app's text has an id in it", () => {
    expect(letterText(named("AggregateNotFoundError", "Order 4711 not found"), true)).toBe(
      "a row that it needs was not found (about the value of 'order')",
    );
  });

  it("withholds every text of an author, in the app's own classes too", () => {
    for (const [name, message] of [
      ["ForbiddenError", "no access for S3CRET"],
      ["DomainError", "bad S3CRET"],
    ] as const)
      expect(letterText(named(name, message, { kind: "precondition" }), false)).toBe(
        `${name} (about the value of 'pin')`,
      );
    expect(letterText(new RangeError("70000 is too much"), true)).toBe(
      "RangeError (about the value of 'qty'); the log has its text",
    );
    expect(letterText(named("S3CRET", "x", { code: "S3CRET" }), false)).toBe("Error");
    expect(letterText(named("Error", "x", { code: "ECONNREFUSED" }), false)).toBe(
      "Error [ECONNREFUSED]",
    );
    expect(letterText("S3CRETS", false)).toBe("Error");
    expect(letterText(Object.create(null), false)).toBe("Error");
  });

  it("is text a row can hold", () => {
    const own = state(new Error(`a \0${"x".repeat(9_000)}`));
    expect(letterText(own, false)).toHaveLength(2_000);
    expect(letterText(own, false)).not.toContain("\0");
  });
});

describe("where a delivery failed", () => {
  it("names places in the code and nothing of the text", () => {
    const err = new Error("no S3CRET\n    at S3CRET");
    const places = placesOf(new Error("outer", { cause: err }));
    expect(places[0]).toMatch(/\/node-letter-text\.test\.ts:\d+:\d+$/);
    expect(places.join()).not.toContain("S3CRET");
    expect(placesOf("thrown")).toEqual([]);
  });
});
