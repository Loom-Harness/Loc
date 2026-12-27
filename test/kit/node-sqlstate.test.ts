import { describe, expect, it } from "vitest";
import { sqlState, violatedConstraint } from "../../kit/node/platform/sqlstate.js";

const driverError = Object.assign(new Error("duplicate key"), {
  code: "23505",
  constraint: "users_email_unique",
});

describe("sqlState / violatedConstraint", () => {
  it("reads the driver's error and the error that wraps it", () => {
    for (const err of [driverError, new Error("Failed query", { cause: driverError })]) {
      expect(sqlState(err)).toBe("23505");
      expect(violatedConstraint(err)).toBe("users_email_unique");
    }
  });

  it("prefers the error's own code", () => {
    const err = Object.assign(new Error("x", { cause: driverError }), { code: "23503" });
    expect(sqlState(err)).toBe("23503");
  });

  it("answers undefined for anything else", () => {
    for (const err of [undefined, null, "23505", new Error("x"), new Error("x", { cause: null })]) {
      expect(sqlState(err)).toBeUndefined();
      expect(violatedConstraint(err)).toBeUndefined();
    }
  });
});
